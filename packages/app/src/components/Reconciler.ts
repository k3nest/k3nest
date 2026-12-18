import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {EventEmitter, once} from 'node:events'
import {mkdir} from 'node:fs/promises'
import {setTimeout as sleep} from 'node:timers/promises'
import type {Operation, StepCode} from 'shared'
import {SetupException} from '../exceptions/SetupException.js'
import {isLeftOut, isVm, type NodeRecord} from '../lib/nodes.js'
import {hasReached, isOpen, type StepContext} from '../lib/operations.js'
import type {BaseImages} from './BaseImages.js'
import type {ClusterNodes} from './ClusterNodes.js'
import type {ClusterRecovery} from './ClusterRecovery.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {Dnsmasq} from './Dnsmasq.js'
import type {HeadscaleHost} from './HeadscaleHost.js'
import type {Host} from './Host.js'
import type {HostCapacity} from './HostCapacity.js'
import type {K3sReleases} from './K3sReleases.js'
import type {Kubeconfig} from './Kubeconfig.js'
import type {LanAddresses} from './LanAddresses.js'
import type {Machines} from './Machines.js'
import type {ClusterApi} from './ClusterApi.js'
import type {Network} from './Network.js'
import type {Tailnet} from './Tailnet.js'
import type {TailnetRouter} from './TailnetRouter.js'
import type {VolumeMoves} from './VolumeMoves.js'
import type {NodeLifecycle} from './NodeLifecycle.js'
import type {NodeRegistry} from './NodeRegistry.js'
import type {Operations} from './Operations.js'
import type {OutsideConnection} from './OutsideConnection.js'
import type {Provisioner} from './Provisioner.js'
import type {Secrets} from './Secrets.js'
import type {Shutdown} from './Shutdown.js'

const READY_TIMEOUT: number = 20 * 60000

/**
 * What the supervisor is doing. The words for it are made where it is shown
 */
