import {controllerOfClass, MIDDLEWARES, middlewaresOf, REDIRECTOR, redirectorOf, REDIRECTS, refOfRedirector, takesSecurely, TRAEFIK_CONTROLLER, type KubeObject} from 'shared/health'
import {same} from '../change/patch.ts'
import type {Door} from '../network/traefik.ts'
import {entryOf, ingressDraft, isCovered, originOf, type Entering, type EntryDraft, type IngressEntry, type RuleEntry} from './entries.ts'
import type {SaveStep} from './model.ts'
import {having} from './container.ts'
import {setAt} from './objects.ts'
import {hostsOf, idOfGateway, isRouteKind, routeDraft, type RouteEntry} from './routes.ts'

/*
 * HTTPS of the routes and Ingresses, and how requests over HTTP are sent on to it. With the Gateway API a second route does it, which
 * answers on the port for HTTP: the route of the application is then bound to the one for HTTPS. Of the Ingresses each controller has a
 * way of its own: Traefik a Middleware, ingress-nginx does it by itself
 */

/**
 * A Gateway, with the ports of its controller as people reach them
 */
export interface Gate {
    gateway: KubeObject
    /**
     * Of Traefik, which has other ports inside than it is reached at. The others are reached at the ports of their listeners
     */
    doors?: readonly Door[]
}

/**
 * The Middleware of Traefik that sends Ingresses on to HTTPS: one for the cluster, in the namespace of Traefik
 */
export interface Redirector {
    namespace: string
    /**
     * undefined while it is not known
     */
    there: boolean | undefined
    /**
     * Whether this person may make it
     */
    may: boolean
    /**
     * The port of HTTPS as people reach it
     */
    port: number
}

/**
 * What is known of the ways into the cluster. Nothing is changed about what is not known
 */
export interface Ways {
    gates?: readonly Gate[]
    /**
     * The IngressClasses
     */
    classes?: readonly KubeObject[]
    redirector?: Redirector
}

interface Listener {
    name: string
    port: number
    protocol: string
}

const portsOf = ({spec}: KubeObject, protocol: string): number[] => [...new Set(((spec?.listeners ?? []) as Listener[]).filter((one: Listener) => one.protocol === protocol).map(({port}: Listener) => port))]

/**
 * The port people reach one of the Gateway at. Traefik without a port of its own for it is reached at the usual one
 */
const outerOf = ({doors}: Gate, port: number): number => doors ? doors.find(({inner}) => inner === port)?.outer ?? 443 : port

export const gateOf = (gates: readonly Gate[] | undefined, id: string): Gate | undefined => gates?.find(({gateway}: Gate) => idOfGateway(gateway) === id)

/**
 * How the Gateway takes some hosts over HTTPS
 */
export interface Secured {
    /**
     * Those it has no certificate for. '' stands for all hosts
     */
    missing: string[]
    /**
     * Its port for HTTPS that takes all of them, inside the controller
     */
    port?: number
    /**
     * Its port for plain HTTP
     */
    plain?: number
}

/**
 * @param hosts as they are typed: none is every host
 */
export function securedOf(hosts: string, {gateway}: Gate): Secured {
    const all: string[] = hostsOf(hosts)
    const wanted: string[] = all.length ? all : ['']
    return {
        missing: wanted.filter((host: string) => !takesSecurely(gateway, host)),
        port: portsOf(gateway, 'HTTPS').find((port: number) => wanted.every((host: string) => takesSecurely(gateway, host, undefined, port))),
        plain: portsOf(gateway, 'HTTP')[0]
    }
}

/**
 * Whether a route is sent on to HTTPS, and whether it can be
 */
export interface Redirecting {
    /**
     * It is an HTTPRoute, and all its hosts have HTTPS on one port of a Gateway that has one for HTTP as well
     */
    can: boolean
    on: boolean
    secured: Secured
    /**
     * The port of HTTPS that a browser is sent to
     */
    outer?: number
}

