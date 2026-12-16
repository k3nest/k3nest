import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {EventEmitter, once} from 'node:events'
import {mkdir} from 'node:fs/promises'
import {setTimeout as sleep} from 'node:timers/promises'
import type {Operation, StepCode} from 'shared'
import {SetupException} from '../exceptions/SetupException.js'
import type {NodeRecord} from '../lib/nodes.js'
import {hasReached, isOpen, type StepContext} from '../lib/operations.js'
import type {BaseImages} from './BaseImages.js'
import type {ClusterNodes} from './ClusterNodes.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {Dnsmasq} from './Dnsmasq.js'
import type {Host} from './Host.js'
import type {HostCapacity} from './HostCapacity.js'
import type {K3sReleases} from './K3sReleases.js'
import type {Kubeconfig} from './Kubeconfig.js'
import type {Machines} from './Machines.js'
import type {Network} from './Network.js'
import type {Tailnet} from './Tailnet.js'
import type {TailnetRouter} from './TailnetRouter.js'
import type {NodeLifecycle} from './NodeLifecycle.js'
import type {NodeRegistry} from './NodeRegistry.js'
import type {Operations} from './Operations.js'
import type {Provisioner} from './Provisioner.js'
import type {Secrets} from './Secrets.js'
import type {Shutdown} from './Shutdown.js'

const READY_TIMEOUT: number = 20 * 60000

/**
 * What the supervisor is doing. The words for it are made where it is shown
 */
export type Phase = 'preparing' | 'files' | 'network' | 'starting' | 'installing' | 'waiting' | 'running' | 'stopping'

/**
 * Brings the cluster up, in the background, once the supervisor has launched: the first time it lasts minutes, and a stop
 * has to be handled cleanly at any moment of it
 */
