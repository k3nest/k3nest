import type {NodeView} from 'shared'
import {isMoot, reasonOfWarning, type Attention, type KubeObject, type NamespaceSummary} from 'shared/health'
import type {NodeLoad} from '../data/model'
import type {NodeState} from '../nodes/state'

/**
 * What is used of the machines, and of how much
 */
export interface Share {
    /**
     * Missing when nothing has been measured: never 0
     */
    used?: number
    of: number
    /**
     * How many nodes are not in the sum, neither with their size nor with their use: not ready, or not measured yet
     */
    without: number
}

const sizeOf = ({machine, kubernetes}: NodeView): { cpus: number, memory: number } | undefined => machine ?? kubernetes?.capacity

export const isReady = ({installation, kubernetes}: NodeView): boolean => installation === 'installed' && !!kubernetes?.ready

/**
 * What the ready nodes use together, in cores or bytes
 * @returns undefined when no size is known
 */
export function shareOf(what: 'cpu' | 'memory', nodes: readonly NodeView[], load: Readonly<Record<string, NodeLoad>>): Share | undefined {
    const room = (node: NodeView): number => what === 'cpu' ? sizeOf(node)!.cpus : sizeOf(node)!.memory * 2 ** 20
    const sum = (some: readonly NodeView[]): number => some.reduce((total: number, node: NodeView) => total + room(node), 0)
    const sized: NodeView[] = nodes.filter(sizeOf)
    const ready: NodeView[] = sized.filter(isReady)
    const measured: NodeView[] = ready.filter(({name}: NodeView) => load[name]?.[what] !== undefined)
    if (!sized.length) return undefined
    const counted: NodeView[] = measured.length ? measured : ready.length ? ready : sized
    return {
        ...measured.length ? {used: measured.reduce((total: number, {name}: NodeView) => total + load[name][what]!, 0)} : {},
        of: sum(counted), without: nodes.length - counted.length
    }
}

/**
 * What a person should look at in a namespace, the worst first
 */
export const troublesIn = (attention: readonly Attention[], namespace: string): Attention[] => attention.filter(({subject}: Attention) => subject.namespace === namespace)

/**
 * The versions there are, each once: more than one while the cluster is between two
 */
export const versionsOf = (nodes: readonly NodeView[]): string[] => [...new Set(nodes.flatMap(({kubernetes}: NodeView) => kubernetes?.version || []))].sort()

/**
 * One kind of trouble of one object, however many events Kubernetes wrote about it
 */
export interface Warned {
    /**
     * The latest of them
     */
    event: KubeObject
    count: number
    at: string
}

const seenAt = ({series, lastTimestamp, eventTime, metadata}: KubeObject): string => series?.lastObservedTime ?? lastTimestamp ?? eventTime ?? metadata.creationTimestamp ?? ''

/**
 * Whether a person is already told about what an event is about: the object itself, or the workload its name begins with
 */
const isTold = ({kind, namespace, name}: { kind?: string, namespace?: string, name?: string }, told: readonly Attention[]): boolean => told.some(({subject}: Attention) =>
    subject.kind === 'Node' ? kind === 'Node' && subject.name === name : subject.namespace === namespace && (subject.name === name || !!name?.startsWith(`${subject.name}-`)))

/**
 * The warnings, the latest first. A probe that fails says so in many words, each of them an event: here that is one line
 * @param events
 * @param told what stands above already, as something to be looked at
 */
export function warned(events: readonly KubeObject[], told: readonly Attention[] = []): Warned[] {
    const all: Map<string, Warned> = new Map()
    for (const event of events) {
        const {kind, namespace, name} = event.involvedObject ?? {}
        if (isMoot(event) || isTold(event.involvedObject ?? {}, told)) continue
        const {code} = reasonOfWarning(event)
        const key: string = [kind, namespace, name, code, code === 'event' ? event.reason : ''].join('/')
        const before: Warned | undefined = all.get(key)
        const at: string = seenAt(event)
        const count: number = (before?.count ?? 0) + (event.series?.count ?? event.count ?? 1)
        all.set(key, before && before.at >= at ? {...before, count} : {event, at, count})
    }
    return [...all.values()].sort((one: Warned, other: Warned) => other.at.localeCompare(one.at))
}

/**
 * The machines a person has to look at and Kubernetes does not tell of, such as one that could not be installed: it has no node
 * @param say the state in words
 */
export function brokenNodes(nodes: readonly NodeView[], states: ReadonlyMap<string, NodeState>, told: readonly Attention[], say: (node: NodeView, state: NodeState) => string): Attention[] {
    return nodes.flatMap((node: NodeView): Attention[] => {
        const state: NodeState | undefined = states.get(node.name)
        if (!state || state.mark !== 'failed' && state.mark !== 'warning' || told.some(({subject}: Attention) => subject.kind === 'Node' && subject.name === node.name)) return []
        return [{id: `machine/${node.name}`, mark: state.mark, subject: {kind: 'Node', name: node.name}, reason: {code: 'machine', raw: say(node, state)}, ...state.since ? {since: state.since} : {}, actions: ['node']}]
    })
}

/**
 * The namespaces with something to look at first, otherwise as they were
 */
export const troubledFirst = (all: readonly NamespaceSummary[]): NamespaceSummary[] => all.toSorted((one: NamespaceSummary, other: NamespaceSummary) => Number(other.needy > 0) - Number(one.needy > 0))

/**
 * The workloads of a namespace, and what runs beside them
 */
export const runsIn = ({total, instances = 0}: NamespaceSummary): number => total + instances