/**
 * @returns undefined where the Gateway is not known
 */
export function redirectingOf(entry: RouteEntry, gates: readonly Gate[] | undefined): Redirecting | undefined {
    const {kind, origin, partner, gateway, hosts} = entry
    const gate: Gate | undefined = gateOf(gates, gateway)
    if (!gate) return undefined
    const secured: Secured = securedOf(hosts, gate)
    const {missing, port, plain} = secured
    const can: boolean = kind === 'HTTPRoute' && !missing.length && port !== undefined && plain !== undefined
    //One that had HTTPS without being sent on stays so. New ones are
    const was: RouteEntry | undefined = origin && routeDraft(origin, kind)
    const former: Gate | undefined = was && gateOf(gates, was.gateway)
    const had: boolean = !!former && !securedOf(was!.hosts, former).missing.length
    return {can, on: can && (entry.redirect ?? (had ? !!partner : true)), secured, ...port === undefined ? {} : {outer: outerOf(gate, port)}}
}

/**
 * The port of the Gateway a route is for: see routeOf(). That of HTTPS while it is sent on to it, and none otherwise
 */
export function bindingOf(entry: RouteEntry, gates: readonly Gate[] | undefined): number | null | undefined {
    const now: Redirecting | undefined = redirectingOf(entry, gates)
    const {origin, kind, partner} = entry
    const was: Redirecting | undefined = origin && redirectingOf(routeDraft(origin, kind, partner), gates)
    if (!now) return undefined
    if (now.on) return was?.on && was.secured.port === now.secured.port && routeDraft(origin!, kind).gateway === entry.gateway ? undefined : now.secured.port
    return was?.on ? null : undefined
}

export const partnerName = (name: string): string => `${name}-redirect`.slice(0, 253)

interface RawParent {
    kind?: string
    name: string
    namespace?: string
    sectionName?: string
    port?: number
}

/**
 * What the route beside one says: the same hosts and matches, on the port for HTTP, each sent on to HTTPS. With its matches it is not for
 * what other routes of the same host take (tried: a path of another route stayed out)
 */
function partnerSpec({spec}: KubeObject, {secured, outer}: Redirecting): Record<string, unknown> {
    const parent: RawParent | undefined = ((spec?.parentRefs ?? []) as RawParent[]).find(({kind = 'Gateway'}: RawParent) => kind === 'Gateway')
    //A browser goes to 443 by itself. 302: a permanent one it would remember, also after the switch is off again
    const redirect = {type: 'RequestRedirect', requestRedirect: {scheme: 'https', ...outer === 443 ? {} : {port: outer}, statusCode: 302}}
    return {
        parentRefs: [having(parent, {sectionName: undefined, port: secured.plain})],
        ...spec?.hostnames?.length ? {hostnames: spec.hostnames} : {},
        rules: ((spec?.rules ?? []) as { matches?: object[] }[]).map(({matches}) => ({...matches?.length ? {matches} : {}, filters: [redirect]}))
    }
}

/**
 * What saving a route comes to: the route itself, and the one beside it that sends it on to HTTPS. Where that is made for one that is
 * there, it comes first, so that nothing goes unanswered in between
 * @param route as it shall be: routeOf() with bindingOf()
 */
