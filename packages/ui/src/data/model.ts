import type {SecurityLevel, Unfit} from 'shared/security'
import type {NodeView, Operation, Plan, Reason, Role} from 'shared'
import type {Permission} from 'shared/access'
import type {Choice} from 'shared/samples'
import type {Order, Subject, Target} from '../change/orders'
import type {Removal} from '../change/removal'
import type {Difference} from '../change/patch'
import type {ScalerDraft} from '../change/scaler'
import type {Bundle, SaveStep} from '../edit/model'
import type {Piece} from '../create/pieces'
import type {Ending} from '../terminal/protocol'
import type {Kind} from './kinds'
import type {Followed, ListSpec} from './list'
import type {LogReader, LogSource} from '../logs/follow'
import type {ClusterData, ClusterOverview, Grouping, KubeObject, LayerSpec, Layout, NamespaceOverview} from 'shared/health'
import type {HelmApi} from '../helm/model'
import type {CredentialsApi} from '../live/credentials'
import type {TokensApi} from '../live/tokens'
import type {UsersApi} from '../live/users'
import type {Brand} from 'shared/brand'
import type {ReleasesApi} from '../settings/model'
import type {TailnetApi} from '../tailnet/model'
import type {LanApi} from '../nodes/lan'
import type {UsageApi} from './history'
import type {MachinesApi} from '../nodes/machines'
import type {StructureApi} from '../structure/api'

/**
 * Where the connection is broken: between the browser and k3nest, or between k3nest and the API of the cluster. The third
 * one, between k3nest and a node, belongs to that node
 */
export interface Link {
    state: 'up' | 'browser' | 'api'
    /**
     * Nothing is broken when k3nest is just starting the cluster, or stopping it
     */
    phase?: 'starting' | 'stopping'
    /**
     * What it is at while it starts: a code of the supervisor
     */
    doing?: string
    /**
     * The browser opens no live connection: everything is read again every few seconds
     */
    polling?: true
    /**
     * Until when the data was right, ISO 8601
     */
    since?: string
    reason?: Reason
}

/**
 * What a node carries, from the metrics and the pods of the cluster. Missing numbers are missing, never 0
 */
export interface NodeLoad {
    cpu?: number
    memory?: number
    pods?: number
    /**
     * The last line of its serial console, while it is being installed
     */
    lastLine?: string
}

/**
 * What every page may show without asking for more
 */
export interface Snapshot {
    link: Link
    /**
     * Who is signed in
     */
    person?: { name: string, role: Role }
    /**
     * What this person may do with k3nest itself
     */
    may: readonly Permission[]
    cluster: ClusterOverview | undefined
    nodes: NodeView[]
    /**
     * Whether the list of the nodes has come: without it, no nodes mean nothing
     */
    nodesKnown: boolean
    /**
     * k3nest has switched its virtual machines on and waits for their nodes: one that is not ready yet is starting
     */
    starting?: boolean
    load: Record<string, NodeLoad>
    operations: Operation[]
    /**
     * What this person may do in a namespace, where somebody asked: by the name of the namespace whether the workloads can be
     * changed, and by <namespace>/<doing> the rest
     */
    rights: Record<string, boolean>
}

export interface NewNodes {
    count: number
    cpus: number
    /**
     * MiB
     */
    memory: number
    /**
     * GiB
     */
    disk: number
}

/**
 * What new nodes are like unless the person says otherwise, and how far each size goes
 */
export interface Sizes {
    defaults: NewNodes
    most: NewNodes
}

/**
 * What is on the screen, and has to be loaded for it: one namespace, all of them with their pods, or the nodes with what they
 * carry
 */
export type Wanted = { namespace: string } | 'all' | 'nodes'

/**
 * Why lists are not there, by list
 */
export type Trouble = Partial<Record<keyof ClusterData, Reason>>

/**
 * What became of an object that shall be made, or what would.
 *  new      Kubernetes would take it
 *  later    it needs another one of the same order first, and can only be judged then
 *  made     it is there now
 *  exists   there is one of this name: it is left as it is
 *  unknown  the cluster has no such kind
 *  refused  with the reason
 */
export interface Trial {
    piece: Piece
    kind?: Kind
    namespace?: string
    state: 'new' | 'later' | 'made' | 'exists' | 'unknown' | 'refused'
    reason?: Reason
}

/**
 * A container, or a virtual machine: a shell in it, or what comes over its serial line
 */
export type TerminalPlace = { namespace: string, pod: string, container: string } | { node: string, what: 'shell' | 'log' }

/**
 * A terminal that was opened
 */
