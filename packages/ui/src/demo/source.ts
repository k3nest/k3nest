import type {NodeView, Operation, Plan, Reason, StructureChange, StructurePlan} from 'shared'
import type {UsageHistory} from 'shared/usage'
import type {UsageApi} from '../data/history'
import {madeHistory, podMeasures} from './usage'
import type {StructureApi} from '../structure/api'
import {permissionsOf, type Permission} from 'shared/access'
import {
    clusterOverview, judgeNode, LAYOUT_KEY, LAYOUT_NAME, layoutOf, namespaceOverview, quantityOf, type ClaimView, type ClusterData, type ClusterOverview, type Grouping, type Judgement, type KubeObject, type LayerSpec, type Layout, type NamespaceOverview
} from 'shared/health'
import {advanceSample, changeSample, Fleet, FLEET_HOST, sampleCluster, SAMPLE_NAMESPACE, versionOf, versionsOf, type Choice, type FleetVolume} from 'shared/samples'
import {ApiError, pause} from '../api/http'
import {applied} from '../change/apply'
import {patchOf, revisionsOf, selectorOf, subjectOf, type Order, type Patch, type Subject, type Target} from '../change/orders'
import type {Link, NewNodes, NodeLoad, Sizes, Snapshot, Source, Trouble} from '../data/model'
import {share} from '../lib/share'
import type {Kind} from '../data/kinds'
import type {Followed, ListSpec, ListState} from '../data/list'
import {DEMO_KINDS, listIn, objectIn} from './lists'
import {demoLogs} from './logs'
import {onSetting, setting, type Setting} from './setting'
import {demoHelm} from './helm'
import type {CredentialsApi} from '../live/credentials'
import type {TokensApi} from '../live/tokens'
import type {UsersApi} from '../live/users'
import {demoTailnet} from './tailnet'
import {demoMachines} from './machines'

/**
 * A change of the cluster every few seconds: what comes within 300 ms is drawn at once, and no more than that comes
 */
const STORY: number = 3500
const WORK: number = 300
const NOTHING: Trouble = {}
const ME: Operation['by'] = {kind: 'user', name: 'admin'}
const ALL: readonly Permission[] = permissionsOf('administrator')
const LISTS = {Deployment: 'deployments', StatefulSet: 'statefulSets', DaemonSet: 'daemonSets', CronJob: 'cronJobs', Job: 'jobs'} as const

/**
 * A cluster that does not exist. Its objects are those of the Kubernetes API, and go through the same judgement as real ones
 */
class Demonstration implements Source {
    #setting: Setting = setting()
    #data!: ClusterData
    #fleet!: Fleet
    #others: Map<string, ClusterData> = new Map()
    /**
     * The pods of the other namespaces, for the page of all
     */
    #beyond: Pick<ClusterData, 'pods' | 'podMetrics'> = {}
    #pages: Map<string, NamespaceOverview> = new Map()
    /**
     * The versions of the workloads that were looked at
     */
    #kept: Map<string, KubeObject[]> = new Map()
    #fresh: Set<string> = new Set()
    #known: Map<string, Layout> = new Map()
    /**
     * The layers that were chosen here. They last as long as the page
     */
    #layouts: KubeObject[] = []
    #snapshot!: Snapshot
    #link: Link = {state: 'up'}
    #tick: number = 0
    #listeners: Set<() => void> = new Set()