export function routeSteps(entry: RouteEntry, route: KubeObject, gates: readonly Gate[] | undefined): SaveStep[] {
    const {kind, origin, partner} = entry
    const name: string = route.metadata.name
    const itself: SaveStep[] = !origin ? [{what: 'create', kind, name, object: route}] : same(origin, route) ? [] : [{what: 'change', kind, name, from: origin, to: route}]
    const now: Redirecting | undefined = redirectingOf(entry, gates)
    const was: Redirecting | undefined = origin && redirectingOf(routeDraft(origin, kind, partner), gates)
    if (!now) return itself
    if (now.on && !partner) {
        const made: KubeObject = {
            apiVersion: 'gateway.networking.k8s.io/v1', kind: 'HTTPRoute', metadata: {name: partnerName(name), namespace: route.metadata.namespace, annotations: {[REDIRECTS]: name}},
            spec: partnerSpec(route, now)
        } as KubeObject
        const beside: SaveStep = {what: 'create', kind, name: made.metadata.name, object: made, owner: name}
        return origin ? [beside, ...itself] : [...itself, beside]
    }
    if (!partner) return itself
    if (!now.on) return was?.on ? [...itself, {what: 'remove', kind, name: partner.metadata.name, object: partner}] : itself
    //What changed of the route changes it as well. What somebody else has changed of it stays
    const wanted: Record<string, unknown> = partnerSpec(route, now)
    const before: Record<string, unknown> = was?.on ? partnerSpec(origin!, was) : partner.spec ?? {}
    const next: KubeObject = Object.keys(wanted).reduce((one: KubeObject, field: string) => same(before[field], wanted[field]) ? one : setAt(one, ['spec', field], wanted[field]), setAt(partner, ['spec', 'hostnames'], same(before.hostnames, wanted.hostnames) ? partner.spec?.hostnames : wanted.hostnames))
    return same(next, partner) ? itself : [...itself, {what: 'change', kind, name: partner.metadata.name, from: partner, to: next}]
}

const NGINX: string = 'k8s.io/ingress-nginx'

/**
 * Of ingress-nginx, which sends a host with a certificate on to HTTPS by itself
 */
const SSL_REDIRECT: string = 'nginx.ingress.kubernetes.io/ssl-redirect'

export type IngressWay = 'traefik' | 'nginx'

const wayOf = (className: string, {classes, redirector}: Ways): IngressWay | undefined => {
    const controller: string | undefined = classes && controllerOfClass(classes, className.trim())
    return controller === TRAEFIK_CONTROLLER ? redirector && 'traefik' : controller === NGINX ? 'nginx' : undefined
}

/**
 * Whether all hosts of an Ingress have HTTPS. The way of both controllers is for the whole Ingress: a host without a certificate would be
 * sent on as well (seen with Traefik 3.7 and ingress-nginx)
 */
export const isAllSecure = ({rules, tls}: Pick<IngressEntry, 'rules' | 'tls'>): boolean => rules.length > 0 && rules.every(({host, secret}: RuleEntry) => secret !== undefined || isCovered(host, tls))

/**
 * What the object itself says
 */
const sendsOn = ({metadata, spec}: KubeObject, way: IngressWay, {redirector}: Ways): boolean => way === 'traefik' ? redirectorOf({metadata}) === redirector!.namespace : !!spec?.tls?.length && metadata.annotations?.[SSL_REDIRECT] !== 'false'

/**
 * Whether an Ingress is sent on to HTTPS, whether it can be, and what is in the way where not. controller: its controller is none of the two
 * that are known. hosts: not all of them have HTTPS. missing: the Middleware of Traefik is not there, and this person may not make it
 */
export interface IngressRedirecting {
    way?: IngressWay
    can: boolean
    on: boolean
    why?: 'controller' | 'hosts' | 'missing'
}

export function ingressRedirectingOf(entry: IngressEntry, ways: Ways): IngressRedirecting {
    const way: IngressWay | undefined = wayOf(entry.className, ways)
    const {origin, redirect} = entry
    if (!way) return {can: false, on: false, ...ways.classes ? {why: 'controller'} : {}}
    if (!isAllSecure(entry)) return {way, can: false, on: false, why: 'hosts'}
    const missing: boolean = way === 'traefik' && ways.redirector!.there === false && !ways.redirector!.may
    //One that had HTTPS stays as it was. New ones are sent on
    const on: boolean = redirect ?? (origin?.spec?.tls?.length ? sendsOn(origin, way, ways) : !missing)
    return {way, can: !missing, on, ...missing ? {why: 'missing'} : {}}
}

/**
 * The Ingress as it is sent on to HTTPS, or not. Of the Middlewares it names, only that of k3nest is touched
 */
