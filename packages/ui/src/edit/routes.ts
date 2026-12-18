import {ROUTE_KINDS, type KubeObject, type RouteKind} from 'shared/health'
import {same} from '../change/patch.ts'
import {having} from './container.ts'
import {bare, HOST, isPort, NAME, newKey, numeric, setAt, text, type Problem} from './objects.ts'

/*
 * Routes as the forms have them, of every kind. As with Ingresses, a draft is a view of what was read: what the form does not know, such as
 * filters or a match by a header, stays where it is
 */

export interface RawMatch {
    path?: { type?: string, value?: string }
    headers?: object[]
    queryParams?: object[]
    /**
     * Of an HTTPRoute GET and so on, of a GRPCRoute the call
     */
    method?: string | { type?: string, service?: string, method?: string }
}

export interface RawBackend {
    group?: string
    kind?: string
    name: string
    namespace?: string
    port?: number
    weight?: number
    filters?: object[]
}

interface RawRule {
    matches?: RawMatch[]
    backendRefs?: RawBackend[]
    filters?: object[]
}

interface RawParent {
    group?: string
    kind?: string
    name: string
    namespace?: string
    sectionName?: string
    port?: number
}

/**
 * A call of gRPC: both empty for every one
 */
export interface Call {
    service: string
    method: string
}

export interface MatchEntry {
    path: string
    type: string
    /**
     * Of a GRPCRoute, in place of the path
     */
    call?: Call
    origin?: RawMatch
}

export interface BackendEntry {
    service: string
    port: string
    /**
     * How much of the requests it gets, compared with the others. Empty: as much as any
     */
    weight: string
    origin?: RawBackend
}

export interface RouteRuleEntry {
    matches: MatchEntry[]
    backends: BackendEntry[]
    origin?: RawRule
}

export interface RouteEntry {
    key: string
    kind: RouteKind
    name: string
    /**
     * <namespace>/<name>
     */
    gateway: string
    /**
     * The listener of the Gateway, for routes that have nothing else to be told apart by
     */
    listener: string
    /**
     * Several with a comma between them
     */
    hosts: string
    rules: RouteRuleEntry[]
    /**
     * Whether requests over HTTP are sent on to HTTPS. undefined: as it is, or as is usual for a new one
     */
    redirect?: boolean
    origin?: KubeObject
    /**
     * The route that does that, beside this one
     */
    partner?: KubeObject
}

export const PATH_TYPES: readonly string[] = ['PathPrefix', 'Exact', 'RegularExpression']

export const CALL_TYPES: readonly string[] = ['Exact', 'RegularExpression']

/**
 * Whether a route looks into the requests. The others only pass on what comes in
 */
export const hasMatches = (kind: RouteKind): boolean => kind === 'HTTPRoute' || kind === 'GRPCRoute'

/**
 * Whether it has hosts. A TLS route needs them
 */
export const hasHosts = (kind: RouteKind): boolean => kind !== 'TCPRoute' && kind !== 'UDPRoute'

export const isRouteKind = (kind: string | undefined): kind is RouteKind => (ROUTE_KINDS as readonly (string | undefined)[]).includes(kind)

function matchDraft(kind: RouteKind, origin: RawMatch): MatchEntry {
    if (kind === 'HTTPRoute') return {path: origin.path?.value ?? '/', type: origin.path?.type ?? 'PathPrefix', origin}
    const {type = 'Exact', service = '', method = ''} = (origin.method ?? {}) as Exclude<RawMatch['method'], string | undefined>
    return {path: '', type, call: {service, method}, origin}
}

const anyMatch = (kind: RouteKind): MatchEntry => kind === 'HTTPRoute' ? {path: '/', type: 'PathPrefix'} : {path: '', type: 'Exact', call: {service: '', method: ''}}

const backendDraft = (origin: RawBackend): BackendEntry => ({service: origin.name, port: text(origin.port), weight: origin.weight === undefined || origin.weight === 1 ? '' : text(origin.weight), origin})

