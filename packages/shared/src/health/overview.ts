import {attentionOf, brokenEntries, isNeedy, type Suspect} from './attention.js'
import {claimUseOf, claimView, judgeClaim, usesClaim, type ClaimUse, type ClaimUser} from './claims.js'
import {entriesOf, judgeBackend, judgeBalancer, selects, type Backend, type JudgedEntry} from './entries.js'
import {countMarks, groupsOf, worstOf, type Running} from './grouping.js'
import {instancesOf, type JudgedInstance} from './instances.js'
import {layoutOf} from './layers.js'
import {byName, controllerOf, later, quantityOf, type Owner} from './kube.js'
import {workloadsIn, type Workload} from './lists.js'
import {judgeNode} from './nodes.js'
import {hasEnded} from './pods.js'
import type {Judgement} from './reasons.js'
import {surroundings, type Surroundings} from './surroundings.js'
import type {
    Attention, ClaimView, ClusterData, ClusterOverview, Grouping, InstanceView, KubeObject, Layout, Mark, NamespaceOverview, NamespaceSummary, PodView, Usage, RouteKind, WorkloadView
} from './types.js'
import {belongings, judgeWorkload, type Belongings, type JudgedWorkload} from './views.js'
import {warningViews} from './warnings.js'
import {workloadOf} from './workloads.js'

export interface OverviewOptions {
    /**
     * The time everything is judged at: the one of the cluster, when the clock of this machine may be wrong
     */
    now: Date
    /**
     * Chosen when a page is opened, and kept while it is open. Without it the best one for the data is chosen
     */
    grouping?: Grouping
}

export interface ClusterOptions extends Pick<OverviewOptions, 'now'> {
    /**
     * The namespaces whose pods are among those given. Without it they are the pods of all
     */
    podsOf?: ReadonlySet<string>
}

/**
 * The lists that are loaded for the whole cluster
 */
const CLUSTER_LISTS: readonly (keyof ClusterData)[] = ['deployments', 'statefulSets', 'daemonSets', 'cronJobs', 'jobs', 'namespaces', 'nodes']

const NAMESPACE_LISTS: readonly (keyof ClusterData)[] = ['pods', 'services', 'ingresses', 'claims', 'warnings', 'podMetrics', 'quotas']

/**
 * The namespaces k3s and Kubernetes make
 */
const SYSTEM_NAMESPACES: ReadonlySet<string> = new Set(['kube-system', 'kube-public', 'kube-node-lease'])

/**
 * How the namespaces begin in which k3nest lets pods talk to each other when a machine has joined. They are there for a minute
 */
export const CHECK_NAMESPACE: string = 'k3nest-check-'

const isSystem = (name: string): boolean => SYSTEM_NAMESPACES.has(name) || name.startsWith(CHECK_NAMESPACE)

/**
 * What was found out about one namespace
 */
interface Found {
    workloads: JudgedWorkload[]
    instances: JudgedInstance[]
    entries: JudgedEntry[]
    claims: { view: ClaimView, suspect: Suspect }[]
    services: Suspect[]
    /**
     * Whether its pods are loaded
     */
    certain: boolean
}

/**
 * What all namespaces have in common
 */
interface Common {
    data: ClusterData
    around: Surroundings
    belongs: Belongings
    nodes: Suspect[]
}

function commonOf(data: ClusterData, now: Date): Common {
    const around: Surroundings = surroundings(data, now)
    return {
        data: data,
        around: around,
        belongs: belongings(data.pods ?? [], data.jobs ?? []),
        nodes: (data.nodes ?? []).map((node: KubeObject): Suspect => ({kind: 'Node', name: node.metadata.name, judgement: judgeNode(node, around.now)}))
    }
}

function within(objects: readonly KubeObject[] | undefined, namespace: string): KubeObject[] {
    return (objects ?? []).filter((object: KubeObject): boolean => object.metadata.namespace === namespace)
}

