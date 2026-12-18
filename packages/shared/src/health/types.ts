import type {Reason} from '../index.js'

/**
 * The state of anything, by shape, colour and word. It says whether someone has to act, not whether the thing still serves:
 * the reason says that
 *  failed   ◆  will not get well by itself
 *  warning  ▲  works, but look
 *  progress ◔  on its way
 *  ok       ●
 *  idle     ○  stopped on purpose
 *  unknown  ◌  nobody can tell: the connection, the API or the node is gone
 */
export type Mark = 'failed' | 'warning' | 'progress' | 'ok' | 'idle' | 'unknown'

/**
 * From what needs a person most to what needs one least
 */
export const MARKS: readonly Mark[] = ['failed', 'warning', 'unknown', 'progress', 'ok', 'idle']

export type WorkloadKind = 'Deployment' | 'StatefulSet' | 'DaemonSet' | 'CronJob' | 'Job'

export interface PodView {
    name: string
    /**
     * Tells it from another one of the same name
     */
    uid?: string
    /**
     * When it has any
     */
    labels?: Record<string, string>
    node?: string
    mark: Mark
    reason?: Reason
    ready: boolean
    /**
     * Of its containers that run as long as it does: how many are ready, and how many there are
     */
    containers: { ready: number, total: number }
    /**
     * Its address in the cluster, once it has one
     */
    address?: string
    restarts: number
    /**
     * When a container of it last ended, ISO 8601
     */
    lastRestart?: string
    created: string
    /**
     * Since when its mark is what it is, when it is known
     */
    since?: string
}

export interface WorkloadView {
    kind: WorkloadKind
    namespace: string
    name: string
    /**
     * Tells it from another one of the same name
     */
    uid?: string
    /**
     * Its own, not those of its pods. When it has any
     */
    labels?: Record<string, string>
    /**
     * What people call it, from the annotation k3nest.dev/description
     */
    description?: string
    mark: Mark
    /**
     * Why it is not ok. It always lets one tell whether the workload still serves (params ready and wanted)
     */
    reason?: Reason
    /**
     * Since when, when it is known
     */
    since?: string
    ready: number
    wanted: number
    /**
     * The images, the one of the first container first, as written in the template
     */
    images: string[]
    /**
     * The tag of the first image, shortened when it is a digest
     */
    tag: string
    /**
     * When it was last rolled out
     */
    changedAt?: string
    /**
     * The layer somebody has put it into
     */
    layer?: string
    application?: string
    /**
     * Whether a Service selects its pods, and whether an entry leads to it: an Ingress, or a Service that is open by itself
     */
    service: boolean
    entry: boolean
    /**
     * The nodes its pods are on
     */
    nodes: string[]
    /**
     * Without the ones that ended, of which another one took the place or which did what they should: one cell of a tile each.
     * A job that failed has its last one. Empty until the pods of the namespace are loaded
     */
    pods: PodView[]
    /**
     * A CronJob: when it runs. next is there only when the time zone is certain
     */
    schedule?: { expression: string, last?: string, next?: string }
    /**
     * The rollouts of the Deployment are paused: it serves, but a change of it does not arrive
     */
    paused?: true
    /**
     * Its pods are being replaced, or its controller has not looked at the last change yet. The mark does not always tell: a
     * trouble of one pod comes before it
     */
    rolling?: true
}

/**
 * What runs in a namespace and is no workload of Kubernetes: the resource of an operator that looks after pods itself, such as a
 * database, or a pod that somebody made by hand. It is judged by its pods only, as nobody here knows what it means
 */
export interface InstanceView {
    /**
     * Tells it from a workload, which has none
     */
    apiVersion: string
    kind: string
    namespace: string
    name: string
    uid?: string
    /**
     * Of the resource itself, as are the description, the layer and the application: they are known once it is loaded
     */
    labels?: Record<string, string>
    description?: string
    layer?: string
    application?: string
    mark: Mark
    reason?: Reason
    since?: string
    ready: number
    /**
     * How many pods there are. How many there should be only its operator knows
     */
    wanted: number
    images: string[]
    tag: string
    /**
     * When the newest of its pods was made
     */
    changedAt?: string
    nodes: string[]
    pods: PodView[]
}