//A rule without a match is for everything
const ruleDraft = (kind: RouteKind, origin: RawRule): RouteRuleEntry => ({matches: !hasMatches(kind) ? [] : origin.matches?.length ? origin.matches.map((match: RawMatch) => matchDraft(kind, match)) : [anyMatch(kind)], backends: (origin.backendRefs ?? []).map(backendDraft), origin})

export const hostsOf = (hosts: string): string[] => hosts.split(/[\s,，]+/).map((host: string) => host.trim().toLowerCase()).filter(Boolean)

/**
 * A route may also be for a Service, in a mesh, or for a set of listeners
 */
const isGateway = ({kind = 'Gateway'}: RawParent): boolean => kind === 'Gateway'

export const idOfGateway = ({metadata}: Pick<KubeObject, 'metadata'>): string => `${metadata.namespace}/${metadata.name}`

export function routeDraft(origin: KubeObject, kind: RouteKind = 'HTTPRoute', partner?: KubeObject): RouteEntry {
    const {parentRefs = [], hostnames = [], rules = []} = (origin.spec ?? {}) as { parentRefs?: RawParent[], hostnames?: string[], rules?: RawRule[] }
    const mine: RawParent | undefined = parentRefs.find(isGateway)
    return {
        key: origin.metadata.name, kind, name: origin.metadata.name, listener: mine?.sectionName ?? '', gateway: mine ? `${mine.namespace ?? origin.metadata.namespace}/${mine.name}` : '',
        hosts: hostnames.join(', '), rules: rules.map((rule: RawRule) => ruleDraft(kind, rule)), origin, ...partner ? {partner} : {}
    }
}

/**
 * Whether a backend is one the form can change: a Service of the same namespace
 */
export const isNear = (origin: RawBackend | undefined, namespace: string): boolean => !origin || (origin.kind ?? 'Service') === 'Service' && !origin.group && (!origin.namespace || origin.namespace === namespace)

const isBlank = ({service, method}: Call): boolean => !service.trim() && !method.trim()

/**
 * Whether a match is for every call: not one that asks for a header, which the form does not show
 */
const isForAll = ({call, origin}: MatchEntry): boolean => !!call && isBlank(call) && !origin?.headers?.length

function matchOf(kind: RouteKind, entry: MatchEntry): RawMatch {
    const {path, type, call, origin} = entry
    if (origin && same(bare([matchDraft(kind, origin)]), bare([entry]))) return origin
    if (!call) return {...origin, path: {...origin?.path, type, value: path.trim() || '/'}}
    const [service, method]: string[] = [call.service.trim(), call.method.trim()]
    //Kubernetes refuses a call without both of them
    return having(origin, {method: isBlank(call) ? undefined : {type, ...service ? {service} : {}, ...method ? {method} : {}}}) as RawMatch | undefined ?? {}
}

function backendOf(entry: BackendEntry): RawBackend {
    const {service, port, weight, origin} = entry
    if (origin && same(bare([backendDraft(origin)]), bare([entry]))) return origin
    return having(origin, {name: service.trim(), port: numeric(port), weight: weight.trim() ? numeric(weight) : origin?.weight === 1 ? 1 : undefined}) as unknown as RawBackend
}

function ruleOf(kind: RouteKind, entry: RouteRuleEntry): RawRule {
    const {matches, backends, origin} = entry
    const before: RouteRuleEntry | undefined = origin && ruleDraft(kind, origin)
    //With what the form does not show: two may differ only by a method or a header
    const kept: boolean = !!before && same(before.matches, matches)
    const built: RawBackend[] = backends.map(backendOf)
    if (origin && kept && same(built, origin.backendRefs ?? [])) return origin
    const next: RawMatch[] = matches.map((match: MatchEntry) => matchOf(kind, match))
    //An empty one says nothing: it is for everything, as no match at all is
    const all: boolean = !next.length || next.length === 1 && !Object.keys(next[0]).length
    return having(origin, {matches: kept ? origin!.matches : all ? undefined : next, backendRefs: built.length ? built : undefined}) as RawRule
}

