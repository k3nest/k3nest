import type {NodeView, Reason} from 'shared'
import {clusterOverview, LAYOUT_NAME, layoutOf, namespaceOverview, quantityOf, REDIRECTOR, type ClusterData, type ClusterOptions, type ClusterOverview, type Grouping, type InstanceView, type KubeObject, type Layout, type NamespaceOverview} from 'shared/health'
import type {ApiState} from 'shared/live'
import {kubeJson, reach} from '../api/http'
import {session, type SessionState} from '../api/session'
import {KINDS, pathOfKind, type Kind} from '../data/kinds'
import {OF_NONE, type Doing, type Link, type NodeLoad, type Snapshot, type Source, type Trouble, type Wanted} from '../data/model'
import type {Order, Target} from '../change/orders'
import type {Difference} from '../change/patch'
import {now} from '../lib/clock'
import {share} from '../lib/share'
import type {Store} from '../lib/store'
import {carryOut, carryOutAll, look, removePod, rightTo, type Right} from './change'
import {creator} from './create'
import {apiState, channel, doing, followTopics, isAway, isLive, nodeViews, operations} from './line'
import {count, kinds} from './discovery'
import {helmApi} from './helm'
import {setBrand} from './brand'
import {connectCluster, credentialsApi} from './credentials'
import {lanApi} from './lan'
import {usageApi} from './usage'
import {releasesApi} from './releases'
import {tokensApi} from './tokens'
import {usersApi} from './users'
import {tailnetApi} from './tailnet'
import {volumesApi} from './volumes'
import {machinesApi} from './machines'
import {structureApi} from './structure'
import {saveLayout} from './layouts'
import {blocked} from './channel'
import {download, logs} from './logs'
import type {ListSpec, ListState} from '../data/list'
import {listOf, type Kept} from './kept'
import {decide, drainNode, operationLog, planDrain, planRebuild, planRecovery, rebuildNode, recover, sizes, startNode} from './nodes'
import {node, owner, plain, pod, workload} from './project'
import {alter, alterSecret, make, open, removeEach, removeScaler, removeWorkload, replace, save, saveScaler, unfit} from './manage'
import {terminals} from './terminals'

/**
 * Changes are gathered for so long before anything is drawn, in milliseconds: a rollout of many pods is one picture
 */
const GATHER: number = 300

/**
 * How long a page waits for the pods, which say why something is wrong, before it is drawn without them
 */
const PATIENCE: number = 1200

/**
 * Some judgements are about the time that has gone by
 */
const BEAT: number = 15_000

const SAMPLES: number = 20_000

/**
 * What k3nest does while the nodes of a cluster that exists start
 */
const STARTING: ReadonlySet<string> = new Set(['starting', 'waiting'])

/**
 * k3s without its metrics server is a choice, and nothing to report
 */
const METRICS: ReadonlySet<string> = new Set(['podMetrics', 'nodeMetrics'])

/**
 * Many clusters have no Gateway API, and need none
 */
const OPTIONAL: ReadonlySet<string> = new Set([...METRICS, 'gateways', 'gatewayClasses', 'redirectors', 'routes', 'grpcRoutes', 'tlsRoutes', 'tcpRoutes', 'udpRoutes'])

type Lists = Partial<Record<keyof ClusterData | 'nodeMetrics', Kept>>

const CLUSTER: Record<string, ListSpec> = {
    namespaces: {path: '/api/v1/namespaces', project: plain},
    deployments: {path: '/apis/apps/v1/deployments', project: workload},
    statefulSets: {path: '/apis/apps/v1/statefulsets', project: workload},
    daemonSets: {path: '/apis/apps/v1/daemonsets', project: workload},
    jobs: {path: '/apis/batch/v1/jobs', project: workload},
    cronJobs: {path: '/apis/batch/v1/cronjobs', project: workload},
    nodes: {path: '/api/v1/nodes', project: node},
    classes: {path: '/apis/networking.k8s.io/v1/ingressclasses', project: plain},
    gateways: {path: '/apis/gateway.networking.k8s.io/v1/gateways', project: plain},
    gatewayClasses: {path: '/apis/gateway.networking.k8s.io/v1/gatewayclasses', project: plain},
    redirectors: {path: pathOfKind(KINDS.middlewares), fieldSelector: `metadata.name=${REDIRECTOR}`, project: plain},
    layouts: {path: '/api/v1/configmaps', fieldSelector: `metadata.name=${LAYOUT_NAME}`, project: plain}
}