export interface TerminalTalk {
    /**
     * false: it was refused on the way. ended says more
     */
    opened: boolean
    ended: Promise<Ending>
    send(text: string): void
    resize(cols: number, rows: number): void
    close(): void
}

export interface Terminals {
    /**
     * @param take gets what is written, in pieces
     * @returns nothing when the person did not give the password
     * @throws ApiError with the reason it is refused for
     */
    open(place: TerminalPlace, size: { cols: number, rows: number }, take: (data: Uint8Array) => void, signal: AbortSignal): Promise<TerminalTalk | undefined>
}

/**
 * Where a right is asked for that is about no namespace: of a node, of a volume
 */
export const OF_NONE: string = '*'

/**
 * Something a person may do beside changing workloads: open a terminal, delete a pod, or change or delete the objects of a
 * kind, such as update:apps/deployments
 */
export type Doing = 'exec' | 'delete' | `${'create' | 'update' | 'delete'}:${string}/${string}`

export interface Manager {
    /**
     * @param before the autoscaler there is, when there is one
     */
    saveScaler(target: Target, before: KubeObject | undefined, draft: ScalerDraft): Promise<void>
    removeScaler(scaler: KubeObject): Promise<void>
    removeWorkload(target: Target, uid: string): Promise<void>
    /**
     * Put an edited object in the place of the one it was made of
     * @param trial only find out what would become of it
     * @returns what is different afterwards
     * @throws Conflict when somebody else has changed it since
     */
    replace(path: string, base: KubeObject, next: KubeObject, trial: boolean): Promise<Difference[]>
    /**
     * Read a workload for the editor, with the Services and the Ingresses of its namespace
     */
    open(target: Target): Promise<Bundle>
    /**
     * Do one step of what an editor has to save: a workload, or what stands beside it
     * @param trial only find out what would become of it
     * @returns what is different afterwards
     * @throws Conflict when somebody else has changed the same place since
     */
    save(namespace: string, step: SaveStep, trial: boolean): Promise<Difference[]>
    /**
     * Make one object. One of the same name is never touched
     */
    make(kind: Kind, object: KubeObject): Promise<void>
    /**
     * Change an object at the places where two versions of it differ
     * @param from as it was read
     * @throws Conflict when somebody else has changed the same place since
     */
    alter(kind: Kind, from: KubeObject, to: KubeObject): Promise<void>
    /**
     * Change some values of a Secret. Nobody else may have changed it since it was read
     * @param set the new values, as text
     * @param drop the keys that go
     * @param fixed whether it cannot be changed any more afterwards
     */
    alterSecret(secret: KubeObject, set: Record<string, string>, drop: string[], fixed: boolean): Promise<void>
    /**
     * Delete objects of any kind, a few at a time. One that is refused does not stop the others
     * @param tell is called for each: with what went wrong, or without
     */
    removeEach(all: readonly Removal[], tell: (index: number, error?: unknown) => void): Promise<void>
    /**
     * The pods there are now that a namespace would refuse at a level of security. Nothing is changed
     */
    unfit(namespace: string, level: SecurityLevel): Promise<Unfit[]>
}

export interface Creator {
    /**
     * Find out what would become of objects. Nothing is made
     * @param namespace for those that name none
     * @returns them in the order in which they can be made
     */
    attempt(pieces: readonly Piece[], namespace: string): Promise<Trial[]>
    make(trial: Trial): Promise<Trial>
}

/**
 * Where the pages get their data and leave their orders. The demonstration has one of its own
 */
export interface VolumesApi {
    planMove(namespace: string, claim: string, to: string, signal?: AbortSignal): Promise<Plan>
    /**
     * @param plan the hash of the one that was shown
     */
    move(namespace: string, claim: string, to: string, plan: string): Promise<void>
}

