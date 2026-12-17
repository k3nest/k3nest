import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {EventEmitter} from 'node:events'
import {setTimeout as sleep} from 'node:timers/promises'
import type {Architecture, NodeRole, NodeView, Reason} from 'shared'
import {dutiesOf, type KubeObject, quantityOf} from 'shared/health'
import {isReadySince, type KubernetesAccess, LEASES, NODES} from '../lib/kubernetes.js'
import {reasonOf} from '../lib/reasons.js'
import type {ClusterApi} from './ClusterApi.js'
import type {Machines} from './Machines.js'
import type {NodeRegistry} from './NodeRegistry.js'

/**
 * What Kubernetes says of the nodes. It is asked when the watch on them tells a change, and every now and then: a node that is
 * ready renews its lease, which the watch does not tell
 */
export class ClusterNodes extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('clusterApi')
    protected readonly api: Pick<ClusterApi, 'on' | 'off'>

    @Inject('registry')
    protected readonly registry: NodeRegistry

    @Inject('machines')
    protected readonly machines: Machines

    @Inject('kubernetes')
    protected readonly kubernetes: KubernetesAccess

    /**
     * How often it is asked, in milliseconds
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly interval: number = 10000

    /**
     * changed: the answer is another one than before
     */
    public readonly events: EventEmitter<{ changed: [] }> = new EventEmitter()

    #nodes: Map<string, NonNullable<NodeView['kubernetes']>> | undefined

    #failure: Reason | undefined = {code: 'E_STARTING'}

    /**
     * When the supervisor started
     */
    readonly #since: Date = new Date()

    /**
     * The range of the pods of each node that has one, and its address, by its name
     */
    #ranges: Map<string, { pods: string, address?: string }> = new Map()

    /**
     * What Kubernetes says of the machines of its nodes, by name
     */
    #machines: Map<string, MachineFacts> = new Map()

    /**
     * The machines of the nodes as Kubernetes knows them: of a cluster that k3nest did not make, nothing else is known
     */
    public get machinesSeen(): ReadonlyMap<string, MachineFacts> {
        return this.#nodes ? this.#machines : new Map()
    }

    /**
     * The number of the last question, and of the last one whose answer counts
     */
    #asked: number = 0

    #answered: number = 0

    /**
     * The names of the nodes that Kubernetes knows, undefined while it does not answer
     */
    public get names(): Set<string> | undefined {
        return this.#nodes && new Set(this.#nodes.keys())
    }

    /**
     * Why the API does not answer, undefined when it does
     */
    public get failure(): Reason | undefined {
        return this.#failure
    }

    /**
     * The range of the pods of each node, as Kubernetes gave it, and its internal address: kept while the API does not answer
     */
    public get ranges(): ReadonlyMap<string, { pods: string, address?: string }> {
        return this.#ranges
    }

    /**
     * What Kubernetes says of a node: null while it does not answer, undefined when it does not know the node
     * @param name
     */
    public of(name: string): NodeView['kubernetes'] | undefined {
        if (!this.#nodes) return null
        const node: NodeView['kubernetes'] | undefined = this.#nodes.get(name)
        //Kubernetes goes on saying that a node is ready for a while after it has gone, and after its own restart
        return node && this.registry.find(name)?.kind === 'vm' && !this.machines.isRunning(name) ? {...node, ready: false} : node
    }

    /**
     * Ask now. An answer that comes after a later one was asked for and has arrived is dropped
     * @param signal
     */
    public async refresh(signal: AbortSignal): Promise<void> {
        const number: number = ++this.#asked
        const before: string = this.fingerprint()
        let nodes: Map<string, NonNullable<NodeView['kubernetes']>> | undefined
        let ranges: Map<string, { pods: string, address?: string }> = this.#ranges
        let failure: Reason | undefined
        try {
            const [objects, leases]: KubeObject[][] = [await this.kubernetes.list(NODES, signal), await this.kubernetes.list(LEASES, signal)]
            ranges = new Map(objects.filter((node: KubeObject): boolean => typeof node.spec?.podCIDR === 'string').map((node: KubeObject): [string, { pods: string, address?: string }] => {
                const address: unknown = (node.status?.addresses as { type?: string, address?: string }[] | undefined)?.find(({type}): boolean => type === 'InternalIP')?.address
                return [node.metadata.name, {pods: String(node.spec!.podCIDR), ...typeof address === 'string' ? {address: address} : {}}]
            }))
            this.#machines = new Map(objects.map((node: KubeObject): [string, MachineFacts] => [node.metadata.name, machineOf(node)]))
            nodes = new Map(objects.map((node: KubeObject): [string, NonNullable<NodeView['kubernetes']>] => [node.metadata.name, {
                //An external machine runs without the supervisor: what counts is a lease renewed since it started
                ready: isReadySince(node, leases, this.registry.find(node.metadata.name)?.kind === 'external' ? this.#since : this.machines.startedAt(node.metadata.name)),
                schedulable: !node.spec?.unschedulable,
                version: String(node.status?.nodeInfo?.kubeletVersion ?? ''),
                ...capacityOf(node),
                duties: dutiesOf(node)
            }]))
        } catch (error) {
            signal.throwIfAborted()
            failure = reasonOf(error)
        }
        if (number < this.#answered) return
        this.#answered = number
        this.#nodes = nodes
        this.#ranges = ranges
        this.#failure = failure
        if (this.fingerprint() !== before) this.events.emit('changed')
    }

    /**
     * Go on asking until the signal is aborted
     * @param signal
     */
    public async watch(signal: AbortSignal): Promise<void> {
        let wake: AbortController = new AbortController()
        const look = (): void => wake.abort()
        for (const event of ['nodes', 'state'] as const) this.api.on(event, look)
        signal.addEventListener('abort', look)
        try {
            while (!signal.aborted) {
                //Made before the question: what changes from now on is asked for once more
                wake = new AbortController()
                await this.refresh(signal).catch((error: Error): void => {
                    if (!signal.aborted) this.log.warn('The nodes cannot be asked for: %s', error.message)
                })
                if (signal.aborted) return
                await sleep(this.interval, undefined, {signal: wake.signal}).catch((): void => undefined)
            }
        } finally {
            for (const event of ['nodes', 'state'] as const) this.api.off(event, look)
            signal.removeEventListener('abort', look)
        }
    }

    protected fingerprint(): string {
        return JSON.stringify([this.#failure?.code, [...this.#nodes ?? []], [...this.#ranges]])
    }
}

/**
 * A machine of a cluster that k3nest did not make
 */
export interface MachineFacts {
    role: NodeRole
    architecture: Architecture
    address: string
    os: string
}

function machineOf({metadata: {labels = {}}, status}: KubeObject): MachineFacts {
    const {architecture, osImage} = (status?.nodeInfo ?? {}) as { architecture?: string, osImage?: string }
    const addresses = (status?.addresses ?? []) as { type?: string, address?: string }[]
    return {
        role: ['control-plane', 'master'].some((name: string): boolean => labels[`node-role.kubernetes.io/${name}`] !== undefined) ? 'server' : 'agent',
        architecture: architecture === 'arm64' ? 'aarch64' : 'x86_64',
        address: addresses.find(({type}): boolean => type === 'InternalIP')?.address ?? '',
        os: osImage ?? ''
    }
}

/**
 * How large the machine of a node is, as its kubelet found it
 */
function capacityOf({status}: KubeObject): { capacity?: { cpus: number, memory: number } } {
    const {cpu, memory} = (status?.capacity ?? {}) as { cpu?: string, memory?: string }
    const [cpus, bytes]: (number | undefined)[] = [quantityOf(cpu), quantityOf(memory)]
    return cpus && bytes ? {capacity: {cpus: cpus, memory: Math.round(bytes / 1024 ** 2)}} : {}
}
