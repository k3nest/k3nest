import type {KubeObject} from 'shared/health'

/**
 * The pods of a node, by what becomes of them when it is drained: the rules of "kubectl drain"
 */
export interface SortedPods {
    /**
     * Moved away: something else makes them again on another node
     */
    move: KubeObject[]
    /**
     * Nothing makes them again: they are lost
     */
    unmanaged: KubeObject[]
    /**
     * They end with the node: those of DaemonSets, and the static ones
     */
    stay: KubeObject[]
}

export function controllerOf(pod: KubeObject): { kind: string, name: string } | undefined {
    return pod.metadata.ownerReferences?.find(({controller}): boolean => !!controller)
}

export function isFinished(pod: KubeObject): boolean {
    return ['Succeeded', 'Failed'].includes(pod.status?.phase)
}

/**
 * Sort the pods of a node. Those that have finished are left out
 * @param pods
 */
export function sortPods(pods: KubeObject[]): SortedPods {
    const sorted: SortedPods = {move: [], unmanaged: [], stay: []}
    for (const pod of pods) {
        if (isFinished(pod)) continue
        const controller = controllerOf(pod)
        if (controller?.kind === 'DaemonSet' || pod.metadata.annotations?.['kubernetes.io/config.mirror']) sorted.stay.push(pod)
        else (controller ? sorted.move : sorted.unmanaged).push(pod)
    }
    return sorted
}

/**
 * Whether a pod keeps something in a directory that goes away with it
 * @param pod
 */
export function hasScratchData(pod: KubeObject): boolean {
    return !!(pod.spec?.volumes as { emptyDir?: object }[] | undefined)?.some(({emptyDir}): boolean => !!emptyDir)
}

/**
 * Whether the data of a volume is on the disk of one node, and nowhere else
 * @param volume a PersistentVolume
 * @param node
 */
export function livesOn(volume: KubeObject, node: string): boolean {
    interface Expression { key: string, operator: string, values?: string[] }
    const terms = volume.spec?.nodeAffinity?.required?.nodeSelectorTerms as { matchExpressions?: Expression[], matchFields?: Expression[] }[] | undefined
    //One term is enough for a node to have the volume
    return !!terms?.length && terms.every(({matchExpressions = [], matchFields = []}): boolean => [
        ...matchExpressions.filter(({key}: Expression): boolean => key === 'kubernetes.io/hostname'),
        ...matchFields.filter(({key}: Expression): boolean => key === 'metadata.name')
    ].some(({operator, values}: Expression): boolean => operator === 'In' && values?.length === 1 && values[0] === node))
}

interface PodVolume {
    name: string
    persistentVolumeClaim?: { claimName: string }
    ephemeral?: object
}

/**
 * The claims a pod uses, each with its namespace. One that is made for the pod alone has the names of both
 */
export function claimsOf({metadata: {name: pod, namespace}, spec}: KubeObject): string[] {
    return ((spec?.volumes ?? []) as PodVolume[]).flatMap(({name, persistentVolumeClaim, ephemeral}: PodVolume): string[] => persistentVolumeClaim ? [`${namespace}/${persistentVolumeClaim.claimName}`] : ephemeral ? [`${namespace}/${pod}-${name}`] : [])
}

interface LabelSelector {
    matchLabels?: Record<string, string>
    matchExpressions?: { key: string, operator: string, values?: string[] }[]
}

/**
 * Whether a label selector takes an object. An empty one takes all
 * @param selector
 * @param labels
 */
export function selects(selector: LabelSelector | undefined, labels: Record<string, string> = {}): boolean {
    if (!selector) return false
    return Object.entries(selector.matchLabels ?? {}).every(([key, value]): boolean => labels[key] === value)
        && (selector.matchExpressions ?? []).every(({key, operator, values = []}): boolean => {
            const value: string | undefined = labels[key]
            if (operator === 'In') return value !== undefined && values.includes(value)
            if (operator === 'NotIn') return value === undefined || !values.includes(value)
            return operator === 'Exists' ? value !== undefined : value === undefined
        })
}

/**
 * The budgets that count for a pod
 * @param pod
 * @param budgets the PodDisruptionBudgets of the cluster
 */
export function budgetsOf(pod: KubeObject, budgets: KubeObject[]): KubeObject[] {
    return budgets.filter((budget: KubeObject): boolean => budget.metadata.namespace === pod.metadata.namespace && selects(budget.spec?.selector as LabelSelector | undefined, pod.metadata.labels))
}

const UNITS: Record<string, number> = {
    m: 0.001, '': 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, Ki: 1024, Mi: 1024 ** 2, Gi: 1024 ** 3, Ti: 1024 ** 4, Pi: 1024 ** 5
}

/**
 * A quantity of Kubernetes, such as 100m or 64Mi, as a number
 * @param text
 */