export interface Source {
    subscribe(listener: () => void): () => void
    snapshot(): Snapshot
    /**
     * Keep something loaded until what is returned is called. Nothing else is followed
     */
    open(wanted: Wanted): () => void
    /**
     * What could not be loaded, of the whole cluster and of a namespace. Empty when nothing is wrong
     */
    trouble(namespace?: string): Trouble
    /**
     * As far as it is loaded: undefined while it is loading, null when there is no such namespace
     */
    namespace(name: string, grouping?: Grouping): NamespaceOverview | undefined | null
    /**
     * What new nodes are like, and how far the host goes
     */
    sizes(): Promise<Sizes>
    planRebuild(node: string): Promise<Plan>
    /**
     * Destroy a node and build it again
     * @param plan the hash of the one that was shown
     * @param allow the losses that were accepted
     * @param confirm the name of the node, as it was typed
     */
    rebuildNode(node: string, plan: string, allow: string[], confirm: string): Promise<void>
    planRecovery(node: string): Promise<Plan>
    /**
     * Go on with one server alone, when the others are lost and the cluster stands still
     * @param plan the hash of the one that was shown
     * @param allow the losses that were accepted
     * @param confirm the name of the node, as it was typed
     */
    recover(node: string, plan: string, allow: string[], confirm: string): Promise<void>
    /**
     * Move the pods of a node to the others. Not there where nothing can be moved
     */
    planDrain?(node: string): Promise<Plan>
    drainNode?(node: string, plan: string, allow: string[], confirm: string): Promise<void>
    /**
     * Move the data of a claim to another node, where it is on the disk of one. Not there where k3nest has no nodes
     */
    volumes?: VolumesApi
    startNode(node: string): Promise<void>
    /**
     * Answer an operation: it was interrupted, has failed, waits for something, or shall be cancelled
     */
    decide(operation: string, choice: Choice): Promise<void>
    /**
     * What was written down of an operation
     * @param after how much of it is known already
     */
    operationLog(operation: string, after: number): Promise<{ text: string, size: number }>
    /**
     * A pod as far as it is kept, when its namespace is loaded
     */
    pod(namespace: string, name: string): KubeObject | undefined
    logs: LogReader
    /**
     * A list of any kind. The same question gives the same one
     */
    list(spec: ListSpec): Followed
    /**
     * Read one object as it is. Reading a Secret is written down by k3nest, and only done when somebody asks for it
     */
    read(path: string): Promise<KubeObject>
    /**
     * The kinds the API of this cluster has
     */
    kinds(): Promise<Kind[]>
    /**
     * How many objects there are at a path
     */
    count(path: string): Promise<number>
    /**
     * Helm, where the supervisor runs it
     */
    readonly helm?: HelmApi
    /**
     * What lets other programs into the cluster
     */
    readonly credentials?: CredentialsApi
    /**
     * What lets the programs of an AI in
     */
    readonly tokens?: TokensApi

    readonly users?: UsersApi

    readonly setBrand?: (brand: Brand) => Promise<Brand>
    /**
     * Connect to a cluster that k3nest did not make, where the supervisor has none yet
     */
    connect?(kubeconfig: string): Promise<{ address: string }>
    /**
     * The network of the external nodes, where the supervisor has nodes
     */
    readonly tailnet?: TailnetApi
    /**
     * The downloads of k3s, where the supervisor installs it
     */
    readonly releases?: ReleasesApi
    /**
     * The addresses of the virtual machines in the local network, where the supervisor has any
     */
    readonly lan?: LanApi
    /**
     * What pods and nodes have used over the last hours, where the supervisor keeps it
     */
    readonly usage?: UsageApi
    /**
     * External machines, where the supervisor has nodes
     */
    readonly machines?: MachinesApi
    /**
     * Changes of the structure of the cluster, several at once
     */
    readonly structure?: StructureApi
    /**
     * Save the log of a container as a file. Not there where nothing can be saved
     */
    download?(source: LogSource): Promise<void>
    /**
     * The layers of a namespace. The same object as long as they are the same
     */
    layout(namespace: string): Layout
    /**
     * Write down other layers, or take them away. Not there where nothing can be kept
     * @param layers undefined: none of its own any more
     * @param version what was seen: where somebody else was faster nothing is written
     */
    saveLayout?(namespace: string, layers: readonly LayerSpec[] | undefined, version: string | undefined): Promise<void>
    /**
     * Ask whether this person may change the workloads of a namespace: the answer is in the snapshot
     */
    askRight(namespace: string, what?: Doing): void
    /**
     * Read what one has to know before changing a workload: with the versions it can go back to, or with who else sets the
     * number of its replicas
     */
    look(target: Target, wanted?: 'revisions' | 'scale'): Promise<Subject>
    /**
     * Change a workload. Nothing is written when somebody else has changed the same place, or when more would change than was
     * asked for, until that is accepted
     * @returns what else would change; undefined when it is done
     */
    change(target: Target, order: Order, accepted?: boolean): Promise<Difference[] | undefined>
    /**
     * Change many, a few at a time
     * @returns what went wrong
     */
    changeAll(orders: [Target, Order][], onDone: (count: number) => void): Promise<{ target: Target, error: unknown }[]>
    /**
     * Makes new objects. Not there where none can be made
     */
    creator?: Creator
    /**
     * Not there where nothing runs
     */
    terminals?: Terminals
    /**
     * Delete a pod. One of the same name that came in the meantime is left alone
     */
    removePod?(namespace: string, name: string, uid: string): Promise<void>
    /**
     * Not there where nothing is kept: to delete a workload, to set its autoscaler, and to put an edited object in its place
     */
    manager?: Manager
}
