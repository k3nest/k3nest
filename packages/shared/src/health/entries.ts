import {isDefaultIngressClass} from './classes.js'
import {allowsFrom, isThere, takesHost, takesKind, takesSecurely} from './gateways.js'
import {byName} from './kube.js'
import {because, type Judgement} from './reasons.js'
import {isCutOff, REDIRECTOR, redirectorOf} from './redirects.js'
import type {EntryView, KubeObject, Mark, RouteKind, WorkloadView} from './types.js'
import {balancedServiceOf, replicasOf, type Replicas} from './workloads.js'

/**
 * Whether a Service selects pods with these labels
 * @param service
 * @param labels
 */
export function selects(service: KubeObject, labels: Record<string, string> | undefined): boolean {
    const wanted: [string, string][] = Object.entries(service.spec?.selector ?? {})
    return wanted.length > 0 && wanted.every(([name, value]: [string, string]): boolean => labels?.[name] === value)
}

/**
 * What stands behind a Service
 */
export interface Backend {
    service: KubeObject
    /**
     * The workloads whose pods it selects, by name
     */
    workloads: WorkloadView[]
    /**
     * Whether it selects a pod that belongs to no workload, and whether one of them is ready
     */
    loose: boolean
    looseReady: boolean
}

/**
 * Judge what stands behind a Service. Something that serves is all right here, also when not all of it does: that is told
 * of the workload
 * @param backend
 * @param certain whether all that a Service could select is loaded
 */
export function judgeBackend({service, workloads, loose, looseReady}: Backend, certain: boolean): Judgement {
    const name: string = service.metadata.name
    if (looseReady || workloads.some((workload: WorkloadView): boolean => workload.ready > 0)) return {mark: 'ok'}
    if (workloads.length) {
        //The one that could serve soonest: as bad as the least bad one
        const order: Mark[] = ['progress', 'ok', 'warning', 'unknown', 'failed', 'idle']
        const [first]: WorkloadView[] = [...workloads].sort((a: WorkloadView, b: WorkloadView): number => order.indexOf(a.mark) - order.indexOf(b.mark))
        return {mark: first.mark, reason: first.reason, since: first.since}
    }
    if (loose) return {mark: 'warning', reason: because('probeFailing')}
    if (service.spec?.type === 'ExternalName') return {mark: 'ok'}
    if (!Object.keys(service.spec?.selector ?? {}).length || !certain) return {mark: 'unknown', reason: because('backendsUnknown', {service: name})}
    return {mark: 'warning', reason: because('serviceMatchesNothing', {service: name})}
}

/**
 * Whether k3s has opened the ports of a LoadBalancer Service on the nodes. Nothing when it has, or when something else than
 * k3s does that
 * @param service
 * @param balancers the DaemonSets of the whole cluster
 * @param lost how many nodes are gone or not there yet
 */
export function judgeBalancer(service: KubeObject, balancers: readonly KubeObject[], lost: number): Judgement | undefined {
    if (service.spec?.type !== 'LoadBalancer') return undefined
    const balancer: KubeObject | undefined = balancers.find((some: KubeObject): boolean => {
        const balanced: { namespace: string, name: string } | undefined = balancedServiceOf(some)
        return balanced?.name === service.metadata.name && balanced.namespace === service.metadata.namespace
    })
    if (!balancer) return undefined
    const {wanted, ready}: Replicas = replicasOf('DaemonSet', balancer)
    if (wanted - ready <= (ready > 0 ? lost : 0)) return undefined
    return {mark: ready > 0 ? 'warning' : 'failed', reason: because('balancerDown', {service: service.metadata.name, ready: ready, wanted: wanted})}
}

interface IngressBackend {
    service?: { name: string, port?: { number?: number, name?: string } }
}

/**
 * Judge where a path of an Ingress leads
 */