export type Phase = 'preparing' | 'files' | 'network' | 'empty' | 'starting' | 'installing' | 'waiting' | 'running' | 'stopping'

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

    @Inject('lanAddresses')
    protected readonly lanAddresses: Pick<LanAddresses, 'open'>

    @Inject('clusterApi')
    protected readonly clusterApi: ClusterApi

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

    /**
     * Made here: its operations may have to go on
     */
    @Inject('recovery')
    protected readonly recovery: ClusterRecovery

    /**
     * There before the operations of before go on
     */
    @Inject('volumeMoves')
    protected readonly volumeMoves: VolumeMoves

    /**
     * Made here too
     */
    @Inject('headscaleHost')
    protected readonly headscaleHost: HeadscaleHost

    @Inject('outsideConnection')
    protected readonly outside: Pick<OutsideConnection, 'load'>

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

    /**
     * How often to look whether the server at hand answers where there are several, and how long it may not, in milliseconds
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly serverInterval: number = 5000

    @Configurable(DTO.Number().integer().min(1))
    protected readonly serverPatience: number = 15000

    /**
     * How often to look whether the nodes are ready while the cluster starts, in milliseconds
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly lookInterval: number = 3000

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
     * complete is reported, and not started, unless it is a server: see mayBeNeeded()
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
        await this.outside.load()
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
        const server: Promise<void> = this.serverInstalled(signal)
        const following: Promise<void> = this.followServer(signal)
        following.catch((): void => undefined)
        const turning: Promise<void> = this.watchServers(signal)
        turning.catch((): void => undefined)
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
        await Promise.all([watching, following, turning])
    }

    /**
     * Get ready for a cluster that people will make: the network and the secrets are there, the nodes are not
     */
    protected async create(signal: AbortSignal): Promise<void> {
        this.enter('network')
        await this.operations.abandon()
        await this.secrets.ensure(false)
        await this.network.setup()
        await this.registry.create()
        await this.lanAddresses.open()
        await this.dnsmasq.start()
        signal.throwIfAborted()
    }

    /**
     * Make ready what the nodes of a cluster that exists need
     */
    protected async prepare(signal: AbortSignal): Promise<void> {
        this.enter('files')
        if (this.registry.vms.length) await this.baseImages.ensure(signal)
        this.enter('network')
        await this.secrets.ensure(true)
        await this.network.setup()
        await this.lanAddresses.open()
        await this.dnsmasq.start()
    }

    /**
     * Start the nodes that are installed
     * @returns their names
     */
    protected async startNodes(signal: AbortSignal): Promise<string[]> {
        const started: string[] = []
        const {servers} = this.registry
        const lost = (node: NodeRecord): boolean => isVm(node) && node.installation === 'complete' && !this.machines.hasDisk(node.name)
        if (servers.length && servers.every(lost)) throw new SetupException(
            'The disk of {node}, the server, is gone, and the cluster with it. Restore it, or delete {nodes} and {cluster} to make a new cluster',
            {node: servers.map(({name}: NodeRecord): string => name).join(', '), nodes: `${this.spec.storage}/nodes`, cluster: this.spec.clusterDirectory}
        )
        for (const node of this.registry.vms) {
            const {name, installation, failure} = node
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
            } else {
                if (failure) this.log.error('%s is not installed: %s', name, failure.raw ?? failure.code)
                else if (disk && !operation) await this.lifecycle.reportFailure(name, {code: 'E_INTERRUPTED', raw: 'its installation was interrupted'})
                if (disk && this.mayBeNeeded(node, operation)) await this.lifecycle.startMachine(name).then(
                    (): void => this.log.warn('%s is not installed, but is a server: it is switched on all the same, as etcd may count it already', name),
                    //It may be damaged: the others start without it
                    (error: Error): void => this.log.error('%s is not installed, and could not be switched on: %s', name, error.message)
                )
            }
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
     * Whether a machine is switched on although its node was not finished: only that, nothing is repaired (the user's decision,
     * 2026-12-16). A server that joins is a member of etcd before it is ready. When the power goes in between, the servers there
     * are have no majority without it and the whole cluster stands still; with it they go on within seconds (tried, 2026-12-16)
     */
    protected mayBeNeeded(node: NodeRecord, operation: Operation | undefined): boolean {
        if (node.role !== 'server' || isLeftOut(node) || !this.registry.servers.some(({installation}: NodeRecord): boolean => installation === 'complete')) return false
        //It was powered off to be removed or rebuilt, and has left etcd before. After that the disk is a new one
        return !operation || !hasReached(operation, 'powerOff') || operation.steps.some(({code, state}): boolean => code === 'deleteDisk' && state === 'done')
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
     * Wait until there is a server and it is installed: people add it, and one that has failed can be rebuilt. Or until k3nest is
     * connected to a cluster it did not make
     */
    protected async serverInstalled(signal: AbortSignal): Promise<void> {
        while (!this.registry.outside && this.registry.server?.installation !== 'complete') {
            this.enter(this.registry.server ? 'installing' : 'empty')
            await once(this.registry.events, 'changed', {signal: signal})
        }
    }

    /**
     * Turn to another server when the one at hand does not answer: with several of them the cluster goes on without it, and so do
     * the pages and everything k3nest does
     */
    protected async watchServers(signal: AbortSignal): Promise<void> {
        for (let turned: number = 0; !signal.aborted; await sleep(this.serverInterval, undefined, {signal: signal})) {
            const [present, ...others]: readonly NodeRecord[] = this.registry.openServers
            const {state, since} = this.clusterApi.state
            //A server that has just been turned to needs a moment, as any
            if (!others.length || state === 'ready' || Date.now() - Math.max(Date.parse(since), turned) < this.serverPatience) continue
            for (const {name} of others) {
                const address: string | undefined = this.registry.addressOf(this.registry.get(name))
                if (!address || !await this.clusterApi.answers(address, signal)) continue
                this.log.warn('%s does not answer: k3nest turns to %s', present.name, name)
                turned = Date.now()
                this.registry.turnTo(name)
                break
            }
        }
    }

    /**
     * Go with the server as long as the supervisor runs: it may be on another machine tomorrow. The connection to the API and the
     * published ports lead to the one that is there, and the kubeconfig is copied from it
     */
    protected async followServer(signal: AbortSignal): Promise<void> {
        let exported: string = ''
        let exporting: Promise<void> | undefined
        while (!signal.aborted) {
            const changed: Promise<unknown> = once(this.registry.events, 'changed', {signal: signal})
            //What comes while this works is seen in the next round
            changed.catch((): void => undefined)
            const {server} = this.registry
            const address: string | undefined = server && this.registry.addressOf(server)
            await this.network.forwardTo(address)
            if (address) this.clusterApi.locate(address)
            if (!server) {
                exported = ''
                await this.kubeconfig.forget()
            } else if (server.installation === 'complete' && exported !== `${server.name} ${server.added.at}`) {
                const from: string = `${server.name} ${server.added.at}`
                //Not waited for: a server that does not answer must not keep k3nest from turning to another one
                exporting ??= this.kubeconfig.export(signal).then((done: boolean): void => {
                    if (done) exported = from
                }).finally((): void => void (exporting = undefined))
                exporting.catch((): void => undefined)
            }
            await changed
        }
    }

    /**
     * Wait until the nodes that are installed and run are ready, 20 minutes at most
     */
    protected async waitUntilReady(signal: AbortSignal): Promise<void> {
        let ready: string[] = []
        for (const deadline: number = Date.now() + READY_TIMEOUT; Date.now() < deadline; await sleep(this.lookInterval, undefined, {signal: signal})) {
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
