import type {KubeObject} from 'shared/health'
import {same} from '../change/patch.ts'
import {having} from './container.ts'
import {hiddenInRoute, judgeRoute, newRouteRule, routeDraft, routeOf, type RouteEntry} from './routes.ts'
import {bare, filled, HOST, isPort, isPortName, judgePairs, mapOf, NAME, newKey, numeric, pairsOf, setAt, text, type Pair, type Problem, type Problems} from './objects.ts'

/*
 * Services, Ingresses and HTTPRoutes as the forms have them: in the editor of a workload, and on a page of their own
 */

export interface ServicePort {
    name: string
    protocol: string
    port: string
    target: string
    nodePort: string
    origin?: object
}

export interface ServiceEntry {
    key: string
    name: string
    type: string
    headless: boolean
    sticky: boolean
    ports: ServicePort[]
    origin?: KubeObject
    /**
     * The one a new Service is made after, with what the form does not know
     */
    like?: KubeObject
    /**
     * Of one that gets its name from the workload: what comes behind that
     */
    tail?: string
}

export interface PathEntry {
    path: string
    type: string
    service: string
    port: string
    origin?: RawPath
}

export interface RawPath {
    path?: string
    pathType?: string
    backend?: { service?: { name?: string, port?: { number?: number, name?: string } }, resource?: object }
}

export interface RuleEntry {
    host: string
    paths: PathEntry[]
    origin?: { host?: string, http?: { paths?: RawPath[] } }
}

export interface IngressEntry {
    key: string
    name: string
    className: string
    rules: RuleEntry[]
    tls: { hosts: string, secret: string, origin?: object }[]
    origin?: KubeObject
}

export const pathDraft = (origin: RawPath): PathEntry => ({path: origin.path ?? '/', type: origin.pathType ?? 'ImplementationSpecific', service: origin.backend?.service?.name ?? '', port: text(origin.backend?.service?.port?.number ?? origin.backend?.service?.port?.name), origin})

export function serviceDraft(origin: KubeObject): ServiceEntry {
    const {type = 'ClusterIP', clusterIP, sessionAffinity, ports = []} = origin.spec ?? {}
    return {
        key: origin.metadata.name, name: origin.metadata.name, type, headless: clusterIP === 'None', sticky: sessionAffinity === 'ClientIP', origin,
        ports: (ports as { name?: string, protocol?: string, port?: number, targetPort?: number | string, nodePort?: number }[]).map((port) => ({name: port.name ?? '', protocol: port.protocol ?? 'TCP', port: text(port.port), target: text(port.targetPort ?? port.port), nodePort: text(port.nodePort), origin: port}))
    }
}

export function ingressDraft(origin: KubeObject): IngressEntry {
    const {ingressClassName, rules = [], tls = []} = origin.spec ?? {}
    return {
        key: origin.metadata.name, name: origin.metadata.name, className: ingressClassName ?? '', origin,
        rules: (rules as NonNullable<RuleEntry['origin']>[]).map((rule) => ({host: rule.host ?? '', paths: (rule.http?.paths ?? []).map(pathDraft), origin: rule})),
        tls: (tls as { hosts?: string[], secretName?: string }[]).map((entry) => ({hosts: (entry.hosts ?? []).join(', '), secret: entry.secretName ?? '', origin: entry}))
    }
}

export function serviceOf(entry: ServiceEntry, namespace: string, selector: Record<string, string>): KubeObject {
    const {name, type, headless, sticky, ports, origin, like} = entry
    if (!origin && like) {
        const {spec, metadata, ...rest} = serviceOf({...entry, origin: like, like: undefined}, namespace, selector)
        const {clusterIP, ...others} = spec ?? {}
        void clusterIP
        return {...rest, metadata: {...metadata, name: name.trim(), namespace}, spec: {...others, selector, ...headless ? {clusterIP: 'None'} : {}}} as KubeObject
    }
    const before: ServiceEntry | undefined = origin && serviceDraft(origin)
    const all = ports.filter(({port}: ServicePort) => port.trim()).map((each: ServicePort) => {
        const was: ServicePort | undefined = before?.ports.find((one: ServicePort) => one.origin === each.origin)
        if (was && same(bare([was]), bare([each])) && (type !== 'ClusterIP' || !each.nodePort)) return each.origin!
        return having(each.origin, {name: each.name.trim(), protocol: each.protocol, port: Number(each.port), targetPort: numeric(each.target) ?? Number(each.port), nodePort: type === 'ClusterIP' ? undefined : numeric(each.nodePort)})!
    })
    if (!origin) {
        return {apiVersion: 'v1', kind: 'Service', metadata: {name: name.trim(), namespace}, spec: {selector, type, ports: all, ...headless ? {clusterIP: 'None'} : {}, ...sticky ? {sessionAffinity: 'ClientIP'} : {}}} as KubeObject
    }
    let next: KubeObject = origin
    if (!same(all, origin.spec?.ports ?? [])) next = setAt(next, ['spec', 'ports'], all)
    if (type !== before!.type) next = setAt(next, ['spec', 'type'], type)
    if (sticky !== before!.sticky) {
        next = setAt(next, ['spec', 'sessionAffinity'], sticky ? 'ClientIP' : 'None')
        if (!sticky) next = setAt(next, ['spec', 'sessionAffinityConfig'], undefined)
    }
    return next
}

