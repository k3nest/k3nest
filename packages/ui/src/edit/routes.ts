import type {KubeObject} from 'shared/health'
import {same} from '../change/patch.ts'
import {having} from './container.ts'
import {bare, HOST, isPort, NAME, numeric, setAt, text, type Problem} from './objects.ts'

/*
 * HTTPRoutes as the forms have them. As with Ingresses, a draft is a view of what was read: what the form does not know, such as filters
 * or a match by a header, stays where it is
 */

export interface RawMatch {
    path?: { type?: string, value?: string }
    headers?: object[]
    queryParams?: object[]
    method?: string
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

export interface MatchEntry {
    path: string
    type: string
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
    name: string
    /**
     * <namespace>/<name>
     */
    gateway: string
    /**
     * Several with a comma between them
     */
    hosts: string
    rules: RouteRuleEntry[]
    origin?: KubeObject
}

export const PATH_TYPES: readonly string[] = ['PathPrefix', 'Exact', 'RegularExpression']

const matchDraft = (origin: RawMatch): MatchEntry => ({path: origin.path?.value ?? '/', type: origin.path?.type ?? 'PathPrefix', origin})

const backendDraft = (origin: RawBackend): BackendEntry => ({service: origin.name, port: text(origin.port), weight: origin.weight === undefined || origin.weight === 1 ? '' : text(origin.weight), origin})

//A rule without a match is for every path
const ruleDraft = (origin: RawRule): RouteRuleEntry => ({matches: origin.matches?.length ? origin.matches.map(matchDraft) : [{path: '/', type: 'PathPrefix'}], backends: (origin.backendRefs ?? []).map(backendDraft), origin})

export const hostsOf = (hosts: string): string[] => hosts.split(/[\s,，]+/).map((host: string) => host.trim().toLowerCase()).filter(Boolean)

/**
 * A route may also be for a Service, in a mesh, or for a set of listeners
 */
const isGateway = ({kind = 'Gateway'}: RawParent): boolean => kind === 'Gateway'

export const idOfGateway = ({metadata}: Pick<KubeObject, 'metadata'>): string => `${metadata.namespace}/${metadata.name}`

export function routeDraft(origin: KubeObject): RouteEntry {
    const {parentRefs = [], hostnames = [], rules = []} = (origin.spec ?? {}) as { parentRefs?: RawParent[], hostnames?: string[], rules?: RawRule[] }
    const mine: RawParent | undefined = parentRefs.find(isGateway)
    return {
        key: origin.metadata.name, name: origin.metadata.name, gateway: mine ? `${mine.namespace ?? origin.metadata.namespace}/${mine.name}` : '',
        hosts: hostnames.join(', '), rules: rules.map(ruleDraft), origin
    }
}

/**
 * Whether a backend is one the form can change: a Service of the same namespace
 */
export const isNear = (origin: RawBackend | undefined, namespace: string): boolean => !origin || (origin.kind ?? 'Service') === 'Service' && !origin.group && (!origin.namespace || origin.namespace === namespace)

function matchOf(entry: MatchEntry): RawMatch {
    const {path, type, origin} = entry
    if (origin && same(bare([matchDraft(origin)]), bare([entry]))) return origin
    return {...origin, path: {...origin?.path, type, value: path.trim() || '/'}}
}

function backendOf(entry: BackendEntry): RawBackend {
    const {service, port, weight, origin} = entry
    if (origin && same(bare([backendDraft(origin)]), bare([entry]))) return origin
    return having(origin, {name: service.trim(), port: numeric(port), weight: weight.trim() ? numeric(weight) : origin?.weight === 1 ? 1 : undefined}) as unknown as RawBackend
}

function ruleOf(entry: RouteRuleEntry): RawRule {
    const {matches, backends, origin} = entry
    const before: RouteRuleEntry | undefined = origin && ruleDraft(origin)
    //With what the form does not show: two may differ only by a method or a header
    const kept: boolean = !!before && same(before.matches, matches)
    const built: RawBackend[] = backends.map(backendOf)
    if (origin && kept && same(built, origin.backendRefs ?? [])) return origin
    return having(origin, {matches: kept ? origin!.matches : matches.map(matchOf), backendRefs: built.length ? built : undefined}) as RawRule
}

/**
 * The Gateway is the first one the route names. Where that is another one now, the listener it was bound to has no meaning any more
 */
function parentsOf(gateway: string, before: RawParent[], namespace: string): RawParent[] {
    const [space, name]: string[] = gateway.split('/')
    const at: number = before.findIndex(isGateway)
    const first: RawParent | undefined = before[at]
    if (first && first.name === name && (first.namespace ?? namespace) === space) return before
    const next: RawParent = having(first, {name, namespace: space === namespace ? undefined : space, sectionName: undefined, port: undefined}) as RawParent
    return first ? before.with(at, next) : [next, ...before]
}

export function routeOf({name, gateway, hosts, rules, origin}: RouteEntry, namespace: string): KubeObject {
    const hostnames: string[] = hostsOf(hosts)
    const all: RawRule[] = rules.map(ruleOf)
    if (!origin) {
        return {
            apiVersion: 'gateway.networking.k8s.io/v1', kind: 'HTTPRoute', metadata: {name: name.trim(), namespace},
            spec: {parentRefs: parentsOf(gateway, [], namespace), ...hostnames.length ? {hostnames} : {}, rules: all}
        } as unknown as KubeObject
    }
    const spec = origin.spec as { parentRefs?: RawParent[], hostnames?: string[], rules?: RawRule[] }
    const parents: RawParent[] = gateway ? parentsOf(gateway, spec.parentRefs ?? [], namespace) : spec.parentRefs ?? []
    let next: KubeObject = origin
    if (!same(parents, spec.parentRefs ?? [])) next = setAt(next, ['spec', 'parentRefs'], parents)
    if (!same(hostnames, spec.hostnames ?? [])) next = setAt(next, ['spec', 'hostnames'], hostnames.length ? hostnames : undefined)
    if (!same(all, spec.rules ?? [])) next = setAt(next, ['spec', 'rules'], all)
    return next
}

/**
 * What is wrong with a route
 * @param services the names it can lead to
 */
export function judgeRoute({name, origin, gateway, hosts, rules}: RouteEntry, taken: readonly string[], services: ReadonlySet<string>, say: (field: string, problem: Problem) => void): void {
    if (!origin && !NAME.test(name.trim())) say('name', name.trim() ? 'name' : 'required')
    else if (!origin && taken.includes(name.trim())) say('name', 'twice')
    if (!gateway) say('gateway', 'required')
    if (hostsOf(hosts).some((host: string) => !HOST.test(host))) say('hosts', 'host')
    if (!rules.length) say('rules', 'required')
    rules.forEach(({matches, backends, origin: rule}: RouteRuleEntry, r: number) => {
        matches.forEach(({path, type}: MatchEntry, m: number) => {
            if (type !== 'RegularExpression' && !path.trim().startsWith('/')) say(`match.${r}.${m}`, 'path')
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

export const newRouteRule = (service: string = '', port: string = ''): RouteRuleEntry => ({matches: [{path: '/', type: 'PathPrefix'}], backends: [{service, port, weight: ''}]})

const SHOWN: ReadonlySet<string> = new Set(['parentRefs', 'hostnames', 'rules'])

/**
 * What a route has that the form does not show
 */
export function hiddenInRoute({spec = {}}: KubeObject): string[] {
    const {parentRefs = [], rules = []} = spec as { parentRefs?: RawParent[], rules?: RawRule[] }
    const found: string[] = Object.keys(spec as object).filter((name: string) => !SHOWN.has(name))
    if (parentRefs.length > 1) found.push('parentRefs')
    if (parentRefs.some(({sectionName}: RawParent) => sectionName)) found.push('parentRefs.sectionName')
    for (const rule of rules) {
        found.push(...Object.keys(rule).filter((name: string) => name !== 'matches' && name !== 'backendRefs').map((name: string) => `rules.${name}`))
        found.push(...(rule.matches ?? []).flatMap((match: RawMatch) => Object.keys(match).filter((name: string) => name !== 'path')).map((name: string) => `rules.matches.${name}`))
        if (rule.backendRefs?.some(({filters}: RawBackend) => filters?.length)) found.push('rules.backendRefs.filters')
    }
    return [...new Set(found)]
}

/**
 * Whether a route leads to one of some Services
 */
export const routesTo = ({metadata, spec}: KubeObject, names: ReadonlySet<string>): boolean => ((spec?.rules ?? []) as RawRule[]).some(({backendRefs}: RawRule) => backendRefs?.some((one: RawBackend) => isNear(one, metadata.namespace ?? '') && names.has(one.name)))