function judgeRoute(target: IngressBackend | undefined, backends: ReadonlyMap<string, Backend> | undefined, certain: boolean): Judgement {
    const name: string | undefined = target?.service?.name
    //Something else than a Service, or the Services are not loaded
    if (!name || !backends) return {mark: 'unknown', reason: because('backendsUnknown', {service: name})}
    const backend: Backend | undefined = backends.get(name)
    if (!backend) return {mark: 'failed', reason: because('serviceMissing', {service: name})}
    const {number, name: portName} = target?.service?.port ?? {}
    const ports: { port: number, name?: string }[] = backend.service.spec?.ports ?? []
    const fits: boolean = ports.some((port: { port: number, name?: string }): boolean => portName ? port.name === portName : port.port === number)
    if (!fits && (number || portName) && backend.service.spec?.type !== 'ExternalName') {
        return {mark: 'failed', reason: because('portMissing', {service: name, port: portName ?? number})}
    }
    return judgeBackend(backend, certain)
}

/**
 * Find out whether somebody takes an Ingress. The annotation from before there were classes needs no object of that name
 * @param ingress
 * @param classes undefined when they are not loaded
 */
export function judgeClass({metadata, spec}: KubeObject, classes: readonly KubeObject[] | undefined): Judgement | undefined {
    if (!classes || metadata.annotations?.['kubernetes.io/ingress.class']) return undefined
    const wanted: string | undefined = spec?.ingressClassName
    if (classes.some((one: KubeObject): boolean => wanted ? one.metadata.name === wanted : isDefaultIngressClass(one))) return undefined
    return {mark: 'warning', reason: because('noIngressClass', {class: wanted})}
}

/**
 * An entry, and the object to blame when it does not work
 */
export interface JudgedEntry {
    view: EntryView
    judgement: Judgement
}

interface Condition {
    type: string
    status: string
    reason?: string
    message?: string
}

interface Parent {
    group?: string
    kind?: string
    name: string
    namespace?: string
    sectionName?: string
    port?: number
}

const isGateway = ({kind = 'Gateway'}: Parent): boolean => kind === 'Gateway'

/**
 * Whether a route is only for what calls a Service from within, as in a service mesh: nobody outside gets in by it
 */
const isOfMesh = ({spec}: KubeObject): boolean => !!spec?.parentRefs?.length && (spec.parentRefs as Parent[]).every(({kind}: Parent): boolean => kind === 'Service')

const CAUSES: Readonly<Record<string, string>> = {NotAllowedByListeners: 'notAllowed', NoMatchingListenerHostname: 'host', NoMatchingParent: 'listener'}

const kindOf = ({kind}: KubeObject): RouteKind => (kind ?? 'HTTPRoute') as RouteKind

/**
 * Traefik says of a TLSRoute whose host no listener has that it is not allowed, as of a namespace that may not
 */
function causeOf({reason = ''}: Condition, route: KubeObject, gateways: readonly KubeObject[]): string {
    const cause: string = CAUSES[reason] ?? 'other'
    const kind: RouteKind = kindOf(route)
    if (cause !== 'notAllowed' || kind !== 'TLSRoute' || !gateways.some((one: KubeObject): boolean => allowsFrom(one, route.metadata.namespace ?? '', kind) === true)) return cause
    const hosts: string[] = route.spec?.hostnames ?? []
    return hosts.length && !gateways.some((one: KubeObject): boolean => hosts.some((host: string): boolean => takesHost(one, host, kind))) ? 'host' : 'other'
}

/**
 * Find out whether a Gateway takes a route. Its controller writes into the route what it thinks of it, for each Gateway the route
 * names; where nothing is written, nobody has looked at it. One that takes it is enough
 * @param route
 * @param gateways undefined when they are not loaded, as the classes
 * @param classes the GatewayClasses
 * @returns nothing when it is taken
 */