/**
 * The Gateway is the first one the route names. Where that is another one now, the listener it was bound to has no meaning any more
 * @param listener the one that was chosen, for the kinds that have nothing else
 * @param port the one of the Gateway that a route with hosts is for. undefined: as it is; null: none, so that it is for all that fit
 */
function parentsOf({gateway, kind, listener}: Pick<RouteEntry, 'gateway' | 'kind' | 'listener'>, before: RawParent[], namespace: string, port?: number | null): RawParent[] {
    const [space, name]: string[] = gateway.split('/')
    const at: number = before.findIndex(isGateway)
    const first: RawParent | undefined = before[at]
    const here: boolean = !!first && first.name === name && (first.namespace ?? namespace) === space
    const bound: string | undefined = hasHosts(kind) ? undefined : listener || undefined
    if (here && port === undefined && (hasHosts(kind) || first!.sectionName === bound)) return before
    if (here && port !== undefined && !first!.sectionName && first!.port === (port ?? undefined)) return before
    const next: RawParent = having(first, {name, namespace: space === namespace ? undefined : space, sectionName: bound, port: port ?? undefined}) as RawParent
    //Bound to one port, it shall not be for the others by another name of the same Gateway
    const others: RawParent[] = typeof port === 'number' ? before.filter((one: RawParent, i: number) => i === at || !isGateway(one) || one.name !== name || (one.namespace ?? namespace) !== space) : before
    const now: number = others.indexOf(first!)
    return first ? others.with(now, next) : [next, ...others]
}

/**
 * @param port the port of the Gateway a route with hosts is for: see parentsOf()
 */
export function routeOf(entry: RouteEntry, namespace: string, port?: number | null): KubeObject {
    const {kind, name, gateway, hosts, rules, origin} = entry
    const hostnames: string[] = hasHosts(kind) ? hostsOf(hosts) : []
    const all: RawRule[] = rules.map((rule: RouteRuleEntry) => ruleOf(kind, rule))
    if (!origin) {
        return {
            apiVersion: 'gateway.networking.k8s.io/v1', kind, metadata: {name: name.trim(), namespace},
            spec: {parentRefs: parentsOf(entry, [], namespace, port), ...hostnames.length ? {hostnames} : {}, rules: all}
        } as unknown as KubeObject
    }
    const spec = origin.spec as { parentRefs?: RawParent[], hostnames?: string[], rules?: RawRule[] }
    const parents: RawParent[] = gateway ? parentsOf(entry, spec.parentRefs ?? [], namespace, port) : spec.parentRefs ?? []
    let next: KubeObject = origin
    if (!same(parents, spec.parentRefs ?? [])) next = setAt(next, ['spec', 'parentRefs'], parents)
    if (!same(hostnames, spec.hostnames ?? [])) next = setAt(next, ['spec', 'hostnames'], hostnames.length ? hostnames : undefined)
    if (!same(all, spec.rules ?? [])) next = setAt(next, ['spec', 'rules'], all)
    return next
}

/**
 * As the API wants them
 */
const CALL: Readonly<Record<keyof Call, RegExp>> = {service: /^\.?[a-z_][a-z_0-9]*(\.[a-z_][a-z_0-9]*)*$/i, method: /^[a-z_][a-z_0-9]*$/i}

const isCall = ({service, method}: Call): boolean => (!service.trim() || CALL.service.test(service.trim())) && (!method.trim() || CALL.method.test(method.trim()))

/**
 * What is wrong with a route
 * @param services the names it can lead to
 */