export class Reconciler extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('shutdown')
    protected readonly shutdown: Shutdown

    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('host')
    protected readonly host: Host

    @Inject('registry')
    protected readonly registry: NodeRegistry

    @Inject('baseImages')
    protected readonly baseImages: BaseImages

    @Inject('secrets')
    protected readonly secrets: Secrets

    @Inject('network')
    protected readonly network: Network

    @Inject('tailnet')
    protected readonly tailnet: Tailnet

    /**
     * Made here: it takes its place in the network once the network of the container is there
     */
    @Inject('tailnetRouter')
    protected readonly tailnetRouter: TailnetRouter

    @Inject('dnsmasq')
    protected readonly dnsmasq: Dnsmasq

    @Inject('machines')
    protected readonly machines: Machines

    @Inject('k3sReleases')
    protected readonly releases: K3sReleases

    @Inject('capacity')
    protected readonly capacity: HostCapacity

    @Inject('operations')
    protected readonly operations: Operations

    @Inject('provisioner')
    protected readonly provisioner: Provisioner

    @Inject('lifecycle')
    protected readonly lifecycle: NodeLifecycle

    @Inject('clusterNodes')
    protected readonly clusterNodes: ClusterNodes

    @Inject('kubeconfig')
    protected readonly kubeconfig: Kubeconfig

    /**
     * How long a stop waits for what is being done to the nodes, in milliseconds. A step that hangs, on a disk that does not
     * answer, must not take the time from the machines that only have to be powered off
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly stopPatience: number = 15000

    readonly #abort: AbortController = new AbortController()

    #work: Promise<unknown> = Promise.resolve()

    #phase: Phase = 'preparing'

    /**
     * phase: the supervisor does something else now
     */
    public readonly events: EventEmitter<{ phase: [Phase] }> = new EventEmitter()

    /**
     * What is being done, for the status
     */
    public get phase(): Phase {
        return this.#abort.signal.aborted ? 'stopping' : this.#phase
    }

    protected async init(): Promise<void> {
        //Every open live channel listens
        this.events.setMaxListeners(0)
        this.shutdown.register('the cluster', (): Promise<boolean> => this.stop())
        this.operations.define('cluster.create', {
            //Before any node is made: what goes wrong with a download is never the failure of a node
            steps: {
                baseImage: ({signal, progress}: StepContext): Promise<void> => this.baseImages.ensure(signal, (done: number, total?: number): void => progress(done, total)),
                k3sFiles: async ({signal, progress}: StepContext): Promise<void> => {
                    await this.releases.current(this.host.plan.architecture, signal, (done: number, total?: number): void => progress(done, total))
                },
                network: async ({operation}: StepContext): Promise<void> => {
                    await this.secrets.ensure(false)
                    await this.network.setup()
                    await this.registry.create(this.host.plan.architecture, operation.by)
                    await this.dnsmasq.start()
                }
            },
            onFailure: async (): Promise<'end'> => 'end',
            //The next start makes another one: what was downloaded is still there
            onRestart: async (): Promise<'end'> => 'end'
        })
    }

    protected enter(phase: Phase): void {
        this.#phase = phase
        this.events.emit('phase', this.phase)
    }

    protected async launched(): Promise<void> {
        this.#work = this.bringUp(this.#abort.signal).catch((error: Error): void => {
            if (this.#abort.signal.aborted) return
            this.shutdown.reportFailure(`The cluster cannot be brought up: ${error.message}`)
            //Not awaited: the stop waits for this work to end
            void this.shutdown.stop('the cluster cannot be brought up')
        })
    }

    /**
     * Make the cluster, or start the one there is. Nothing that is broken is repaired: a node whose installation did not
     * complete is reported, and not started
     * @param signal aborted when the supervisor stops
     */
    protected async bringUp(signal: AbortSignal): Promise<void> {
        for (const directory of [this.spec.logDirectory, this.spec.runDirectory]) await mkdir(directory, {recursive: true})
        await this.baseImages.checkDisks()
        await this.registry.load()
        await this.operations.load()
        const existed: boolean = this.registry.exists
        await (existed ? this.prepare(signal) : this.create(signal))
        signal.throwIfAborted()
        //Before the nodes: the external ones find their way back through it while the virtual machines start
        this.tailnet.resume()
        this.lifecycle.open()
        this.enter('starting')
        const started: string[] = await this.startNodes(signal)
        //From here on the operations of before may go on, and what they start runs beside what follows
        await this.operations.resume()
        const installations: Operation[] = []
        for (const node of this.registry.vms) {
            if (node.installation === 'complete' || node.failure || this.machines.hasDisk(node.name) || this.operations.of(node.name)) continue
            installations.push(await this.lifecycle.install(node.name))
        }
        this.enter('installing')
        const server: Promise<boolean> = this.serverInstalled(signal).then((): Promise<boolean> => this.kubeconfig.export(signal))
        const watching: Promise<void> = server.then((): Promise<void> => this.clusterNodes.watch(signal))
        //Awaited at the end: until then, what makes it fail makes the rest fail too
        watching.catch((): void => undefined)
        await Promise.all([
            server,
            ...started.map((name: string): Promise<void> => this.lifecycle.inspect(name, signal)),
            ...installations.map(({id}: Operation): Promise<Operation> => this.operations.settled(id))
        ])
        this.enter('waiting')
        await this.waitUntilReady(signal)
        this.enter('running')
        //Now, and for each node that becomes ready later
        const prepare = (): void => this.prepareReady(signal)
        this.clusterNodes.events.on('changed', prepare)
        signal.addEventListener('abort', (): unknown => this.clusterNodes.events.off('changed', prepare), {once: true})
        prepare()
        await watching
    }

    /**
     * Make a new cluster, up to the list of its nodes
     */
    protected async create(signal: AbortSignal): Promise<void> {
        this.enter('files')
        await this.operations.abandon()
        const steps: StepCode[] = ['baseImage', 'k3sFiles', 'network']
        const {id} = await this.operations.start({kind: 'cluster.create', by: {kind: 'supervisor'}, steps: steps})
        const {state, error} = await this.operations.settled(id)
        signal.throwIfAborted()
        if (state !== 'succeeded') throw new Error(error?.raw ?? state)
        const {nodes, created} = this.registry
        for (const {code, level, params} of await this.capacity.assess(created, 0)) {
            if (level === 'blocker') this.log.warn('This host is too small for %d node(s) of this size (%s): %s. A node may be ended when something runs out', nodes.length, code, JSON.stringify(params))
        }
    }

    /**
     * Make ready what the nodes of a cluster that exists need
     */
    protected async prepare(signal: AbortSignal): Promise<void> {
        this.enter('files')
        await this.baseImages.ensure(signal)
        this.enter('network')
        await this.secrets.ensure(true)
        await this.network.setup()
        await this.dnsmasq.start()
    }

    /**
     * Start the nodes that are installed
     * @returns their names
     */
    protected async startNodes(signal: AbortSignal): Promise<string[]> {
        const started: string[] = []
        const {server} = this.registry
        if (server.installation === 'complete' && !this.machines.hasDisk(server.name)) throw new SetupException(
            'The disk of {node}, the server, is gone, and the cluster with it. Restore it, or delete {nodes} and {cluster} to make a new cluster',
            {node: server.name, nodes: `${this.spec.storage}/nodes`, cluster: this.spec.clusterDirectory}
        )
        for (const {name, installation, failure} of this.registry.vms) {
            signal.throwIfAborted()
            const operation: Operation | undefined = this.operations.of(name)
            const disk: boolean = this.machines.hasDisk(name)
            if (installation === 'complete') {
                //It was powered off by an operation that is not over, which starts it if it is taken back
                if (operation && hasReached(operation, 'powerOff')) this.log.warn('%s is not started: its %s is not over (%s)', name, operation.kind, operation.id)
                else if (!disk) await this.lifecycle.reportFailure(name, {code: 'E_DISK_GONE', raw: 'its disk is gone'})
                else {
                    await this.lifecycle.startMachine(name)
                    started.push(name)
                }
            } else if (failure) this.log.error('%s is not installed: %s', name, failure.raw ?? failure.code)
            else if (disk && !operation) await this.lifecycle.reportFailure(name, {code: 'E_INTERRUPTED', raw: 'its installation was interrupted'})
        }
        //A machine of somebody runs without the supervisor: there is nothing to start, and no disk to look for
        for (const {name, installation, failure} of this.registry.externals) {
            if (installation === 'complete') continue
            if (failure) this.log.error('%s is not installed: %s', name, failure.raw ?? failure.code)
            else if (!this.operations.of(name)) await this.lifecycle.reportFailure(name, {code: 'E_INTERRUPTED', raw: 'adding the machine was interrupted'})
        }
        return started
    }

    /**
     * The nodes prepared since the start, or tried
     */
    readonly #prepared: Set<string> = new Set()

    #preparing: Promise<void> = Promise.resolve()

    protected prepareReady(signal: AbortSignal): void {
        this.#preparing = this.#preparing.then((): Promise<void> => this.prepareNodes(signal))
    }

    /**
     * Fill in what the nodes that are ready need beside k3s, one after the other, once for each after a start: they may have been
     * made before something was added to what a node gets. One that cannot be reached is said so, and tried again at the next start
     */
    protected async prepareNodes(signal: AbortSignal): Promise<void> {
        //Only the virtual machines: a machine of somebody gets nothing k3s does not need, no image cache, no iscsid
        for (const {name, installation} of this.registry.vms) {
            if (signal.aborted) return
            if (installation !== 'complete' || this.#prepared.has(name) || !this.clusterNodes.of(name)?.ready) continue
            this.#prepared.add(name)
            try {
                const changed: string[] = await this.provisioner.prepareNode(name, signal)
                if (changed.length) this.log.info('%s prepared: %s', name, changed.join(', '))
            } catch (error: unknown) {
                if (signal.aborted) return
                this.log.warn('%s could not be prepared: %s', name, (error as Error).message)
            }
        }
    }

    /**
     * Wait until the server is installed. One that has failed can be rebuilt
     */
    protected async serverInstalled(signal: AbortSignal): Promise<void> {
        while (this.registry.server.installation !== 'complete') await once(this.registry.events, 'changed', {signal: signal})
    }

    /**
     * Wait until the nodes that are installed and run are ready, 20 minutes at most
     */
    protected async waitUntilReady(signal: AbortSignal): Promise<void> {
        let ready: string[] = []
        for (const deadline: number = Date.now() + READY_TIMEOUT; Date.now() < deadline; await sleep(3000, undefined, {signal: signal})) {
            await this.clusterNodes.refresh(signal)
            //The external nodes come back by themselves, or not: the cluster does not wait for them
            const nodes: readonly NodeRecord[] = this.registry.vms
            const now: string[] = nodes.map(({name}: NodeRecord): string => name).filter((name: string): boolean => !!this.clusterNodes.of(name)?.ready)
            if (now.join() !== ready.join()) this.log.info('Nodes ready: %s', now.join(', ') || 'none')
            ready = now
            if (this.operations.all.some((operation: Operation): boolean => isOpen(operation) && ['queued', 'running'].includes(operation.state))) continue
            const expected: string[] = nodes.filter(({name, installation}: NodeRecord): boolean => installation === 'complete' && this.machines.isRunning(name)).map(({name}: NodeRecord): string => name)
            if (!expected.every((name: string): boolean => ready.includes(name))) continue
            const missing: string = nodes.filter(({name}: NodeRecord): boolean => !expected.includes(name)).map(({name}: NodeRecord): string => name).join(', ')
            if (missing) this.log.warn('The cluster is ready with %d of %d nodes. Not in use: %s', expected.length, nodes.length, missing)
            else this.log.info('The cluster is ready: %d of %d nodes', expected.length, nodes.length)
            return
        }
        this.log.warn('The cluster is not ready after %d minutes. Nodes ready: %s', READY_TIMEOUT / 60000, ready.join(', ') || 'none')
    }

    /**
     * Stop bringing the cluster up, then stop it
     */
    protected async stop(): Promise<boolean> {
        this.#abort.abort()
        this.events.emit('phase', this.phase)
        //A node being started is among those to power off once its step has ended
        const ended: boolean = await this.endWork()
        return await this.machines.powerOffAll() && ended
    }

    /**
     * Wait until nothing is done to the nodes any more, for a while at most
     * @returns whether it has ended
     */
    protected async endWork(): Promise<boolean> {
        const patience: AbortController = new AbortController()
        const work: Promise<string> = Promise.all([this.#work, this.operations.stop()]).then((): string => '', (error: Error): string => error.message)
        const late: Promise<string> = sleep(this.stopPatience, `not within ${this.stopPatience / 1000} s`, {signal: patience.signal}).catch((): string => '')
        const trouble: string = await Promise.race([work, late])
        patience.abort()
        if (trouble) this.log.error('What was being done to the nodes did not end as it should: %s. They are powered off all the same', trouble)
        return !trouble
    }
}