function pathOf(entry: PathEntry): RawPath {
    const {path, type, service, port, origin} = entry
    if (origin && (origin.backend?.resource || same(bare([pathDraft(origin)]), bare([entry])))) return origin
    const target: number | string | undefined = numeric(port)
    return {...origin, path: path.trim() || '/', pathType: type, backend: {service: {name: service.trim(), port: typeof target === 'number' ? {number: target} : {name: target}}}}
}

export function ingressOf({name, className, rules, tls, origin}: IngressEntry, namespace: string): KubeObject {
    const before: IngressEntry | undefined = origin && ingressDraft(origin)
    const all = rules.map(({host, paths, origin: rule}: RuleEntry) => {
        const built: RawPath[] = paths.map(pathOf)
        if (rule && (rule.host ?? '') === host && same(built, rule.http?.paths ?? [])) return rule
        return {...having(rule, {host: host.trim(), http: undefined}), http: {...rule?.http, paths: built}}
    })
    const certificates = tls.filter(({hosts, secret}) => hosts.trim() || secret.trim()).map(({hosts, secret, origin: entry}) => {
        const was = entry as { hosts?: string[], secretName?: string } | undefined
        return was && (was.hosts ?? []).join(', ') === hosts && (was.secretName ?? '') === secret ? was : having(was, {hosts: hosts.split(/[\s,，]+/).filter(Boolean), secretName: secret.trim()})!
    })
    if (!origin) {
        return {apiVersion: 'networking.k8s.io/v1', kind: 'Ingress', metadata: {name: name.trim(), namespace}, spec: {...className.trim() ? {ingressClassName: className.trim()} : {}, rules: all, ...certificates.length ? {tls: certificates} : {}}} as KubeObject
    }
    let next: KubeObject = origin
    if (!same(all, origin.spec?.rules ?? [])) next = setAt(next, ['spec', 'rules'], all.length ? all : undefined)
    if (!same(certificates, origin.spec?.tls ?? [])) next = setAt(next, ['spec', 'tls'], certificates.length ? certificates : undefined)
    if (className !== before!.className) next = setAt(next, ['spec', 'ingressClassName'], className.trim() || undefined)
    return next
}

type Say = (field: string, problem: Problem) => void

/**
 * What is wrong with a Service. What Kubernetes has taken before is not judged by its name
 * @param taken the names of the others in the namespace
 */
export function judgeService({name, origin, ports, type}: ServiceEntry, taken: readonly string[], say: Say): void {
    if (!origin && !/^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/.test(name.trim())) say('name', name.trim() ? 'name' : 'required')
    else if (!origin && taken.includes(name.trim())) say('name', 'twice')
    if (type !== 'ExternalName' && !ports.some(({port}: ServicePort) => port.trim())) say('port.0', 'required')
    ports.forEach(({name: called, port, target, nodePort, protocol}: ServicePort, i: number) => {
        if (port.trim() ? !isPort(port) : !!target.trim()) say(`port.${i}`, 'port')
        else if (target.trim() && !isPort(target) && !isPortName(target)) say(`port.${i}`, 'port')
        else if (type !== 'ClusterIP' && nodePort.trim() && !(isPort(nodePort) && Number(nodePort) >= 30000 && Number(nodePort) <= 32767)) say(`port.${i}`, 'nodePort')
        else if (ports.filter((other: ServicePort) => other.port.trim()).length > 1 && !called.trim()) say(`port.${i}`, 'required')
        else if (port.trim() && ports.findIndex((other: ServicePort) => other.port.trim() === port.trim() && other.protocol === protocol || !!called.trim() && other.name.trim() === called.trim()) !== i) say(`port.${i}`, 'twice')
    })
}

const isPortOrName = (port: string): boolean => isPort(port) || isPortName(port)

/**
 * What is wrong with an Ingress
 * @param services the names it can lead to
 * @param other whether it leads somewhere without any rule
 */