/**
 * How often the metrics are read: less often on a phone
 */
const pace = (): number => matchMedia('(pointer: coarse) and (max-width: 640px)').matches ? 3 * SAMPLES : SAMPLES

const within = (namespace: string): Record<string, ListSpec> => {
    const core: string = `/api/v1/namespaces/${namespace}`
    return {
        pods: {path: `${core}/pods`, fieldSelector: 'status.phase!=Succeeded', project: pod, rank: 1},
        services: {path: `${core}/services`, project: plain, rank: 1},
        ingresses: {path: `/apis/networking.k8s.io/v1/namespaces/${namespace}/ingresses`, project: plain, rank: 1},
        routes: {path: pathOfKind(KINDS.routes, namespace), project: plain, rank: 1},
        ...Object.fromEntries((['grpcRoutes', 'tlsRoutes', 'tcpRoutes', 'udpRoutes'] as const).map((name) => [name, {path: pathOfKind(KINDS[name], namespace), project: plain, rank: 2}])),
        claims: {path: `${core}/persistentvolumeclaims`, project: plain, rank: 1},
        warnings: {path: `${core}/events`, fieldSelector: 'type=Warning', project: plain, rank: 2},
        quotas: {path: `${core}/resourcequotas`, project: plain, rank: 2},
        podMetrics: {path: `/apis/metrics.k8s.io/v1beta1/namespaces/${namespace}/pods`, every: pace(), rank: 3}
    }
}

/**
 * The pods of all namespaces: only they say why something does not run, and what is on a node
 */
const wide = (wanted: 'all' | 'nodes'): Record<string, ListSpec> => ({
    pods: {path: '/api/v1/pods', fieldSelector: 'status.phase!=Succeeded', project: pod, rank: 1},
    ...wanted === 'all' ? {podMetrics: {path: '/apis/metrics.k8s.io/v1beta1/pods', every: pace(), rank: 3}} : {nodeMetrics: {path: '/apis/metrics.k8s.io/v1beta1/nodes', every: pace(), rank: 3}}
})

const listsOf = (specs: Record<string, ListSpec>): Lists => Object.fromEntries(Object.entries(specs).map(([name, spec]: [string, ListSpec]) => [name, listOf(spec)]))

/**
 * A namespace that is on the screen, or all of them
 */
interface Opened {
    lists: Lists
    count: number
    release: () => void
    at: number
    /**
     * The resources of operators whose pods are in the namespace, by kind. undefined: it is being found out where they are
     */
    owners: Map<string, { kept: Kept, release: () => void } | undefined>
}

/**
 * What Kubernetes is asked about a right
 */
function rightOf(space: string, what: Doing | undefined): Right {
    const namespace: string | undefined = space === OF_NONE ? undefined : space
    if (!what) return {verb: 'patch', group: 'apps', resource: 'deployments', namespace}
    if (what === 'exec') return {verb: 'create', group: '', resource: 'pods/exec', namespace}
    if (what === 'delete') return {verb: 'delete', group: '', resource: 'pods', namespace}
    const [, verb, group, resource] = /^(\w+):([^/]*)\/(.+)$/.exec(what)!
    return {verb, group, resource, namespace}
}

/**
 * The cluster as it is: from the lists of Kubernetes and what k3nest tells, both followed
 */
class Live implements Source {
    readonly #listeners: Set<() => void> = new Set()

    readonly #cluster: Lists = listsOf(CLUSTER)

    readonly #opened: Map<string, Opened> = new Map()

    readonly #pages: Map<string, NamespaceOverview> = new Map()

    readonly #fresh: Set<string> = new Set()

    readonly #layouts: Map<string, Layout> = new Map()

    #snapshot: Snapshot = {link: {state: 'up'}, may: [], cluster: undefined, nodes: [], nodesKnown: false, load: {}, operations: [], rights: {}}

    #timer: ReturnType<typeof setTimeout> | undefined

    #troubles: Map<string, Trouble> = new Map()

    readonly #rights: Map<string, Store<boolean | undefined>> = new Map()