const ROUTES: readonly [RouteKind, 'routes' | 'grpcRoutes' | 'tlsRoutes' | 'tcpRoutes' | 'udpRoutes'][] = [
    ['HTTPRoute', 'routes'], ['GRPCRoute', 'grpcRoutes'], ['TLSRoute', 'tlsRoutes'], ['TCPRoute', 'tcpRoutes'], ['UDPRoute', 'udpRoutes']
]

/**
 * The routes of every kind. What comes in a list does not say its kind
 */
const routesIn = (data: ClusterData, namespace: string): KubeObject[] => ROUTES.flatMap(([kind, list]): KubeObject[] => within(data[list], namespace).map((route: KubeObject): KubeObject => ({...route, kind: kind})))

/**
 * The pods that belong to no workload that is listed here: made by hand, or by an operator
 */
function isLoose(pod: KubeObject): boolean {
    const owner: Owner | undefined = workloadOf(pod)
    return !hasEnded(pod) && !(owner && ['Deployment', 'StatefulSet', 'DaemonSet', 'Job'].includes(owner.kind))
}

/**
 * The Services of a namespace, with what stands behind each, by name
 * @param services
 * @param workloads
 * @param pods as far as they are loaded
 * @param loose the views of those that belong to no workload, by name
 */
function backendsOf(
    services: readonly KubeObject[], workloads: readonly JudgedWorkload[], pods: readonly KubeObject[], loose: ReadonlyMap<string, PodView>
): Map<string, Backend> {
    const backends: Map<string, Backend> = new Map()
    //By one of the labels each wants, so that not every Service is compared with every workload
    const wanting: Map<string, Backend[]> = new Map()
    for (const service of services) {
        const backend: Backend = {service: service, workloads: [], loose: false, looseReady: false}
        backends.set(service.metadata.name, backend)
        const [label]: [string, unknown][] = Object.entries(service.spec?.selector ?? {})
        if (!label) continue
        const key: string = label.join('=')
        const known: Backend[] | undefined = wanting.get(key)
        if (known) known.push(backend)
        else wanting.set(key, [backend])
    }
    const matching = (labels: Record<string, string> | undefined): Backend[] => Object.entries(labels ?? {})
        .flatMap((label: [string, string]): Backend[] => wanting.get(label.join('=')) ?? [])
        .filter((backend: Backend): boolean => selects(backend.service, labels))
    const views: Map<string, WorkloadView> = new Map()
    for (const {kind, object, view} of workloads) {
        if (kind === 'Job' || kind === 'CronJob') continue
        views.set(`${kind}/${view.name}`, view)
        for (const backend of matching(object.spec?.template?.metadata?.labels)) backend.workloads.push(view)
    }
    //Pods have labels that are not in the template: the name of each pod of a StatefulSet, or which one leads
    for (const pod of pods) {
        const lone: PodView | undefined = loose.get(pod.metadata.name)
        const owner: Owner | undefined = workloadOf(pod)
        const view: WorkloadView | undefined = views.get(`${owner?.kind}/${owner?.name}`)
        if (!hasEnded(pod) && (lone || view)) for (const backend of matching(pod.metadata.labels)) {
            if (lone) backend.loose = true
            if (lone?.ready) backend.looseReady = true
            if (view && !backend.workloads.includes(view)) backend.workloads.push(view)
        }
    }
    for (const {workloads: some} of backends.values()) some.sort((a: WorkloadView, b: WorkloadView): number => byName(a.name, b.name))
    return backends
}

/**
 * Judge everything in a namespace
 * @param namespace
 * @param certain whether its pods are loaded
 * @param common
 */