export function judgeIngress({name, origin, rules}: IngressEntry, taken: readonly string[], services: ReadonlySet<string>, say: Say, other: boolean = false): void {
    if (!origin && !NAME.test(name.trim())) say('name', name.trim() ? 'name' : 'required')
    else if (!origin && taken.includes(name.trim())) say('name', 'twice')
    if (!rules.length && !other) say('rules', 'required')
    rules.forEach(({host, paths, origin: rule}: RuleEntry, r: number) => {
        if (host.trim() && !HOST.test(host.trim())) say(`host.${r}`, 'host')
        //A rule without a path leads to the backend for the rest
        if (!paths.length && !rule) say(`host.${r}`, 'required')
        paths.forEach(({path, service, port, origin: was}: PathEntry, p: number) => {
            if (was?.backend?.resource) return
            if (!path.trim().startsWith('/')) say(`path.${r}.${p}`, 'path')
            else if (!services.has(service.trim())) say(`path.${r}.${p}`, service.trim() ? 'unknownService' : 'required')
            else if (!isPortOrName(port)) say(`path.${r}.${p}`, 'port')
        })
    })
}

/**
 * A port that is not filled in yet
 */
export const emptyPort = (): ServicePort => ({name: '', protocol: 'TCP', port: '', target: '', nodePort: ''})

/**
 * The ports of a Service for what its containers listen on
 */
export function portsFor(ports: readonly { name?: string, protocol?: string, port: string }[]): ServicePort[] {
    const known = ports.filter(({port}) => port.trim())
    if (!known.length) return [emptyPort()]
    return known.map(({name = '', protocol = 'TCP', port}): ServicePort => ({name: name.trim() || (known.length > 1 ? `port-${port.trim()}` : ''), protocol, port: port.trim(), target: name.trim() || port.trim(), nodePort: ''}))
}

/**
 * The kinds that have a page of their own
 */
export type Entering = 'Service' | 'Ingress' | 'HTTPRoute'

/**
 * A Service, an Ingress or an HTTPRoute on its own page, where everything of it is in sight
 */
export interface EntryDraft {
    service: ServiceEntry
    ingress: IngressEntry
    route: RouteEntry
    labels: Pair[]
    annotations: Pair[]
    /**
     * Of a Service: the labels of the pods it leads to, and whether it leads to those that are not ready
     */
    selector: Pair[]
    early: boolean
    /**
     * Of an Ingress: where everything goes that no rule is about
     */
    other: { service: string, port: string }
}

const emptyService = (): ServiceEntry => ({key: newKey(), name: '', type: 'ClusterIP', headless: false, sticky: false, ports: [emptyPort()]})

const emptyIngress = (): IngressEntry => ({key: newKey(), name: '', className: '', rules: [{host: '', paths: [{path: '/', type: 'Prefix', service: '', port: ''}]}], tls: []})

const emptyRoute = (gateway: string): RouteEntry => ({key: newKey(), name: '', gateway, hosts: '', rules: [newRouteRule()]})

/**
 * @param gateway the one a new route is for
 */
export const newEntry = (gateway: string = ''): EntryDraft => ({service: emptyService(), ingress: emptyIngress(), route: emptyRoute(gateway), labels: [], annotations: [], selector: [], early: false, other: {service: '', port: ''}})

export function entryFrom(object: KubeObject, kind: Entering): EntryDraft {
    const {selector, publishNotReadyAddresses, defaultBackend} = object.spec ?? {}
    return {
        service: kind === 'Service' ? serviceDraft(object) : emptyService(), ingress: kind === 'Ingress' ? ingressDraft(object) : emptyIngress(), route: kind === 'HTTPRoute' ? routeDraft(object) : emptyRoute(''),
        labels: pairsOf(object.metadata.labels), annotations: pairsOf(object.metadata.annotations),
        selector: Object.entries((selector ?? {}) as Record<string, string>).map(([name, value]) => ({name, value})), early: !!publishNotReadyAddresses,
        other: {service: defaultBackend?.service?.name ?? '', port: text(defaultBackend?.service?.port?.number ?? defaultBackend?.service?.port?.name)}
    }
}

const originOf = (kind: Entering, {service, ingress, route}: EntryDraft): KubeObject | undefined => (kind === 'Service' ? service : kind === 'Ingress' ? ingress : route).origin

/**
 * The object as the draft says it: what was read with only what is different now, or a new one
 * @param before the draft of what was read
 */