export function judgeRoute(entry: RouteEntry, taken: readonly string[], services: ReadonlySet<string>, say: (field: string, problem: Problem) => void): void {
    const {kind, name, origin, gateway, listener, hosts, rules} = entry
    if (!origin && !NAME.test(name.trim())) say('name', name.trim() ? 'name' : 'required')
    else if (!origin && taken.includes(name.trim())) say('name', 'twice')
    if (!gateway) say('gateway', 'required')
    //One that names its port only, or none, stays as it is for as long as its Gateway does
    if (gateway && !hasHosts(kind) && !listener && (!origin || routeDraft(origin, kind).gateway !== gateway)) say('listener', 'required')
    if (hasHosts(kind) && hostsOf(hosts).some((host: string) => !HOST.test(host))) say('hosts', 'host')
    if (kind === 'TLSRoute' && !hostsOf(hosts).length) say('hosts', 'required')
    if (!rules.length) say('rules', 'required')
    rules.forEach(({matches, backends, origin: rule}: RouteRuleEntry, r: number) => {
        matches.forEach((match: MatchEntry, m: number) => {
            const {path, type, call} = match
            //Beside another one it would make that one needless
            if (call && matches.length > 1 && isForAll(match)) say(`match.${r}.${m}`, 'either')
            else if (type !== 'RegularExpression' && (call ? !isCall(call) : !path.trim().startsWith('/'))) say(`match.${r}.${m}`, call ? 'call' : 'path')
        })
        //A rule that redirects needs none
        if (!backends.length && !rule?.filters?.length) say(`rule.${r}`, 'required')
        backends.forEach(({service, port, weight, origin: was}: BackendEntry, b: number) => {
            if (was && same(bare([backendDraft(was)]), bare([{service, port, weight, origin: was}]))) return
            if (!services.has(service.trim())) say(`back.${r}.${b}`, service.trim() ? 'unknownService' : 'required')
            else if (!isPort(port)) say(`port.${r}.${b}`, port.trim() ? 'port' : 'required')
            else if (weight.trim() && !/^\d{1,6}$/.test(weight.trim())) say(`weight.${r}.${b}`, 'number')
        })
    })
}

export const newMatch = anyMatch

export const newRouteRule = (service: string = '', port: string = '', kind: RouteKind = 'HTTPRoute'): RouteRuleEntry => ({matches: hasMatches(kind) ? [anyMatch(kind)] : [], backends: [{service, port, weight: ''}]})

export const emptyRoute = (kind: RouteKind = 'HTTPRoute', gateway: string = '', listener: string = ''): RouteEntry => ({key: newKey(), kind, name: '', gateway, listener, hosts: '', rules: [newRouteRule('', '', kind)]})

const SHOWN: ReadonlySet<string> = new Set(['parentRefs', 'hostnames', 'rules'])

/**
 * What a route has that the form does not show. The port of one that is sent on to HTTPS is its matter
 */
export function hiddenInRoute({spec = {}}: KubeObject, kind: RouteKind = 'HTTPRoute', partner?: KubeObject): string[] {
    const shown: string = kind === 'HTTPRoute' ? 'path' : 'method'
    const {parentRefs = [], rules = []} = spec as { parentRefs?: RawParent[], rules?: RawRule[] }
    const found: string[] = Object.keys(spec as object).filter((name: string) => !SHOWN.has(name))
    if (parentRefs.length > 1) found.push('parentRefs')
    if (hasHosts(kind) && parentRefs.some(({sectionName}: RawParent) => sectionName)) found.push('parentRefs.sectionName')
    if (!partner && parentRefs.some(({port}: RawParent) => port !== undefined)) found.push('parentRefs.port')
    for (const rule of rules) {
        found.push(...Object.keys(rule).filter((name: string) => name !== 'matches' && name !== 'backendRefs').map((name: string) => `rules.${name}`))
        found.push(...(rule.matches ?? []).flatMap((match: RawMatch) => Object.keys(match).filter((name: string) => name !== shown)).map((name: string) => `rules.matches.${name}`))
        if (rule.backendRefs?.some(({filters}: RawBackend) => filters?.length)) found.push('rules.backendRefs.filters')
    }
    return [...new Set(found)]
}

/**
 * Whether a route leads to one of some Services
 */
export const routesTo = ({metadata, spec}: KubeObject, names: ReadonlySet<string>): boolean => ((spec?.rules ?? []) as RawRule[]).some(({backendRefs}: RawRule) => backendRefs?.some((one: RawBackend) => isNear(one, metadata.namespace ?? '') && names.has(one.name)))