function find(namespace: string, workloads: readonly Workload[], certain: boolean, {data, around, belongs}: Common): Found {
    const judged: JudgedWorkload[] = workloads.map(({kind, object}: Workload): JudgedWorkload => judgeWorkload(kind, object, belongs, certain, around))
    const pods: KubeObject[] = certain ? within(data.pods, namespace) : []
    const alone: KubeObject[] = pods.filter(isLoose)
    const instances: JudgedInstance[] = instancesOf(alone, within(data.owners, namespace), around)
    const loose: Map<string, PodView> = new Map(instances.flatMap(({view}: JudgedInstance): PodView[] => view.pods).map((pod: PodView): [string, PodView] => [pod.name, pod]))

    const services: KubeObject[] = within(data.services, namespace)
    const backends: Map<string, Backend> | undefined = data.services && backendsOf(services, judged, pods, loose)
    const balancers: Map<string, Judgement> = new Map()
    const suspects: Suspect[] = []
    for (const [name, backend] of backends ?? []) {
        const balancer: Judgement | undefined = judgeBalancer(backend.service, data.daemonSets ?? [], around.lost.size + around.joining.size)
        if (balancer) balancers.set(name, balancer)
        const behind: Judgement = judgeBackend(backend, certain)
        //One that an operator has made is its matter: the Service for the replicas of a database has nobody while there are none
        const nobody: boolean = behind.reason?.code === 'serviceMatchesNothing' && !controllerOf(backend.service)
        for (const judgement of [balancer, nobody ? behind : undefined]) {
            if (judgement) suspects.push({kind: 'Service', namespace: namespace, name: name, judgement: judgement, detail: judgement.reason?.code})
        }
        for (const view of backend.workloads) view.service = true
    }
    const entries: JudgedEntry[] = entriesOf({ingresses: within(data.ingresses, namespace), routes: routesIn(data, namespace), gateways: data.gateways, gatewayClasses: data.gatewayClasses}, backends, balancers, certain, data.classes, data.redirectors)
    for (const {view} of entries) for (const workload of backends?.get(view.service)?.workloads ?? []) workload.entry = true

    const names: Set<string> = new Set(loose.keys())
    const users: ClaimUser[] = judged.map(({kind, object, view}: JudgedWorkload): ClaimUser => ({kind: kind, object: object, wanted: view.wanted > 0}))
    const claims: Found['claims'] = within(data.claims, namespace).map((claim: KubeObject): Found['claims'][number] => {
        const use: ClaimUse = claimUseOf(claim, users, certain ? pods : undefined, names)
        const name: string = claim.metadata.name
        return {
            view: claimView(claim, use, around),
            suspect: {
                kind: 'PersistentVolumeClaim', namespace: namespace, name: name, judgement: judgeClaim(claim, use, around),
                users: judged.filter(({kind, object}: JudgedWorkload): boolean => usesClaim(name, kind, object))
            }
        }
    }).sort((a: Found['claims'][number], b: Found['claims'][number]): number => byName(a.view.name, b.view.name))
    return {workloads: judged, instances: instances, entries: entries, claims: claims, services: suspects, certain: certain}
}

/**
 * What needs a person in some namespaces
 */
function attentionIn(found: readonly [string, Found][], common: Common, wholeCluster: boolean): Attention[] {
    return attentionOf({
        workloads: found.flatMap(([, {workloads}]: [string, Found]): JudgedWorkload[] => workloads),
        instances: found.flatMap(([, {instances}]: [string, Found]): JudgedInstance[] => instances),
        nodes: common.nodes,
        claims: found.flatMap(([, {claims}]: [string, Found]): Suspect[] => claims.map(({suspect}: { suspect: Suspect }): Suspect => suspect)),
        others: found.flatMap(([namespace, {services, entries}]: [string, Found]): Suspect[] => [...brokenEntries(namespace, entries), ...services]),
        certain: found.every(([, {certain, workloads}]: [string, Found]): boolean => certain || !workloads.length)
    }, common.around, wholeCluster)
}

/**
 * The workloads, by namespace. A namespace without any is there when it is known
 */
function byNamespace(data: ClusterData): Map<string, Workload[]> {
    const namespaces: Map<string, Workload[]> = new Map()
    for (const {metadata} of data.namespaces ?? []) namespaces.set(metadata.name, [])
    for (const workload of workloadsIn(data)) {
        const name: string = workload.object.metadata.namespace ?? ''
        const known: Workload[] | undefined = namespaces.get(name)
        if (known) known.push(workload)
        else namespaces.set(name, [workload])
    }
    return namespaces
}

