import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {quantityOf} from 'shared/health'
import type {UsageHistory as History} from 'shared/usage'
import type {KubeClient} from '../lib/kube/client.js'
import {type Measure, UsageRing} from '../lib/usage.js'
import type {ClusterApi} from './ClusterApi.js'

interface Metrics {
    items?: { metadata: { name: string, namespace?: string }, usage?: { cpu?: string, memory?: string }, containers?: { usage?: { cpu?: string, memory?: string } }[] }[]
}

const measureOf = (usage: { cpu?: string, memory?: string } | undefined): Measure => ({cpu: quantityOf(usage?.cpu) ?? 0, memory: quantityOf(usage?.memory) ?? 0})

/**
 * What the pods and the nodes have used over the last hours, for the lines of the pages. metrics-server knows only its last measure, so
 * the supervisor asks it at fixed times and keeps the answers, in memory only: after a restart the history begins anew. Everybody who
 * may see the pages may read the metrics of the whole cluster anyway (k3nest:cluster-reader)
 */
export class UsageHistory extends Component {
    @Inject('clusterApi')
    protected readonly api: ClusterApi

    @Inject('log')
    protected readonly log: ILogger

    /**
     * How often it is asked, in milliseconds. k3s measures every 15 s
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly every: number = 30_000

    /**
     * How long it is kept, in milliseconds
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly keep: number = 6 * 3600_000

    #pods!: UsageRing

    #nodes!: UsageRing

    #timer: ReturnType<typeof setTimeout> | undefined

    readonly #stop: AbortController = new AbortController()

    /**
     * Whether the last attempt was refused, so that it is said once
     */
    #silent: boolean = false

    protected async init(): Promise<void> {
        this.#pods = new UsageRing(this.keep)
        this.#nodes = new UsageRing(this.keep)
        this.#next(0)
    }

    protected async destroy(): Promise<void> {
        this.#stop.abort()
        clearTimeout(this.#timer)
    }

    public pods(namespace: string, names: readonly string[] | undefined, since?: number): History {
        const wanted: ReadonlySet<string> | undefined = names && new Set(names.map((name: string): string => `${namespace}/${name}`))
        const history: History = this.#pods.history(this.every, (key: string): boolean => wanted ? wanted.has(key) : key.startsWith(`${namespace}/`), since)
        return {...history, series: Object.fromEntries(Object.entries(history.series).map(([key, series]) => [key.slice(namespace.length + 1), series]))}
    }

    public nodes(since?: number): History {
        return this.#nodes.history(this.every, (): boolean => true, since)
    }

    #next(after: number): void {
        this.#timer = setTimeout((): void => void this.#measure().finally((): void => {
            if (!this.#stop.signal.aborted) this.#next(this.every)
        }), after)
        this.#timer.unref()
    }

    /**
     * One time: both lists, or nothing at that time. A cluster without metrics-server has none
     */
    async #measure(): Promise<void> {
        if (this.api.state.state !== 'ready') return
        const at: number = Date.now()
        try {
            const client: KubeClient = this.api.asSupervisor()
            const ask = (url: string): Promise<Metrics> => client.json<Metrics>({url: url, signal: AbortSignal.any([this.#stop.signal, AbortSignal.timeout(this.every)])})
            const [pods, nodes] = await Promise.all([ask('/apis/metrics.k8s.io/v1beta1/pods'), ask('/apis/metrics.k8s.io/v1beta1/nodes')])
            this.#pods.add(at, new Map((pods.items ?? []).map(({metadata, containers = []}): [string, Measure] => {
                const all: Measure[] = containers.map(({usage}) => measureOf(usage))
                return [`${metadata.namespace}/${metadata.name}`, {cpu: all.reduce((sum: number, one: Measure): number => sum + one.cpu, 0), memory: all.reduce((sum: number, one: Measure): number => sum + one.memory, 0)}]
            })))
            this.#nodes.add(at, new Map((nodes.items ?? []).map(({metadata, usage}): [string, Measure] => [metadata.name, measureOf(usage)])))
            this.#silent = false
        } catch (error) {
            if (this.#stop.signal.aborted || this.#silent) return
            this.#silent = true
            this.log.info('The usage of pods and nodes cannot be read: %s', (error as Error).message)
        }
    }
}
