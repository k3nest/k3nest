import {Component, type ILogger} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import {mkdir} from 'node:fs/promises'
import {RefusedException} from '../exceptions/RefusedException.js'
import type {BaseImages} from './BaseImages.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {Dnsmasq} from './Dnsmasq.js'
import type {GuestAccess} from './GuestAccess.js'
import type {Kubeconfig} from './Kubeconfig.js'
import type {Network} from './Network.js'
import type {Nodes} from './Nodes.js'
import type {Provisioner} from './Provisioner.js'
import type {Secrets} from './Secrets.js'
import type {K3sReleases} from './K3sReleases.js'
import type {Seeds} from './Seeds.js'
import type {Shutdown} from './Shutdown.js'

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

    @Inject('baseImages')
    protected readonly baseImages: BaseImages

    @Inject('secrets')
    protected readonly secrets: Secrets

    @Inject('network')
    protected readonly network: Network

    @Inject('dnsmasq')
    protected readonly dnsmasq: Dnsmasq

    @Inject('seeds')
    protected readonly seeds: Seeds

    @Inject('nodes')
    protected readonly nodes: Nodes

    @Inject('guestAccess')
    protected readonly guestAccess: GuestAccess

    @Inject('k3sReleases')
    protected readonly releases: K3sReleases

    @Inject('provisioner')
    protected readonly provisioner: Provisioner

    @Inject('kubeconfig')
    protected readonly kubeconfig: Kubeconfig

    readonly #abort: AbortController = new AbortController()

    #work: Promise<void> = Promise.resolve()

    /**
     * The nodes being rebuilt
     */
    readonly #rebuilding: Map<number, Promise<void>> = new Map()

    /**
     * The last work of the provisioner on each node
     */
    readonly #provisions: Map<number, { abort: AbortController, done: Promise<void> }> = new Map()

    #phase: string = 'waiting'

    /**
     * What is being done, for the status
     */
    public get phase(): string {
        return this.#abort.signal.aborted ? 'stopping' : this.#phase
    }

    /**
     * Destroy a node and build it again. It is done in the background: the status tells how far it is
     * @param index
     * @param force also when the node is installed, and may hold something
     */
    public rebuild(index: number, force: boolean): void {
        const name: string = this.spec.nodeName(index)
        //What the storage says, not how far the supervisor is with the node: one that is installed may not answer any more
        const installed: boolean = !this.nodes.isIncomplete(index)
        if (this.#abort.signal.aborted) throw new RefusedException('The supervisor is stopping')
        if (this.#rebuilding.has(index)) throw new RefusedException('{name} is being rebuilt already', {name: name})
        if (installed && index === 1) throw new RefusedException('{name} is the server of the cluster: rebuilding it would destroy the cluster. For a new cluster, stop the container and delete {nodes} and {cluster}', {
            name: name,
            nodes: `${this.spec.storage}/nodes`,
            cluster: this.spec.clusterDirectory
        })
        if (installed && !force) throw new RefusedException('{name} is installed: rebuilding it destroys everything on its disk, the local volumes of its pods among it. To do it nevertheless, add --force', {name: name})
        if (!installed && this.provisioner.state(index) !== 'failed') throw new RefusedException('{name} is being installed ({state}): wait until it is installed, or failed', {name: name, state: this.provisioner.state(index)})
        this.log.warn('%s is being rebuilt, as asked: its disk is deleted', name)
        this.#rebuilding.set(index, this.rebuildNode(index, installed, this.#abort.signal)
            .catch((error: Error): void => {
                if (this.#abort.signal.aborted) return
                if (this.nodes.isIncomplete(index)) this.provisioner.fail(index, `it could not be rebuilt: ${error.message}`)
                else this.log.error('%s is not rebuilt, and left as it was: %s', name, error.message)
            })
            .finally((): unknown => this.#rebuilding.delete(index)))
    }

    protected async rebuildNode(index: number, graceful: boolean, signal: AbortSignal): Promise<void> {
        //First, so that nothing is deleted when it fails
        await this.releases.current(signal)
        //It may still be waiting for a node that does not answer
        this.#provisions.get(index)?.abort.abort()
        await this.#provisions.get(index)?.done
        await this.nodes.discard(index, graceful)
        this.guestAccess.disconnect(index)
        await this.startNode(index, signal)
        await this.provision(index, signal)
    }

    /**
     * Bring k3s up in a node
     * @returns once the node is installed, or failed, or is being rebuilt
     */
    protected async provision(index: number, signal: AbortSignal): Promise<void> {
        const abort: AbortController = new AbortController()
        const done: Promise<void> = this.provisioner.provision(index, AbortSignal.any([signal, abort.signal])).catch((error: Error): void => {
            if (!abort.signal.aborted || signal.aborted) throw error
        })
        this.#provisions.set(index, {abort: abort, done: done})
        return done
    }

    protected async startNode(index: number, signal: AbortSignal): Promise<void> {
        signal.throwIfAborted()
        await this.seeds.write(index)
        await this.nodes.start(index)
    }

    protected async init(): Promise<void> {
        this.shutdown.register('the cluster', (): Promise<boolean> => this.stop())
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
     * Each step completes what it finds, so a restart goes through the same ones. The exception is a node whose installation
     * did not complete: it is reported, and not started
     * @param signal aborted when the supervisor stops
     */
    protected async bringUp(signal: AbortSignal): Promise<void> {
        let started: Date = new Date()
        let missing: string | undefined
        const steps: [string, () => Promise<unknown>][] = [
            ['preparing', async (): Promise<void> => {
                for (const directory of [this.spec.logDirectory, this.spec.runDirectory]) await mkdir(directory, {recursive: true})
                await this.baseImages.checkDisks()
            }],
            ['getting the base image', (): Promise<void> => this.baseImages.ensure(signal)],
            //Before any node is made: what goes wrong with a download is never the failure of a node
            ['getting k3s', async (): Promise<void> => {
                if (!this.spec.indices.some((index: number): boolean => this.nodes.isIncomplete(index))) return
                await this.releases.current(signal).catch((error: Error): void => {
                    //A cluster that exists starts nevertheless, without the nodes to add
                    if (signal.aborted || this.nodes.isIncomplete(1)) throw error
                    missing = error.message
                })
            }],
            ['setting up the network', async (): Promise<void> => {
                await this.secrets.ensure()
                await this.network.setup()
                await this.dnsmasq.start()
                started = new Date()
            }],
            ...this.spec.indices.map((index: number): [string, () => Promise<void>] => [`starting ${this.spec.nodeName(index)}`, async (): Promise<void> => {
                if (this.nodes.isUnfinished(index)) this.provisioner.fail(index, await this.nodes.failureOf(index))
                else if (missing && this.nodes.isIncomplete(index)) this.provisioner.fail(index, missing)
                else await this.startNode(index, signal)
            }]),
            ['installing k3s', (): Promise<unknown> => Promise.all([
                ...this.spec.indices
                    .filter((index: number): boolean => this.provisioner.state(index) !== 'failed' && !this.#rebuilding.has(index))
                    .map((index: number): Promise<void> => this.provision(index, signal)),
                this.provisioner.server(signal).then((): Promise<boolean> => this.kubeconfig.export(signal))
            ])],
            ['waiting for the nodes', (): Promise<boolean> => this.provisioner.waitUntilReady(started, signal)]
        ]
        for (const [phase, step] of steps) {
            signal.throwIfAborted()
            this.#phase = phase
            await step()
        }
        this.#phase = 'running'
    }

    /**
     * Stop bringing the cluster up, then stop it
     */
    protected async stop(): Promise<boolean> {
        this.#abort.abort()
        //A node being started is in the list of the nodes to power off once its step has ended
        await Promise.all([this.#work, ...this.#rebuilding.values()])
        return this.nodes.powerOff()
    }
}
