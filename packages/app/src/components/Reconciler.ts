import {Component, type ILogger} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import {mkdir} from 'node:fs/promises'
import type {BaseImages} from './BaseImages.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {Dnsmasq} from './Dnsmasq.js'
import type {Kubeconfig} from './Kubeconfig.js'
import type {Network} from './Network.js'
import type {Nodes} from './Nodes.js'
import type {Secrets} from './Secrets.js'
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

    @Inject('kubeconfig')
    protected readonly kubeconfig: Kubeconfig

    readonly #abort: AbortController = new AbortController()

    #work: Promise<void> = Promise.resolve()

    #phase: string = 'waiting'

    /**
     * What is being done, for the status
     */
    public get phase(): string {
        return this.#abort.signal.aborted ? 'stopping' : this.#phase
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
     * Each step completes or repairs what it finds, so a restart goes through the same ones
     * @param signal aborted when the supervisor stops
     */
    protected async bringUp(signal: AbortSignal): Promise<void> {
        const steps: [string, () => Promise<unknown>][] = [
            ['preparing', async (): Promise<void> => {
                for (const directory of [this.spec.logDirectory, this.spec.runDirectory]) await mkdir(directory, {recursive: true})
                await this.baseImages.checkDisks()
            }],
            ['getting the base image', (): Promise<void> => this.baseImages.ensure(signal)],
            ['setting up the network', async (): Promise<void> => {
                await this.secrets.ensure()
                await this.network.setup()
                await this.dnsmasq.start()
            }],
            ...this.spec.indices.map((index: number): [string, () => Promise<void>] => [`starting ${this.spec.nodeName(index)}`, async (): Promise<void> => {
                await this.seeds.write(index)
                await this.nodes.start(index)
            }]),
            ['waiting for the Kubernetes API', (): Promise<boolean> => this.kubeconfig.export(signal)]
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
        await this.#work
        return this.nodes.powerOff()
    }
}