/**
 * The CPU and memory the pods of a namespace use, and what its quotas allow. Nothing without a sample: no sample is not
 * the same as no usage
 */
function usageOf(data: ClusterData, namespace: string): Usage | undefined {
    const samples: KubeObject[] = within(data.podMetrics, namespace)
    if (!samples.length) return undefined
    const usage: Usage = {cpu: 0, memory: 0}
    //In billionths, which are whole numbers: the sum of fractions depends on their order
    for (const sample of samples) for (const {usage: used} of sample.containers ?? []) {
        usage.cpu += Math.round((quantityOf(used?.cpu) ?? 0) * 1e9)
        usage.memory += quantityOf(used?.memory) ?? 0
    }
    usage.cpu /= 1e9
    const limitOf = (...resources: string[]): number | undefined => {
        //Several quotas may limit the same, then the lowest counts. A limit on limits says more about usage than one on requests
        for (const resource of resources) {
            const limits: (number | undefined)[] = within(data.quotas, namespace)
                .map(({spec, status}: KubeObject): number | undefined => quantityOf((status?.hard ?? spec?.hard)?.[resource]))
            const lowest: number = Math.min(...limits.map((limit: number | undefined): number => limit ?? Infinity))
            if (lowest < Infinity) return lowest
        }
        return undefined
    }
    const cpu: number | undefined = limitOf('limits.cpu', 'requests.cpu', 'cpu')
    const memory: number | undefined = limitOf('limits.memory', 'requests.memory', 'memory')
    if (cpu !== undefined) usage.cpuLimit = cpu
    if (memory !== undefined) usage.memoryLimit = memory
    return usage
}

function missingOf(data: ClusterData, lists: readonly (keyof ClusterData)[]): (keyof ClusterData)[] {
    return lists.filter((list: keyof ClusterData): boolean => data[list] === undefined)
}

/**
 * The page of a namespace, from the objects of Kubernetes. Its pods, Services and so on may be missing: it then says less,
 * and nothing that they would take back. The objects are not changed
 * @param data
 * @param namespace
 * @param options
 */
export function namespaceOverview(data: ClusterData, namespace: string, options: OverviewOptions): NamespaceOverview {
    const common: Common = commonOf(data, options.now)
    const namespaces: Map<string, Workload[]> = byNamespace(data)
    const found: Found = find(namespace, namespaces.get(namespace) ?? [], data.pods !== undefined, common)
    const layout: Layout = layoutOf(data.layouts, namespace)
    const views: WorkloadView[] = found.workloads.map(({view}: JudgedWorkload): WorkloadView => view)
    const instances: InstanceView[] = found.instances.map(({view}: JudgedInstance): InstanceView => view)
    const attention: Attention[] = attentionIn([[namespace, found]], common, false)
    const told: Set<string> = new Set(attention.map(({id}: Attention): string => id))
    const loaded: Set<string | undefined> = new Set((data.pods ?? []).map((pod: KubeObject): string | undefined => pod.metadata.namespace))
    const elsewhere: string[] = []
    for (const [name, workloads] of namespaces) {
        if (name === namespace) continue
        const rows: Attention[] = attentionIn([[name, find(name, workloads, loaded.has(name), common)]], common, false)
        //A lost node that is told here already does not make every namespace a place to look at
        if (rows.some(({id}: Attention): boolean => !told.has(id))) elsewhere.push(name)
    }
    //The layers say what an application looks like: the other ways to group are for who asks for them
    const grouping: Grouping = options.grouping ?? 'layer'
    const overview: NamespaceOverview = {
        namespace: namespace,
        total: views.length + instances.length,
        counts: countMarks([...views, ...instances]),
        attention: attention,
        grouping: grouping,
        groups: groupsOf(views, grouping, layout.layers, instances),
        layout: layout,
        entries: found.entries.map(({view}: JudgedEntry): NamespaceOverview['entries'][number] => view),
        warnings: warningViews(within(data.warnings, namespace), workloadFinder(data, namespace)),
        claims: found.claims.map(({view}: { view: ClaimView }): ClaimView => view),
        elsewhere: elsewhere.sort(byName)
    }
    const usage: Usage | undefined = usageOf(data, namespace)
    const missing: (keyof ClusterData)[] = missingOf(data, [...CLUSTER_LISTS, ...NAMESPACE_LISTS])
    if (usage) overview.usage = usage
    if (instances.length) overview.instances = instances
    if (missing.length) overview.missing = missing
    return overview
}