/**
 * One cause that needs a person. A lost node is one, whatever number of workloads it takes along
 */
export interface Attention {
    id: string
    mark: Mark
    /**
     * What it is about
     */
    subject: { kind: WorkloadKind | 'Node' | 'PersistentVolumeClaim' | 'Ingress' | RouteKind | 'Service', namespace?: string, name: string, apiVersion?: undefined }
        | { kind: string, namespace: string, name: string, apiVersion: string }
    reason: Reason
    since?: string
    /**
     * The workloads it touches, when it is not one itself
     */
    affected?: number
    /**
     * Whether the subject was changed shortly before it went wrong
     */
    changedBefore?: string
    actions: ('logs' | 'rollback' | 'restart' | 'events' | 'node' | 'storage')[]
}

export type Grouping = 'layer' | 'application' | 'kind'

/**
 * A layer of the overview. The id stands in the labels of the workloads; a name only where somebody has chosen one, as the
 * known layers are called in the language of the reader
 */
export interface LayerSpec {
    id: string
    name?: string
    /**
     * Where it stands when that is not where a layer of its kind usually is
     */
    column?: LayerColumn
    /**
     * The name of an icon somebody has chosen. Nobody else gives it one
     */
    icon?: string
}

/**
 * The way of a request goes down the middle. What serves several of the layers there stands beside them
 */
export type LayerColumn = 'left' | 'middle' | 'right'

/**
 * The layers of a namespace, in their order
 */
export interface Layout {
    layers: LayerSpec[]
    /**
     * Who has chosen them: for this namespace, for all, or nobody
     */
    from: 'namespace' | 'cluster' | 'default'
    /**
     * The versions of what they were read from, when there is something: a change says what it has seen
     */
    own?: string
    common?: string
}

export interface WorkloadGroup {
    /**
     * The id of a layer, or other for none; the name of an application; or a kind
     */
    key: string
    counts: Record<Mark, number>
    /**
     * By name. The order never depends on the state
     */
    workloads: WorkloadView[]
    /**
     * What else runs there. Absent when there is nothing
     */
    instances?: InstanceView[]
}

/**
 * The kinds of routes of the Gateway API
 */
export const ROUTE_KINDS = ['HTTPRoute', 'GRPCRoute', 'TLSRoute', 'TCPRoute', 'UDPRoute'] as const

export type RouteKind = typeof ROUTE_KINDS[number]

export interface EntryView {
    /**
     * "*" for any
     */
    host: string
    /**
     * Of a gRPC route the call: /<service>/<method>. Empty where there is none, as of a TLS route
     */
    path: string
    service: string
    workload?: string
    tls: boolean
    mark: Mark
    reason?: Reason
    /**
     * Of a Service that is open to the outside by itself (LoadBalancer, NodePort). Its host is the address of the balancer,
     * or "*" for any node, and its path is empty
     */
    port?: number
    /**
     * What leads here, where it is not the Service itself
     */
    by?: { kind: 'Ingress' | RouteKind, name: string }
}

export interface WarningView {
    at: string
    object: { kind: string, name: string }
    reason: Reason
    count: number
}

export interface ClaimView {
    name: string
    mark: Mark
    reason?: Reason
    size: string
    storageClass?: string
    node?: string
    usedBy: string[]
}

export interface Usage {
    /**
     * Cores and bytes
     */
    cpu: number
    memory: number
    cpuLimit?: number
    memoryLimit?: number
}

/**
 * The page of a namespace
 */