    public constructor() {
        this.#begin()
        onSetting(() => {
            const next: Setting = setting()
            const same: boolean = next.n === this.#setting.n && next.scene === this.#setting.scene && next.layers === this.#setting.layers
            this.#setting = next
            if (!same) this.#begin()
            this.#connect()
            this.#publish()
        })
        this.#connect()
        this.#publish()
        setInterval(() => this.#live() && this.#story(), STORY)
        setInterval(() => {
            if (this.#live() && this.#fleet.tick(Date.now())) this.#publish()
        }, WORK)
    }

    public subscribe = (listener: () => void): (() => void) => {
        this.#listeners.add(listener)
        return () => this.#listeners.delete(listener)
    }

    public snapshot = (): Snapshot => this.#snapshot

    public open = (): (() => void) => () => undefined

    public trouble = (): Trouble => NOTHING

    public namespace = (name: string, grouping?: Grouping): NamespaceOverview | undefined | null => {
        if (!name) return undefined
        if (!this.#data.namespaces?.some((object: KubeObject) => object.metadata.name === name)) return null
        const key: string = `${name}|${grouping ?? ''}`
        if (this.#fresh.has(key)) return this.#pages.get(key)
        const page: NamespaceOverview = share(this.#pages.get(key), namespaceOverview({...this.#of(name), layouts: this.#layouts}, name, {now: new Date(this.#until()), grouping}))
        //Asked for without a grouping it gives the best one, which is then asked for by its name
        for (const each of grouping ? [key] : [key, `${name}|${page.grouping}`]) {
            this.#pages.set(each, page)
            this.#fresh.add(each)
        }
        return page
    }

    public sizes = (): Promise<Sizes> => Promise.resolve({defaults: {count: 1, cpus: 2, memory: 3072, disk: 20}, most: {count: 20, cpus: FLEET_HOST.cpus, memory: 16_384, disk: 500}})

    public planRebuild = async (node: string): Promise<Plan> => {
        await pause(200)
        const plan: Plan | undefined = this.#fleet.planRemoval(node, 'node.rebuild')
        if (!plan) throw new ApiError({code: 'E_NODE_UNKNOWN'}, 404)
        return plan
    }

    public rebuildNode = async (node: string): Promise<void> => {
        this.#fleet.take(node, this.#fleet.planRemoval(node, 'node.rebuild')!, ME, Date.now())
        this.#publish()
    }

    //The cluster of the demonstration always answers: nothing offers this
    public planRecovery = (): Promise<Plan> => Promise.reject(new ApiError({code: 'E_REFUSED'}, 409))

    public recover = (): Promise<void> => Promise.reject(new ApiError({code: 'E_REFUSED'}, 409))

    public startNode = async (node: string): Promise<void> => {
        this.#fleet.start(node, ME, Date.now())
        this.#publish()
    }

    public decide = async (operation: string, choice: Choice): Promise<void> => {
        if (!this.#fleet.decide(operation, choice, Date.now())) throw new ApiError({code: 'E_CHOICE'}, 409)
        this.#publish()
    }

    public operationLog = async (operation: string, after: number): Promise<{ text: string, size: number }> => {
        const text: string = this.#fleet.logOf(operation)
        return {text: text.slice(after), size: text.length}
    }

    /**
     * Bring the newest operation into a state in which somebody has to decide
     */
    public stir = (what: 'wait' | 'interrupt' | 'fail'): boolean => {
        const done: boolean = this.#fleet.trouble(what, Date.now())
        this.#publish()
        return done
    }

    public pod = (namespace: string, name: string): KubeObject | undefined => this.#of(namespace).pods?.find(({metadata}: KubeObject) => metadata.name === name && metadata.namespace === namespace)

    public logs = demoLogs

    public list = (spec: ListSpec): Followed => /\/(replicasets|controllerrevisions)$/.test(spec.path) ? this.#versionList(spec) : listIn((namespace: string | undefined) => this.#everything(namespace), spec, this.subscribe)

    public read = async (path: string): Promise<KubeObject> => {
        await pause(200)
        return objectIn((namespace: string | undefined) => this.#everything(namespace), path)
    }

    public kinds = (): Promise<Kind[]> => Promise.resolve(DEMO_KINDS)

    public count = async (path: string): Promise<number> => this.list({path}).state.items?.length ?? 0

    public helm = demoHelm

    public tailnet = demoTailnet

    public credentials: CredentialsApi = {
        all: () => Promise.resolve({port: 6443, credentials: [{id: '0123456789', purpose: 'CI', right: 'namespaceEditor', namespace: 'shop', by: 'alice', createdAt: new Date(Date.now() - 864e5).toISOString(), expiresAt: new Date(Date.now() + 29 * 864e5).toISOString()}]}),
        make: () => Promise.reject(new ApiError({code: 'E_REFUSED'}, 409)),
        revoke: () => Promise.reject(new ApiError({code: 'E_REFUSED'}, 409))
    }

    public tokens: TokensApi = {
        all: () => Promise.resolve([{id: '0123456789', purpose: 'Claude Code', account: {name: 'assistant', displayName: 'assistant'}, role: 'operator', by: 'alice', createdAt: new Date(Date.now() - 2 * 864e5).toISOString(), usedAt: new Date(Date.now() - 36e5).toISOString()}]),
        make: () => Promise.reject(new ApiError({code: 'E_REFUSED'}, 409)),
        revoke: () => Promise.reject(new ApiError({code: 'E_REFUSED'}, 409))
    }

    public users: UsersApi = {
        all: () => Promise.resolve({mode: 'builtin', users: [
            {id: '1', name: 'admin', displayName: 'admin', access: {role: 'administrator', namespaces: []}, self: true},
            {id: '2', name: 'olga', displayName: 'Olga', access: {role: 'operator', namespaces: ['shop']}},
            {id: '3', name: 'victor', displayName: 'Victor', access: {role: 'viewer', namespaces: []}}
        ]}),
        find: () => Promise.resolve([]),
        add: () => Promise.reject(new ApiError({code: 'E_REFUSED'}, 409)),
        setAccess: () => Promise.reject(new ApiError({code: 'E_REFUSED'}, 409)),
        setPassword: () => Promise.reject(new ApiError({code: 'E_REFUSED'}, 409)),
        remove: () => Promise.reject(new ApiError({code: 'E_REFUSED'}, 409))
    }

    public machines = demoMachines

    /**
     * Made up around the usage of now: the sample has no past
     */
    public usage: UsageApi = {
        pods: async (namespace: string, since: number | undefined): Promise<UsageHistory> => {
            const data: ClusterData = this.#of(namespace)
            return madeHistory(this.#until(), podMeasures((data.podMetrics ?? []).filter(({metadata}: KubeObject) => metadata.namespace === namespace), data.pods ?? []), since)
        },
        nodes: async (since: number | undefined): Promise<UsageHistory> => madeHistory(this.#until(), new Map(Object.entries(this.#snapshot.load).flatMap(([name, {cpu, memory}]: [string, NodeLoad]) => cpu === undefined || memory === undefined ? [] : [[name, {cpu, memory}]])), since)
    }

    public structure: StructureApi = {
        plan: async (changes: StructureChange[]): Promise<StructurePlan> => {
            await pause(300)
            return this.#fleet.planStructure(changes)
        },
        apply: async (changes: StructureChange[]): Promise<void> => {
            await pause(200)
            this.#fleet.applyStructure(changes, ME, Date.now())
            this.#publish()
        },
        ranges: async () => ({pods: '10.42.0.0/16', services: '10.43.0.0/16', machines: '10.89.0.0/24'}),
        setRanges: () => Promise.resolve()
    }

    public layout = (namespace: string): Layout => {
        const layout: Layout = share(this.#known.get(namespace), layoutOf(this.#layouts, namespace))
        this.#known.set(namespace, layout)
        return layout
    }

    public saveLayout = async (namespace: string, layers: readonly LayerSpec[] | undefined): Promise<void> => {
        await pause(200)
        this.#layouts = [
            ...this.#layouts.filter(({metadata}: KubeObject) => metadata.namespace !== namespace),
            ...layers ? [{apiVersion: 'v1', kind: 'ConfigMap', metadata: {name: LAYOUT_NAME, namespace, resourceVersion: String(Date.now())}, data: {[LAYOUT_KEY]: JSON.stringify({layers})}} as KubeObject] : []
        ]
        this.#publish()
    }

    public askRight = (): void => undefined

    public look = async (target: Target, wanted?: 'revisions' | 'scale'): Promise<Subject> => {
        await pause(250)
        const object: KubeObject = this.#find(target)
        return {...subjectOf(object, target.kind), ...wanted === 'revisions' ? {revisions: revisionsOf(object, this.#versions(target, object))} : {}}
    }

    public change = async (target: Target, order: Order): Promise<undefined> => {
        await pause(400)
        this.#carryOut(target, order)
        this.#publish()
        return undefined
    }

    public changeAll = async (orders: [Target, Order][], onDone: (count: number) => void): Promise<never[]> => {
        for (const [i, [target, order]] of orders.entries()) {
            await pause(20)
            this.#carryOut(target, order)
            onDone(i + 1)
        }
        this.#publish()
        return []
    }

    /**
     * The versions of the workload that the labels are of
     */
    #versionList({path, labelSelector}: ListSpec): Followed {
        const namespace: string = /\/namespaces\/([^/]+)\//.exec(path)?.[1] ?? ''
        const kinds: readonly ('Deployment' | 'StatefulSet' | 'DaemonSet')[] = path.endsWith('replicasets') ? ['Deployment'] : ['StatefulSet', 'DaemonSet']
        let known: KubeObject[] | undefined
        let state: ListState = {}
        const self: Demonstration = this // eslint-disable-line @typescript-eslint/no-this-alias
        return {
            get state(): ListState {
                const found: KubeObject[] = kinds.flatMap((kind) => (self.#of(namespace)[LISTS[kind]] ?? []).filter((object: KubeObject) => selectorOf(object) === labelSelector).flatMap((object: KubeObject) => self.#versions({namespace, kind, name: object.metadata.name}, object)))
                if (!known || known.length !== found.length || known[0] !== found[0]) [known, state] = [found, {items: found}]
                return state
            },
            subscribe: this.subscribe,
            hold: () => () => undefined
        }
    }

    #find({namespace, kind, name}: Target): KubeObject {
        const object: KubeObject | undefined = this.#of(namespace)[LISTS[kind]]?.find(({metadata}: KubeObject) => metadata.name === name && metadata.namespace === namespace)
        if (!object) throw new ApiError({code: 'K8S_NotFound', params: {name}}, 404)
        return object
    }

    #versions({namespace, kind, name}: Target, object: KubeObject): KubeObject[] {
        const key: string = `${namespace}/${kind}/${name}`
        const kept: KubeObject[] = this.#kept.get(key) ?? (kind === 'Deployment' || kind === 'StatefulSet' || kind === 'DaemonSet' ? versionsOf(kind, object, this.#of(namespace).pods) : [])
        this.#kept.set(key, kept)
        return kept
    }

    #carryOut(target: Target, order: Order): void {
        const {namespace, kind} = target
        const object: KubeObject = this.#find(target)
        const kept: KubeObject[] = this.#versions(target, object)
        const patch: Patch | undefined = patchOf(order, object, kind, new Date())
        if (!patch) return
        const next: ClusterData = changeSample(this.#of(namespace), kind, applied(object, patch), new Date())
        if (namespace === SAMPLE_NAMESPACE) this.#data = next
        else this.#others.set(namespace, next)
        if (order.what === 'image' || order.what === 'rollBack') this.#kept.set(`${namespace}/${kind}/${target.name}`, [versionOf(kind, this.#find(target), revisionsOf(object, kept)[0].number + 1, new Date().toISOString()), ...kept])
    }

    #everything(namespace: string | undefined): ClusterData {
        if (namespace) return this.#of(namespace)
        const all: ClusterData[] = (this.#data.namespaces ?? []).map(({metadata}: KubeObject) => this.#of(metadata.name))
        return {...this.#data, ...Object.fromEntries((['pods', 'services', 'ingresses', 'routes', 'grpcRoutes', 'tlsRoutes', 'tcpRoutes', 'udpRoutes', 'claims', 'warnings', 'quotas', 'owners'] as const).map((list) => [list, all.flatMap((data: ClusterData) => data[list] ?? [])]))}
    }

    #options(open: string | null) {
        const {n, scene, layers} = this.#setting
        return {now: new Date(), workloads: n, scene, layers, open}
    }

    #begin(): void {
        this.#data = sampleCluster(this.#options(SAMPLE_NAMESPACE))
        this.#others.clear()
        this.#kept.clear()
        this.#pages.clear()
        this.#tick = 0
        const names: string[] = (this.#data.namespaces ?? []).map((object: KubeObject) => object.metadata.name).filter((name: string) => name !== SAMPLE_NAMESPACE)
        this.#beyond = {pods: names.flatMap((name: string) => this.#of(name).pods ?? []), podMetrics: names.flatMap((name: string) => this.#of(name).podMetrics ?? [])}
        const now: number = Date.now()
        const judged: [string, Judgement][] = (this.#data.nodes ?? []).map((node: KubeObject) => [node.metadata.name, judgeNode(node, now)])
        this.#fleet = new Fleet(judged.map(([name]: [string, Judgement]) => name), now, this.#setting.scene === 'calm' || this.#setting.scene === 'everything')
        for (const [name, {reason}] of judged) if (reason?.code === 'nodeJoining') this.#fleet.joining(name, now)
        this.#fleet.nodes = this.#fleet.nodes.map((node: NodeView) => {
            const reason: Reason | undefined = judged.find(([name]: [string, Judgement]) => name === node.name)?.[1].reason
            if (!reason || reason.code === 'nodeJoining' || !node.kubernetes) return node
            return {...node, kubernetes: {...node.kubernetes, ready: reason.code === 'cordoned' || reason.code === 'nodePressure', schedulable: reason.code !== 'cordoned'}}
        })
        this.#fleet.volumesOf = (node: string): FleetVolume[] => this.namespace(SAMPLE_NAMESPACE)?.claims.filter((claim: ClaimView) => claim.node === node).map((claim: ClaimView) => ({name: claim.name, namespace: SAMPLE_NAMESPACE, size: claim.size, usedBy: claim.usedBy.join(', ')})) ?? []
        this.#fleet.podsOf = (node: string) => this.#data.pods?.filter((pod: KubeObject) => pod.spec?.nodeName === node).length ?? 0
        this.#fleet.onMoved = (node: string, what: 'left' | 'joined') => this.#move(node, what)
    }

    #of(name: string): ClusterData {
        if (name === SAMPLE_NAMESPACE) return this.#data
        const known: ClusterData | undefined = this.#others.get(name)
        if (known) return known
        const data: ClusterData = sampleCluster(this.#options(name))
        this.#others.set(name, data)
        return data
    }

    #live(): boolean {
        return this.#setting.live && this.#link.state === 'up' && !document.hidden
    }

    #until(): number {
        return this.#link.since ? Date.parse(this.#link.since) : Date.now()
    }

    #connect(): void {
        if (this.#setting.link === this.#link.state) return
        this.#link = this.#setting.link === 'up' ? {state: 'up'} : {state: this.#setting.link, since: new Date().toISOString()}
    }

    #story(): void {
        this.#data = advanceSample(this.#data, ++this.#tick, new Date())
        this.#publish()
    }

    /**
     * The pods of a node that is emptied go to the others, as far as something makes them again
     */
    #move(node: string, what: 'left' | 'joined'): void {
        if (what === 'joined') {
            const like: KubeObject | undefined = this.#data.nodes?.[0]
            if (like) this.#data = {...this.#data, nodes: [...this.#data.nodes ?? [], {...like, metadata: {...like.metadata, name: node, uid: node, creationTimestamp: new Date().toISOString()}, spec: {...like.spec, unschedulable: undefined}}]}
            return
        }
        const others: string[] = this.#fleet.nodes.filter((each: NodeView) => each.name !== node && each.kubernetes?.ready && each.kubernetes.schedulable).map((each: NodeView) => each.name)
        this.#data = {
            ...this.#data,
            nodes: this.#data.nodes?.filter((each: KubeObject) => each.metadata.name !== node),
            pods: this.#data.pods?.filter((pod: KubeObject) => pod.spec?.nodeName !== node || pod.metadata.ownerReferences?.[0]?.kind !== 'DaemonSet')
                .map((pod: KubeObject, i: number) => pod.spec?.nodeName === node && others.length ? {...pod, spec: {...pod.spec, nodeName: others[i % others.length]}} : pod)
        }
    }

    #loads(): Record<string, NodeLoad> {
        const loads: Record<string, NodeLoad> = {}
        const of: Map<string, string> = new Map()
        for (const node of this.#fleet.nodes) if (node.installation === 'installed' && node.kubernetes?.ready) loads[node.name] = {cpu: .12, memory: .7 * 2 ** 30, pods: 6}
        for (const pod of this.#data.pods ?? []) {
            const load: NodeLoad | undefined = loads[pod.spec?.nodeName ?? '']
            if (!load) continue
            of.set(pod.metadata.name, pod.spec!.nodeName)
            load.pods!++
        }
        for (const sample of this.#data.podMetrics ?? []) {
            const load: NodeLoad | undefined = loads[of.get(sample.metadata.name) ?? '']
            if (!load) continue
            for (const {usage} of (sample.containers ?? []) as { usage: Record<string, string> }[]) {
                load.cpu! += quantityOf(usage.cpu) ?? 0
                load.memory! += quantityOf(usage.memory) ?? 0
            }
        }
        for (const node of this.#fleet.nodes) {
            const load: NodeLoad | undefined = loads[node.name]
            //Many made-up pods on small made-up machines: it stays below what they have
            if (load && node.machine) {
                load.cpu = node.machine.cpus * (1 - Math.exp(-load.cpu! / node.machine.cpus))
                load.memory = node.machine.memory * 2 ** 20 * .95 * (1 - Math.exp(-load.memory! / (node.machine.memory * 2 ** 20)))
            }
        }
        for (const [name, lastLine] of Object.entries(this.#fleet.lastLines)) loads[name] = {...loads[name], lastLine}
        return loads
    }

    #publish(): void {
        this.#fresh.clear()
        const before: Snapshot | undefined = this.#snapshot
        const cluster: ClusterOverview = clusterOverview({...this.#data, pods: [...this.#data.pods ?? [], ...this.#beyond.pods ?? []], podMetrics: [...this.#data.podMetrics ?? [], ...this.#beyond.podMetrics ?? []]}, {now: new Date(this.#until())})
        const nodes: NodeView[] = this.#link.state === 'api' ? this.#fleet.views.map((node: NodeView) => ({...node, kubernetes: null})) : this.#fleet.views
        const next: Snapshot = {link: this.#link, person: {name: 'admin', role: 'administrator'}, may: ALL, cluster, nodes, nodesKnown: true, load: this.#loads(), operations: this.#fleet.operations as Operation[], rights: Object.fromEntries(this.#data.namespaces?.map(({metadata}: KubeObject) => [metadata.name, true]) ?? [])}
        this.#snapshot = share(before, next)
        for (const listener of this.#listeners) listener()
    }
}

export const demo: Demonstration = new Demonstration()