/**
 * Find out to which workload something belongs that only its name is known of, as in an event
 */
function workloadFinder(data: ClusterData, namespace: string): (kind: string, name: string) => Owner | undefined {
    const pods: Map<string, Owner | undefined> = new Map()
    const runs: Map<string, Owner | undefined> = new Map()
    for (const pod of within(data.pods, namespace)) pods.set(pod.metadata.name, workloadOf(pod))
    for (const job of within(data.jobs, namespace)) runs.set(job.metadata.name, controllerOf(job))
    const deployments: Set<string> = new Set(within(data.deployments, namespace).map(({metadata}: KubeObject): string => metadata.name))
    const find = (kind: string, name: string): Owner | undefined => {
        if (kind === 'Pod') {
            const owner: Owner | undefined = pods.get(name)
            return owner && (find(owner.kind, owner.name) ?? owner)
        }
        const maker: Owner | undefined = kind === 'Job' ? runs.get(name) : undefined
        if (maker?.kind === 'CronJob') return {kind: maker.kind, name: maker.name}
        const deployment: string = name.replace(/-[^-]+$/, '')
        return kind === 'ReplicaSet' && deployments.has(deployment) ? {kind: 'Deployment', name: deployment} : undefined
    }
    return find
}

/**
 * The page of all namespaces
 * @param data the pods of a namespace count when there is one of it at all
 * @param options
 */
export function clusterOverview(data: ClusterData, options: ClusterOptions): ClusterOverview {
    const common: Common = commonOf(data, options.now)
    const loaded: Set<string | undefined> = new Set((data.pods ?? []).map((pod: KubeObject): string | undefined => pod.metadata.namespace))
    const found: [string, Found][] = [...byNamespace(data)]
        .map(([name, workloads]: [string, Workload[]]): [string, Found] => [name, find(name, workloads, loaded.has(name), common)])
    const namespaces: NamespaceSummary[] = found.map(([name, {workloads, instances}]: [string, Found]): NamespaceSummary => {
        const views: WorkloadView[] = workloads.map(({view}: JudgedWorkload): WorkloadView => view)
        const all: Running[] = [...views, ...instances.map(({view}: JudgedInstance): InstanceView => view)]
        const counts: Record<Mark, number> = countMarks(all)
        const summary: NamespaceSummary = {
            name: name,
            system: isSystem(name),
            total: views.length,
            counts: counts,
            mark: worstOf(counts),
            needy: all.filter(({mark}: Running): boolean => isNeedy(mark)).length
        }
        const usage: Usage | undefined = usageOf(data, name)
        const changed: string | undefined = views.map(({changedAt}: WorkloadView): string | undefined => changedAt).reduce(later, undefined)
        if (data.pods && (!options.podsOf || options.podsOf.has(name))) summary.instances = instances.length
        if (usage) summary.usage = usage
        if (changed) summary.changedAt = changed
        return summary
    })
    const all: Running[] = found.flatMap(([, {workloads, instances}]: [string, Found]): (JudgedWorkload | JudgedInstance)[] => [...workloads, ...instances])
        .map(({view}: JudgedWorkload | JudgedInstance): Running => view)
    const overview: ClusterOverview = {
        total: all.length,
        counts: countMarks(all),
        attention: attentionIn(found, common, true),
        namespaces: namespaces.sort((a: NamespaceSummary, b: NamespaceSummary): number => Number(a.system) - Number(b.system) || byName(a.name, b.name))
    }
    const missing: (keyof ClusterData)[] = missingOf(data, CLUSTER_LISTS)
    if (missing.length) overview.missing = missing
    return overview
}