export function judgeParents(route: KubeObject, gateways?: readonly KubeObject[], classes?: readonly KubeObject[]): Judgement | undefined {
    const {metadata, spec, status} = route
    const kind: RouteKind = kindOf(route)
    //What is said of a Gateway that is gone counts no more
    const told: Condition[] = ((status?.parents ?? []) as { parentRef?: Parent, conditions?: Condition[] }[])
        .filter(({parentRef}): boolean => !parentRef || !isGateway(parentRef) || isThere({name: parentRef.name, namespace: parentRef.namespace ?? metadata.namespace}, gateways, classes))
        .flatMap(({conditions = []}): Condition[] => conditions.filter(({type}: Condition): boolean => type === 'Accepted'))
    if (told.some((one: Condition): boolean => one.status === 'True')) return undefined
    const named: KubeObject[] = ((spec?.parentRefs ?? []) as Parent[]).filter(isGateway).flatMap(({name, namespace = metadata.namespace}: Parent): KubeObject[] =>
        (gateways ?? []).filter((one: KubeObject): boolean => one.metadata.name === name && one.metadata.namespace === namespace))
    //Before what the controller says: Traefik writes nothing at all into a route of a kind it does not know, and blames the namespace for
    //one it has no listener for (seen, 2026-12-17)
    if (named.length && named.every((one: KubeObject): boolean => takesKind(one, kind, classes) === false)) {
        return {mark: 'warning', reason: because('routeKindUntaken', {kind: kind, gateway: named[0].metadata.name})}
    }
    const refused: Condition | undefined = told.find((one: Condition): boolean => one.status === 'False')
    if (refused) return {mark: 'failed', reason: because('routeRefused', {cause: causeOf(refused, route, named)}, refused.message)}
    return {mark: 'warning', reason: because('routeUntaken', {gateway: (spec?.parentRefs as { name?: string }[] | undefined)?.[0]?.name})}
}

interface RouteBackend {
    group?: string
    kind?: string
    name: string
    namespace?: string
    port?: number
}

interface RouteMatch {
    path?: { value?: string }
    method?: { service?: string, method?: string }
}

interface RouteRule {
    matches?: RouteMatch[]
    backendRefs?: RouteBackend[]
}

/**
 * What of a host a match is for. A gRPC call is a request to /<service>/<method>
 */
function pathsOf(kind: RouteKind, matches: readonly RouteMatch[] | undefined): string[] {
    if (kind !== 'HTTPRoute' && kind !== 'GRPCRoute') return ['']
    if (!matches?.length) return ['/']
    return matches.map(({path, method}: RouteMatch): string => kind === 'HTTPRoute' ? path?.value ?? '/' : `/${[method?.service ?? (method?.method ? '*' : ''), method?.method].filter(Boolean).join('/')}`)
}

/**
 * Whether a Gateway the route names takes its host over HTTPS
 */
function isSecure({metadata, spec}: KubeObject, host: string, gateways: readonly KubeObject[]): boolean {
    return ((spec?.parentRefs ?? []) as Parent[]).filter(isGateway).some(({name, namespace = metadata.namespace, sectionName, port}): boolean => {
        const gateway: KubeObject | undefined = gateways.find((one: KubeObject): boolean => one.metadata.name === name && one.metadata.namespace === namespace)
        return !!gateway && takesSecurely(gateway, host, sectionName, port)
    })
}

/**
 * The ways into a namespace from outside: the paths of the Ingresses and what the routes are for, and the Services that are open by
 * themselves
 * @param leading the Ingresses and the routes of the namespace, each with its kind, and the Gateways of the cluster, as far as they are loaded
 * @param backends the Services of the namespace by name; undefined when they are not loaded
 * @param balancers what judgeBalancer() found, by the name of the Service
 * @param certain whether all that a Service could select is loaded
 * @param classes the IngressClasses; undefined when they are not loaded
 * @param redirectors the Middlewares that send Ingresses on to HTTPS; undefined when they are not loaded
 */