export function entryOf(kind: Entering, namespace: string, draft: EntryDraft, before: EntryDraft): KubeObject {
    const origin: KubeObject | undefined = originOf(kind, draft)
    let next: KubeObject = kind === 'Service' ? serviceOf(draft.service, namespace, {}) : kind === 'Ingress' ? ingressOf(draft.ingress, namespace) : routeOf(draft.route, namespace)
    const set = (path: string[], value: unknown): void => {
        next = setAt(next, path, value)
    }
    for (const field of ['labels', 'annotations'] as const) if (!same(filled(draft[field]), filled(before[field]))) set(['metadata', field], mapOf(origin?.metadata[field], draft[field]))
    if (kind === 'Service') {
        const pairs: Pair[] = filled(draft.selector)
        if (!origin || !same(pairs, filled(before.selector))) set(['spec', 'selector'], pairs.length ? Object.fromEntries(pairs.map(({name, value}: Pair) => [name.trim(), value.trim()])) : undefined)
        if (draft.early !== before.early) set(['spec', 'publishNotReadyAddresses'], draft.early || undefined)
        return next
    }
    if (kind === 'HTTPRoute') return next
    const {service, port} = draft.other
    if (!same(draft.other, before.other)) {
        const target: number | string | undefined = numeric(port)
        set(['spec', 'defaultBackend'], service.trim() ? {service: {name: service.trim(), port: typeof target === 'number' ? {number: target} : {name: target}}} : undefined)
    }
    if (!origin && !draft.ingress.rules.length) set(['spec', 'rules'], undefined)
    return next
}

/**
 * What cannot be sent, each under the part all of them are in: network|<which>|<field>
 * @param taken the names of the others of its kind
 * @param services the names an Ingress can lead to
 */
function judgeEntry(kind: Entering, draft: EntryDraft, taken: readonly string[], services: ReadonlySet<string>): Problems {
    const found: Problems = {}
    const say = (which: string, field: string, problem: Problem): void => void (found[`network|${which}|${field}`] ??= problem)
    const itself: Say = (field: string, problem: Problem) => say('it', field, problem)
    judgePairs(draft.labels, true, (row: string, problem: Problem) => say('labels', row, problem))
    judgePairs(draft.annotations, false, (row: string, problem: Problem) => say('annotations', row, problem))
    if (kind === 'Service') {
        judgeService(draft.service, taken, itself)
        judgePairs(draft.selector, true, (row: string, problem: Problem) => say('selector', row, problem))
        if (draft.service.type !== 'ExternalName' && !draft.selector.some(({name}: Pair) => name.trim())) say('selector', 'all', 'required')
        return found
    }
    if (kind === 'HTTPRoute') {
        judgeRoute(draft.route, taken, services, itself)
        return found
    }
    const {service, port} = draft.other
    judgeIngress(draft.ingress, taken, services, itself, !!service.trim())
    if (service.trim() && !services.has(service.trim())) itself('other', 'unknownService')
    else if (service.trim() ? !isPortOrName(port) : port.trim()) itself('other', service.trim() ? 'port' : 'required')
    return found
}

/**
 * The same, without what was wrong before already: Kubernetes has taken that
 */
export function problemsInEntry(kind: Entering, draft: EntryDraft, before: EntryDraft, taken: readonly string[], services: ReadonlySet<string>): Problems {
    const origin: KubeObject | undefined = originOf(kind, before)
    const known: Problems = origin ? judgeEntry(kind, before, taken, services) : {}
    return Object.fromEntries(Object.entries(judgeEntry(kind, draft, taken, services)).filter(([field, problem]: [string, Problem]) => known[field] !== problem))
}

const SHOWN: Record<Exclude<Entering, 'HTTPRoute'>, ReadonlySet<string>> = {
    //What follows from the rest, or is given by the cluster, is not worth a word
    Service: new Set(['ports', 'selector', 'type', 'sessionAffinity', 'sessionAffinityConfig', 'publishNotReadyAddresses', 'clusterIP', 'clusterIPs', 'ipFamilies', 'ipFamilyPolicy', 'internalTrafficPolicy', 'externalTrafficPolicy', 'allocateLoadBalancerNodePorts', 'healthCheckNodePort']),
    Ingress: new Set(['ingressClassName', 'rules', 'tls', 'defaultBackend'])
}

/**
 * What an object has that its page does not show
 */
export const hiddenInEntry = (object: KubeObject, kind: Entering): string[] => kind === 'HTTPRoute' ? hiddenInRoute(object) : hiddenBeside(object, kind)

const hiddenBeside = ({spec = {}}: KubeObject, kind: Exclude<Entering, 'HTTPRoute'>): string[] => [
    ...Object.entries(spec as Record<string, unknown>).filter(([name, value]) => !SHOWN[kind].has(name) || name === 'externalTrafficPolicy' && value === 'Local' || name === 'internalTrafficPolicy' && value === 'Local').map(([name]) => name),
    ...kind === 'Ingress' && spec.defaultBackend?.resource ? ['defaultBackend.resource'] : []
]