export interface NamespaceOverview {
    namespace: string
    /**
     * Workloads and instances
     */
    total: number
    counts: Record<Mark, number>
    /**
     * The worst first. Empty when all is well
     */
    attention: Attention[]
    grouping: Grouping
    groups: WorkloadGroup[]
    layout: Layout
    entries: EntryView[]
    warnings: WarningView[]
    claims: ClaimView[]
    usage?: Usage
    /**
     * The other namespaces where something needs a person, by name
     */
    elsewhere: string[]
    /**
     * What runs beside the workloads, by name. Absent when there is nothing
     */
    instances?: InstanceView[]
    /**
     * What was not loaded when the page was made: what is empty or false because of it is not known. Absent when all was
     */
    missing?: (keyof ClusterData)[]
}

export interface NamespaceSummary {
    name: string
    /**
     * Made by k3s or Kubernetes, not by a person
     */
    system: boolean
    /**
     * The workloads
     */
    total: number
    /**
     * What runs beside them. Absent when there is nothing, or when its pods are not loaded
     */
    instances?: number
    /**
     * Of both
     */
    counts: Record<Mark, number>
    mark: Mark
    /**
     * Those whose mark is failed, warning or unknown
     */
    needy: number
    usage?: Usage
    changedAt?: string
}

/**
 * The page of all namespaces
 */
export interface ClusterOverview {
    total: number
    counts: Record<Mark, number>
    attention: Attention[]
    namespaces: NamespaceSummary[]
    /**
     * What was not loaded when the page was made. Absent when all was
     */
    missing?: (keyof ClusterData)[]
}

/**
 * A Kubernetes object, as the API gives it
 */
export interface KubeObject {
    apiVersion?: string
    kind?: string
    metadata: {
        name: string
        namespace?: string
        uid?: string
        labels?: Record<string, string>
        annotations?: Record<string, string>
        creationTimestamp?: string
        deletionTimestamp?: string
        generation?: number
        resourceVersion?: string
        ownerReferences?: { apiVersion?: string, kind: string, name: string, uid?: string, controller?: boolean }[]
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    [key: string]: any
}

/**
 * What the pages are made from. undefined: not loaded yet, which is not the same as empty
 */
export interface ClusterData {
    /**
     * Of the whole cluster
     */
    deployments?: KubeObject[]
    statefulSets?: KubeObject[]
    daemonSets?: KubeObject[]
    cronJobs?: KubeObject[]
    jobs?: KubeObject[]
    namespaces?: KubeObject[]
    nodes?: KubeObject[]
    /**
     * The ConfigMaps in which layers are written down: see LAYOUT_NAME
     */
    layouts?: KubeObject[]
    /**
     * The IngressClasses. Not loaded: nothing is said of an Ingress for the lack of one
     */
    classes?: KubeObject[]
    /**
     * The Gateways. Not loaded, or not a kind of this cluster: no HTTPRoute is told to be reached over HTTPS
     */
    gateways?: KubeObject[]
    /**
     * The GatewayClasses: without its class nobody looks after a Gateway
     */
    gatewayClasses?: KubeObject[]
    /**
     * The Middlewares of Traefik that send requests on to HTTPS, those of k3nest. Not loaded, or not a kind of this cluster: nothing is said
     * of an Ingress for the lack of one
     */
    redirectors?: KubeObject[]
    /**
     * Of the namespace that is open
     */
    pods?: KubeObject[]
    services?: KubeObject[]
    ingresses?: KubeObject[]
    /**
     * The HTTPRoutes. Many clusters have no such kind, so that they are missing is not said
     */
    routes?: KubeObject[]
    /**
     * Those of the other kinds, in lists of their own as the API has them
     */
    grpcRoutes?: KubeObject[]
    tlsRoutes?: KubeObject[]
    tcpRoutes?: KubeObject[]
    udpRoutes?: KubeObject[]
    claims?: KubeObject[]
    warnings?: KubeObject[]
    podMetrics?: KubeObject[]
    quotas?: KubeObject[]
    /**
     * The resources that look after pods themselves, whatever kind they are. Without them an instance has no layer
     */
    owners?: KubeObject[]
}