export function entriesOf(
    {ingresses, routes = [], gateways, gatewayClasses}: { ingresses: readonly KubeObject[], routes?: readonly KubeObject[], gateways?: readonly KubeObject[], gatewayClasses?: readonly KubeObject[] },
    backends: ReadonlyMap<string, Backend> | undefined, balancers: ReadonlyMap<string, Judgement>, certain: boolean, classes?: readonly KubeObject[], redirectors?: readonly KubeObject[]
): JudgedEntry[] {
    const entries: JudgedEntry[] = []
    const add = (host: string, path: string, service: string, tls: boolean, judgement: Judgement, more: { port?: number, by?: EntryView['by'] }): void => {
        const view: EntryView = {host: host, path: path, service: service, tls: tls, mark: judgement.mark}
        const workload: string | undefined = backends?.get(service)?.workloads[0]?.name
        if (workload) view.workload = workload
        if (judgement.reason) view.reason = judgement.reason
        if (more.port !== undefined) view.port = more.port
        if (more.by) view.by = more.by
        entries.push({view: view, judgement: judgement})
    }
    for (const ingress of ingresses) {
        const {metadata, spec} = ingress
        //What leads nowhere does so for everybody. Otherwise nothing gets there as long as nobody takes it
        const untaken: Judgement | undefined = isCutOff(ingress, classes, redirectors) ? {mark: 'failed', reason: because('redirectMissing', {name: REDIRECTOR, namespace: redirectorOf(ingress)})} : judgeClass(ingress, classes)
        const judged = (route: Judgement): Judgement => untaken && route.mark !== 'failed' ? untaken : route
        const secured: { hosts?: string[] }[] = spec?.tls ?? []
        const isSecured = (host: string): boolean => secured.some(({hosts}: { hosts?: string[] }): boolean => !hosts?.length
            || hosts.some((some: string): boolean => some === host || (some.startsWith('*.') && host.slice(host.indexOf('.')) === some.slice(1))))
        const route = (host: string, path: string, target: IngressBackend | undefined): void =>
            add(host, path, target?.service?.name ?? '', isSecured(host), judged(judgeRoute(target, backends, certain)), {by: {kind: 'Ingress', name: metadata.name}})
        for (const rule of spec?.rules ?? []) for (const path of rule.http?.paths ?? []) route(rule.host ?? '*', path.path ?? '/', path.backend)
        if (spec?.defaultBackend) route('*', '/', spec.defaultBackend)
    }
    for (const route of routes) {
        if (isOfMesh(route)) continue
        const {metadata, spec} = route
        const kind: RouteKind = kindOf(route)
        const untaken: Judgement | undefined = judgeParents(route, gateways, gatewayClasses)
        const hosts: string[] = spec?.hostnames?.length ? spec.hostnames : ['*']
        //A rule without a backend answers by itself, such as one that only redirects
        for (const {matches, backendRefs = []} of (spec?.rules ?? []) as RouteRule[]) for (const {kind: of = 'Service', group = '', name, namespace, port} of backendRefs) {
            const near: boolean = of === 'Service' && !group && (!namespace || namespace === metadata.namespace)
            const behind: Judgement = near ? judgeRoute({service: {name: name, port: {number: port}}}, backends, certain) : {mark: 'unknown', reason: because('backendsUnknown', {service: name})}
            const judgement: Judgement = untaken && behind.mark !== 'failed' ? untaken : behind
            for (const host of hosts) for (const path of pathsOf(kind, matches)) {
                add(host, path, near ? name : '', kind === 'TLSRoute' || isSecure(route, host, gateways ?? []), judgement, {by: {kind: kind, name: metadata.name}})
            }
        }
    }
    for (const backend of backends?.values() ?? []) {
        const {metadata, spec, status} = backend.service
        if (spec?.type !== 'LoadBalancer' && spec?.type !== 'NodePort') continue
        const address: { ip?: string, hostname?: string } | undefined = status?.loadBalancer?.ingress?.[0]
        const judgement: Judgement = balancers.get(metadata.name) ?? judgeBackend(backend, certain)
        for (const port of spec.ports ?? []) {
            add(address?.hostname ?? address?.ip ?? '*', '', metadata.name, false, judgement, {port: spec.type === 'NodePort' ? port.nodePort : port.port})
        }
    }
    return entries.sort((a: JudgedEntry, b: JudgedEntry): number => byName(a.view.host, b.view.host) || byName(a.view.path, b.view.path)
        || (a.view.port ?? 0) - (b.view.port ?? 0) || byName(a.view.service, b.view.service) || byName(a.view.by?.name ?? '', b.view.by?.name ?? ''))
}