    public constructor() {
        this.#hold(Object.values(this.#cluster))
        for (const store of [apiState, nodeViews, operations, reach, session, blocked, doing]) store.subscribe(this.#soon)
        const connect = (): void => {
            const {state} = session.get()
            if (state === 'in') channel.start()
            else if (state !== 'checking') channel.stop()
        }
        session.subscribe(connect)
        connect()
        followTopics(new AbortController().signal)
        const wake = (): void => {
            if (document.hidden) return
            channel.retry()
            this.#soon()
        }
        addEventListener('online', wake)
        document.addEventListener('visibilitychange', wake)
        setInterval(() => document.hidden || this.#publish(), BEAT)
        this.#publish()
    }

    public subscribe = (listener: () => void): (() => void) => {
        this.#listeners.add(listener)
        return () => this.#listeners.delete(listener)
    }

    public snapshot = (): Snapshot => this.#snapshot

    public open = (wanted: Wanted): (() => void) => {
        const name: string = typeof wanted === 'string' ? `*${wanted}` : wanted.namespace
        const opened: Opened = this.#opened.get(name) ?? this.#begin(name, typeof wanted === 'string' ? wide(wanted) : within(name))
        opened.count++
        this.#soon()
        return () => {
            if (--opened.count) return
            opened.release()
            for (const each of opened.owners.values()) each?.release()
            opened.owners.clear()
            this.#opened.delete(name)
        }
    }

    public namespace = (name: string, grouping?: Grouping): NamespaceOverview | undefined | null => {
        if (!name) return undefined
        const all: KubeObject[] | undefined = this.#cluster.namespaces?.state.items
        if (all && !all.some((object: KubeObject) => object.metadata.name === name)) return null
        const key: string = `${name}|${grouping ?? ''}`
        if (this.#fresh.has(key)) return this.#pages.get(key)
        if (!this.#ready(name)) return undefined
        const page: NamespaceOverview = share(this.#pages.get(key), namespaceOverview(this.#data(name), name, {now: this.#at(), grouping}))
        //Without its layer something would be drawn in one place and go to another a moment later
        if (!this.#follow(name, page.instances) && !this.#pages.has(key)) return undefined
        //Asked for without a grouping it gives the best one, which is then asked for by its name
        for (const each of grouping ? [key] : [key, `${name}|${page.grouping}`]) {
            this.#pages.set(each, page)
            this.#fresh.add(each)
        }
        return page
    }

    public trouble = (namespace?: string): Trouble => {
        const key: string = namespace ?? ''
        const lists: Lists = {...this.#cluster, ...namespace ? this.#opened.get(namespace)?.lists : {}}
        const found: Trouble = {}
        for (const [name, kept] of Object.entries(lists) as [keyof ClusterData, Kept][]) {
            const {items, reason}: ListState = kept.state
            //Without the chosen layers there are those everybody begins with
            if (items || !reason || isAway(reason) || name === 'layouts' || OPTIONAL.has(name) && reason.code === 'K8S_NotFound') continue
            found[name] = reason
        }
        const result: Trouble = share(this.#troubles.get(key), found)
        this.#troubles.set(key, result)
        return result
    }

    public pod = (namespace: string, name: string): KubeObject | undefined => this.#opened.get(namespace)?.lists.pods?.state.items?.find(({metadata}: KubeObject) => metadata.name === name)

    public logs = logs

    public download = download

    public list = listOf

    public read = (path: string): Promise<KubeObject> => kubeJson<KubeObject>(path)

    public kinds = kinds

    public count = count

    public helm = helmApi

    public tailnet = tailnetApi

    public volumes = volumesApi

    public releases = releasesApi

    public lan = lanApi

    public usage = usageApi

    public credentials = credentialsApi

    public tokens = tokensApi

    public users = usersApi

    public setBrand = setBrand

    public connect = connectCluster

    public machines = machinesApi

    public structure = structureApi

    public layout = (namespace: string): Layout => {
        const layout: Layout = share(this.#layouts.get(namespace), layoutOf(this.#cluster.layouts?.state.items, namespace))
        this.#layouts.set(namespace, layout)
        return layout
    }

    public saveLayout = saveLayout

    public sizes = sizes

    public planRebuild = planRebuild

    public rebuildNode = rebuildNode

    public planDrain = planDrain

    public drainNode = drainNode

    public planRecovery = planRecovery

    public recover = recover

    public startNode = startNode

    public decide = decide

    public operationLog = operationLog

    public askRight = (namespace: string, what?: Doing): void => {
        const key: string = what ? `${namespace}/${what}` : namespace
        if (this.#rights.has(key)) return
        const right: Store<boolean | undefined> = rightTo(rightOf(namespace, what))
        this.#rights.set(key, right)
        right.subscribe(this.#soon)
    }

    public look = look

    public change = (target: Target, order: Order, accepted: boolean = false): Promise<Difference[] | undefined> => carryOut(target, order, accepted)

    public changeAll = carryOutAll

    public creator = creator

    public terminals = terminals

    public removePod = removePod

    public manager = {saveScaler, removeScaler, removeWorkload, replace, open, save, make, alter, alterSecret, removeEach, unfit}

    #begin(name: string, specs: Record<string, ListSpec>): Opened {
        const lists: Lists = listsOf(specs)
        const opened: Opened = {lists, count: 0, release: this.#hold(Object.values(lists)), at: Date.now(), owners: new Map()}
        this.#opened.set(name, opened)
        //It is drawn without the pods after a while
        setTimeout(this.#soon, PATIENCE)
        return opened
    }

    #hold(lists: Kept[]): () => void {
        const all: (() => void)[] = lists.flatMap((kept: Kept) => [kept.hold(), kept.subscribe(this.#soon)])
        return () => {
            for (const release of all) release()
        }
    }

    /**
     * Whether there is enough for a page: every list of workloads, the pods of the namespace, and what tells the layer of those
     * that were given none, unless they are late
     */
    #ready(name: string): boolean {
        if (!Object.values(this.#cluster).every((kept: Kept) => kept.settled)) return false
        const opened: Opened | undefined = this.#opened.get(name)
        return !opened || [opened.lists.pods, opened.lists.services, opened.lists.ingresses, opened.lists.routes].every((kept: Kept | undefined) => !kept || kept.settled) || Date.now() - opened.at >= PATIENCE
    }

    /**
     * Follow the resources that look after pods themselves: their layers and descriptions stand on them
     * @returns whether it is known what they say, or it has taken too long
     */
    #follow(namespace: string, instances: readonly InstanceView[] = []): boolean {
        const opened: Opened | undefined = this.#opened.get(namespace)
        if (!opened) return true
        const wanted: Set<string> = new Set()
        for (const {apiVersion, kind} of instances) if (apiVersion !== 'v1' || kind !== 'Pod') wanted.add(`${apiVersion}/${kind}`)
        for (const key of wanted) {
            if (opened.owners.has(key)) continue
            opened.owners.set(key, undefined)
            void kinds().then((all: Kind[]) => {
                const parts: string[] = key.split('/')
                const found: Kind | undefined = all.find(({group, kind}: Kind) => kind === parts.at(-1) && group === (parts.length > 2 ? parts[0] : ''))
                //Nobody looks at it any more
                if (!found || this.#opened.get(namespace) !== opened || !opened.owners.has(key)) return
                const kept: Kept = listOf({path: pathOfKind(found, namespace), project: owner, rank: 2})
                opened.owners.set(key, {kept, release: this.#hold([kept])})
            }, () => {
                //The next picture asks again
                opened.owners.delete(key)
            })
        }
        return Date.now() - opened.at >= PATIENCE || [...wanted].every((key: string) => opened.owners.get(key)?.kept.settled)
    }

    #data(namespace?: string): ClusterData {
        //Where a list of all namespaces is on the screen, every one of them has its pods
        const lists: Lists = {...this.#cluster, ...namespace ? (this.#opened.get(namespace) ?? this.#opened.get('*all'))?.lists : {}}
        const owners: KubeObject[] = [...(namespace ? this.#opened.get(namespace)?.owners.values() : undefined) ?? []].flatMap((each) => each?.kept.state.items ?? [])
        return {...Object.fromEntries(Object.entries(lists).map(([name, kept]: [string, Kept]) => [name, kept.state.items]).filter(([, items]) => items)), ...owners.length ? {owners} : {}} as ClusterData
    }

    /**
     * How many run beside the workloads, by namespace, as they were when its pods were here last: a number that came and went from one
     * page to the next would say less
     */
    readonly #beside: Map<string, number> = new Map()

    /**
     * The cluster, with the pods there are: of all namespaces, or of those that are open
     */
    #overview(): ClusterOverview {
        const data: ClusterData = this.#data('*all')
        const options: ClusterOptions = {now: this.#at()}
        if (!this.#opened.has('*all')) {
            const open: [string, KubeObject[]][] = [...this.#opened].flatMap(([name, {lists}]): [string, KubeObject[]][] => lists.pods?.state.items && !name.startsWith('*') ? [[name, lists.pods.state.items]] : [])
            if (open.length) Object.assign(data, {pods: open.flatMap(([, pods]) => pods)})
            options.podsOf = new Set(open.map(([name]) => name))
        }
        const overview: ClusterOverview = clusterOverview(data, options)
        for (const one of overview.namespaces) {
            if (one.instances !== undefined) this.#beside.set(one.name, one.instances)
            else if (this.#beside.has(one.name)) one.instances = this.#beside.get(one.name)
        }
        return overview
    }

    /**
     * The time to judge at: what was right then is not made worse by a connection that is gone
     */
    #at(): Date {
        const {since} = this.#snapshot.link
        return new Date(since ? Math.min(Date.parse(since), now()) : now())
    }

    #link(): Link {
        const {up, heard} = reach.get()
        if (!up) return {state: 'browser', since: new Date(heard).toISOString()}
        const api: ApiState | undefined = apiState.get()
        //Without any node there is no API that could answer, and nothing is wrong
        if (!api || api.state === 'ready' || nodeViews.get()?.length === 0) return {state: 'up', ...isLive() ? {} : {polling: true}}
        const reason: Reason | undefined = api.reason
        const now: string | undefined = doing.get()
        return {
            state: 'api', since: api.since, ...reason ? {reason} : {},
            ...reason?.code === 'E_STOPPING' || now === 'stopping' ? {phase: 'stopping'} : api.state === 'starting' ? {phase: 'starting', ...now ? {doing: now} : {}} : {}
        }
    }

    #loads(): Record<string, NodeLoad> {
        const loads: Record<string, NodeLoad> = {}
        const lists: Lists | undefined = this.#opened.get('*nodes')?.lists
        for (const {metadata, usage} of lists?.nodeMetrics?.state.items ?? []) loads[metadata.name] = {cpu: quantityOf(usage?.cpu), memory: quantityOf(usage?.memory)}
        const pods: KubeObject[] | undefined = lists?.pods?.state.items
        for (const {metadata} of pods ? this.#cluster.nodes?.state.items ?? [] : []) loads[metadata.name] = {...loads[metadata.name], pods: 0}
        for (const {spec} of pods ?? []) {
            const load: NodeLoad | undefined = loads[spec?.nodeName ?? '']
            if (load) load.pods!++
        }
        return loads
    }

    readonly #soon = (): void => {
        this.#timer ??= setTimeout(() => {
            this.#timer = undefined
            this.#publish()
            //What is there for the first time does not wait
        }, this.#snapshot.cluster ? GATHER : 30)
    }

    #publish(): void {
        this.#fresh.clear()
        const before: Snapshot = this.#snapshot
        const link: Link = share(before.link, this.#link())
        this.#snapshot = {...before, link}
        const who: SessionState = session.get()
        const person: Snapshot['person'] = who.state === 'in' || who.state === 'covered' ? {name: who.view.identity.displayName || who.view.identity.name, role: who.view.identity.role} : undefined
        const next: Snapshot = {
            link, person, may: who.state === 'in' || who.state === 'covered' ? who.view.permissions : [],
            cluster: this.#ready('*all') ? this.#overview() : before.cluster,
            nodes: (nodeViews.get() ?? []) as NodeView[],
            nodesKnown: nodeViews.get() !== undefined,
            starting: STARTING.has(doing.get() ?? ''),
            load: this.#loads(),
            operations: operations.get() ?? [],
            rights: Object.fromEntries([...this.#rights].flatMap(([name, right]) => right.get() === undefined ? [] : [[name, right.get()!]]))
        }
        this.#snapshot = share(before, next)
        for (const listener of [...this.#listeners]) listener()
    }
}

let one: Live | undefined

export const live = (): Source => one ??= new Live()