function redirected(ingress: KubeObject, way: IngressWay, on: boolean, {redirector}: Ways): KubeObject {
    if (way === 'nginx') {
        if (on) return ingress.metadata.annotations?.[SSL_REDIRECT] === 'false' ? setAt(ingress, ['metadata', 'annotations', SSL_REDIRECT], undefined) : ingress
        return ingress.spec?.tls?.length ? setAt(ingress, ['metadata', 'annotations', SSL_REDIRECT], 'false') : ingress
    }
    const others: string[] = middlewaresOf(ingress).filter((one: string) => redirectorOf({metadata: {name: '', annotations: {[MIDDLEWARES]: one}}}) === undefined)
    const all: string[] = on ? [...others, refOfRedirector(redirector!.namespace)] : others
    return same(all, middlewaresOf(ingress)) ? ingress : setAt(ingress, ['metadata', 'annotations', MIDDLEWARES], all.length ? all.join(',') : undefined)
}

/**
 * Sends everything over HTTP on to HTTPS, and nothing else. Not redirectScheme: that sends a request over HTTPS on as well where it names
 * another port than Traefik has, as one does whose router passes on another port (tried with 3.7)
 * @param port of HTTPS, as people reach it
 */
export const redirectorFor = (namespace: string, port: number): KubeObject => ({
    apiVersion: 'traefik.io/v1alpha1', kind: 'Middleware', metadata: {name: REDIRECTOR, namespace, labels: {'app.kubernetes.io/managed-by': 'k3nest'}},
    spec: {redirectRegex: {regex: '^http://(\\[[^\\]]+\\]|[^:/]+)(:[0-9]+)?(.*)$', replacement: `https://\${1}${port === 443 ? '' : `:${port}`}\${3}`, permanent: false}}
}) as unknown as KubeObject

/**
 * What saving an Ingress comes to. The Middleware of Traefik is made first where it is missing: without it the Ingress gets no answer at all
 * @param ingress as it shall be, without what is about redirects
 */
export function ingressSteps(entry: IngressEntry, ingress: KubeObject, ways: Ways): SaveStep[] {
    const {origin} = entry
    const now: IngressRedirecting = ingressRedirectingOf(entry, ways)
    const was: IngressRedirecting | undefined = origin && ingressRedirectingOf(ingressDraft(origin), ways)
    const tls = (object: KubeObject | undefined): boolean => !!object?.spec?.tls?.length
    const next: KubeObject = now.way && (!was || now.on !== was.on || now.way !== was.way || tls(origin) !== tls(ingress)) ? redirected(ingress, now.way, now.on, ways) : ingress
    const name: string = ingress.metadata.name
    const itself: SaveStep[] = !origin ? [{what: 'create', kind: 'Ingress', name, object: next}] : same(origin, next) ? [] : [{what: 'change', kind: 'Ingress', name, from: origin, to: next}]
    const {redirector} = ways
    const makes: boolean = now.on && now.way === 'traefik' && redirector!.there === false && redirector!.may
    return makes ? [{what: 'create', kind: 'Middleware', name: REDIRECTOR, object: redirectorFor(redirector!.namespace, redirector!.port)}, ...itself] : itself
}

/**
 * What saving a Service, an Ingress or a route on its own page comes to
 */
export function entrySteps(kind: Entering, namespace: string, draft: EntryDraft, before: EntryDraft, ways: Ways): SaveStep[] {
    if (isRouteKind(kind)) return routeSteps(draft.route, entryOf(kind, namespace, draft, before, bindingOf(draft.route, ways.gates)), ways.gates)
    const object: KubeObject = entryOf(kind, namespace, draft, before)
    if (kind === 'Ingress') return ingressSteps(draft.ingress, object, ways)
    const origin: KubeObject | undefined = originOf(kind, draft)
    const name: string = object.metadata.name
    return !origin ? [{what: 'create', kind, name, object}] : same(origin, object) ? [] : [{what: 'change', kind, name, from: origin, to: object}]
}