export function quantity(text: string | number | undefined): number {
    const [, number, unit] = String(text ?? 0).match(/^([\d.]+(?:e\d+)?)([a-zA-Z]*)$/) ?? []
    return Number(number ?? 0) * (UNITS[unit ?? ''] ?? 1)
}

interface Room {
    cpu: number
    memory: number
}

/**
 * What a pod asks for
 */
function requestsOf(pod: KubeObject): Room {
    const of = (container: KubeObject['spec'], resource: keyof Room): number => quantity(container.resources?.requests?.[resource])
    const {containers = [], initContainers = []} = pod.spec ?? {}
    const sum = (resource: keyof Room): number => Math.max(
        (containers as object[]).reduce((total: number, container): number => total + of(container, resource), 0),
        //They run one after the other, before the rest
        ...(initContainers as object[]).map((container): number => of(container, resource))
    )
    return {cpu: sum('cpu'), memory: sum('memory')}
}

interface Taint {
    key: string
    value?: string
    effect: string
}

interface NodeExpression {
    key: string
    operator: string
    values?: string[]
}

/**
 * Whether a node fits what a pod demands of it. What it only prefers does not count
 */
function fitsAffinity(pod: KubeObject, {metadata: {name, labels = {}}}: KubeObject): boolean {
    const terms = pod.spec?.affinity?.nodeAffinity?.requiredDuringSchedulingIgnoredDuringExecution?.nodeSelectorTerms as { matchExpressions?: NodeExpression[], matchFields?: NodeExpression[] }[] | undefined
    const fits = ({operator, values = []}: NodeExpression, value: string | undefined): boolean => operator === 'In' ? value !== undefined && values.includes(value)
        : operator === 'NotIn' ? value === undefined || !values.includes(value)
            : operator === 'Exists' ? value !== undefined : operator === 'DoesNotExist' ? value === undefined
                : value !== undefined && (operator === 'Gt' ? Number(value) > Number(values[0]) : Number(value) < Number(values[0]))
    //One term is enough, all of a term have to fit
    return !terms?.length || terms.some(({matchExpressions = [], matchFields = []}): boolean => matchExpressions.length + matchFields.length > 0
        && matchExpressions.every((one: NodeExpression): boolean => fits(one, labels[one.key])) && matchFields.every((one: NodeExpression): boolean => fits(one, name)))
}

/**
 * Whether a pod may run on a node, for the labels and the taints of that. The rules of affinity between pods are not looked at
 */
export function mayRunOn(pod: KubeObject, node: KubeObject): boolean {
    const tolerations = (pod.spec?.tolerations ?? []) as { key?: string, operator?: string, value?: string, effect?: string }[]
    return Object.entries((pod.spec?.nodeSelector ?? {}) as Record<string, string>).every(([key, value]): boolean => node.metadata.labels?.[key] === value) && fitsAffinity(pod, node)
        && ((node.spec?.taints ?? []) as Taint[]).filter(({effect}: Taint): boolean => effect !== 'PreferNoSchedule').every((taint: Taint): boolean => tolerations.some((toleration): boolean =>
            (!toleration.effect || toleration.effect === taint.effect) && (!toleration.key || toleration.key === taint.key)
            && (toleration.operator === 'Exists' || (toleration.value ?? '') === (taint.value ?? ''))))
}

/**
 * The pods that no other node has room for, when they are moved: they will wait until there is. The requests of the pods
 * count, as they do for Kubernetes
 * @param moving
 * @param nodes the nodes they may go to
 * @param pods all the pods of the cluster
 */
export function withoutRoom(moving: KubeObject[], nodes: KubeObject[], pods: KubeObject[]): KubeObject[] {
    const rooms = nodes.map((node: KubeObject): { node: KubeObject, free: Room } => {
        const free: Room = {cpu: quantity(node.status?.allocatable?.cpu), memory: quantity(node.status?.allocatable?.memory)}
        for (const pod of pods) {
            if (pod.spec?.nodeName !== node.metadata.name || isFinished(pod)) continue
            const {cpu, memory} = requestsOf(pod)
            free.cpu -= cpu
            free.memory -= memory
        }
        return {node: node, free: free}
    })
    return [...moving].sort((one: KubeObject, other: KubeObject): number => requestsOf(other).memory - requestsOf(one).memory).filter((pod: KubeObject): boolean => {
        const {cpu, memory} = requestsOf(pod)
        const room = rooms.find(({node, free}): boolean => free.cpu >= cpu && free.memory >= memory && mayRunOn(pod, node))
        if (!room) return true
        room.free.cpu -= cpu
        room.free.memory -= memory
        return false
    })
}

/**
 * Whether a Node is ready
 * @param node
 */
export function isReady(node: KubeObject): boolean {
    return !!(node.status?.conditions as { type: string, status: string }[] | undefined)?.some(({type, status}): boolean => type === 'Ready' && status === 'True')
}
