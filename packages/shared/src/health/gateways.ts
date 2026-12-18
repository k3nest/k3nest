import type {KubeObject, Mark, RouteKind} from './types.js'

/*
 * The Gateways of the Gateway API: where requests come in, and for which hosts. Kubernetes takes one that no controller looks after
 * without a word, so what its controller has written into its status is all there is to judge it by
 */

/**
 * What can be said of a Gateway, or of a listener of it. waiting: its controller has not looked at it yet. orphaned: its class is not
 * there, so there is no controller either
 */
export type GatewayState = 'ready' | 'waiting' | 'orphaned' | 'refused' | 'certificateMissing' | 'certificateForbidden' | 'conflict'

export interface SecretName {
    namespace: string
    name: string
}

export interface ListenerView {
    name: string
    /**
     * The one inside the controller, which is not the one people reach it at
     */
    port: number
    protocol: string
    /**
     * Without: any host
     */
    host?: string
    /**
     * Whether what comes in goes on as it is, encrypted. Its certificate is the one of the application then
     */
    passes?: true
    /**
     * The kinds of routes its controller takes there, as it says itself. What a GatewayClass says it can do is no measure: Traefik 3.8.1
     * leaves TCPRoutes out there, and takes them (seen, 2026-12-17)
     */
    kinds: string[]
    certificates: SecretName[]
    /**
     * How many routes lead through it
     */
    routes: number
    mark: Mark
    state: GatewayState
    /**
     * What the controller says of it, where it is not all right
     */
    raw?: string
}

export interface GatewayView {
    namespace: string
    name: string
    className: string
    mark: Mark
    state: GatewayState
    raw?: string
    listeners: ListenerView[]
}

interface Condition {
    type: string
    status: string
    reason?: string
    message?: string
}

interface Listener {
    name: string
    port: number
    protocol: string
    hostname?: string
    tls?: { mode?: string, certificateRefs?: { group?: string, kind?: string, name: string, namespace?: string }[] }
    allowedRoutes?: { namespaces?: { from?: string } }
}

const MARK_OF: Readonly<Record<GatewayState, Mark>> = {ready: 'ok', waiting: 'warning', orphaned: 'warning', refused: 'failed', certificateMissing: 'failed', certificateForbidden: 'failed', conflict: 'failed'}

const judged = (state: GatewayState, about?: Condition): { mark: Mark, state: GatewayState, raw?: string } => ({mark: MARK_OF[state], state: state, ...(about?.message && state !== 'ready' ? {raw: about.message} : {})})

function judgeListener(conditions: readonly Condition[]): { mark: Mark, state: GatewayState, raw?: string } {
    const of = (type: string): Condition | undefined => conditions.find((one: Condition): boolean => one.type === type)
    const refs: Condition | undefined = of('ResolvedRefs')
    if (refs?.status === 'False') return judged(refs.reason === 'RefNotPermitted' ? 'certificateForbidden' : refs.reason === 'InvalidCertificateRef' ? 'certificateMissing' : 'refused', refs)
    const clash: Condition | undefined = of('Conflicted')
    if (clash?.status === 'True') return judged('conflict', clash)
    const bad: Condition | undefined = [of('Accepted'), of('Programmed')].find((one: Condition | undefined): boolean => one?.status === 'False')
    if (bad) return judged('refused', bad)
    return judged(of('Programmed')?.status === 'True' ? 'ready' : 'waiting')
}

/**
 * Whether somebody may look after a Gateway: its class is there. A controller that is uninstalled takes its class along, but what it has
 * written into the status of its Gateways and routes stays for good
 * @param classes undefined when they are not loaded
 */
const isLookedAfter = ({spec}: KubeObject, classes: readonly KubeObject[] | undefined): boolean => !classes || classes.some(({metadata}: KubeObject): boolean => metadata.name === spec?.gatewayClassName)

/**
 * A Gateway as the pages show it
 * @param gateway
 * @param classes the GatewayClasses; undefined when they are not loaded
 */
export function gatewayView(gateway: KubeObject, classes?: readonly KubeObject[]): GatewayView {
    const {metadata, spec} = gateway
    const orphaned: boolean = !isLookedAfter(gateway, classes)
    const status: KubeObject['status'] = orphaned ? undefined : gateway.status
    const conditions: Condition[] = status?.conditions ?? []
    const of = (type: string): Condition | undefined => conditions.find((one: Condition): boolean => one.type === type)
    const refused: Condition | undefined = [of('Accepted'), of('Programmed')].find((one: Condition | undefined): boolean => one?.status === 'False')
    const namespace: string = metadata.namespace ?? ''
    return {
        namespace: namespace, name: metadata.name, className: spec?.gatewayClassName ?? '',
        //The API itself writes Unknown into a new one
        ...(orphaned ? judged('orphaned') : refused ? judged('refused', refused) : judged(of('Accepted')?.status === 'True' && of('Programmed')?.status === 'True' ? 'ready' : 'waiting')),
        listeners: ((spec?.listeners ?? []) as Listener[]).map(({name, port, protocol, hostname, tls}: Listener): ListenerView => {
            const told = ((status?.listeners ?? []) as { name: string, attachedRoutes?: number, supportedKinds?: { kind: string }[], conditions?: Condition[] }[]).find((one): boolean => one.name === name)
            return {
                name: name, port: port, protocol: protocol, ...(hostname ? {host: hostname} : {}), ...(tls?.mode === 'Passthrough' ? {passes: true as const} : {}),
                kinds: (told?.supportedKinds ?? []).map(({kind}): string => kind),
                certificates: (tls?.certificateRefs ?? []).filter(({kind = 'Secret'}): boolean => kind === 'Secret').map((ref): SecretName => ({namespace: ref.namespace ?? namespace, name: ref.name})),
                routes: told?.attachedRoutes ?? 0, ...judgeListener(told?.conditions ?? [])
            }
        })
    }
}

/**
 * Whether routes can be given to it: its controller has taken it
 */
export const isOpen = (gateway: KubeObject, classes?: readonly KubeObject[]): boolean => gatewayView(gateway, classes).state === 'ready'

/**
 * The protocols of the listeners a route can be for
 */
const PROTOCOLS: Readonly<Record<RouteKind, readonly string[]>> = {HTTPRoute: ['HTTP', 'HTTPS'], GRPCRoute: ['HTTP', 'HTTPS'], TLSRoute: ['TLS'], TCPRoute: ['TCP', 'TLS'], UDPRoute: ['UDP']}

/**
 * Whether a Gateway takes the routes of a namespace. undefined: it goes by the labels of the namespace, which are not known here
 */
export function allowsFrom({metadata, spec}: KubeObject, namespace: string, kind: RouteKind = 'HTTPRoute'): boolean | undefined {
    const from: string[] = ((spec?.listeners ?? []) as Listener[]).filter(({protocol}: Listener): boolean => PROTOCOLS[kind].includes(protocol)).map(({allowedRoutes}: Listener): string => allowedRoutes?.namespaces?.from ?? 'Same')
    if (from.some((one: string): boolean => one === 'All' || (one === 'Same' && metadata.namespace === namespace))) return true
    return from.includes('Selector') ? undefined : false
}

/**
 * Whether a Gateway a route names is there, and somebody may look after it
 * @param gateways undefined when they are not loaded
 */
export function isThere({name, namespace}: { name: string, namespace?: string }, gateways: readonly KubeObject[] | undefined, classes: readonly KubeObject[] | undefined): boolean {
    if (!gateways) return true
    const gateway: KubeObject | undefined = gateways.find(({metadata}: KubeObject): boolean => metadata.name === name && metadata.namespace === namespace)
    return !!gateway && isLookedAfter(gateway, classes)
}

/**
 * Whether a listener is for a host: one without a name is for all
 */
const isFor = (listener: string | undefined, host: string): boolean => !listener || listener === host || (listener.startsWith('*.') && host.endsWith(listener.slice(1)))

/**
 * Whether a Gateway takes a host over HTTPS
 * @param gateway
 * @param host
 * @param section the one listener that counts; without: all of them
 * @param at the port of those that count, inside the controller
 */
export const takesSecurely = ({spec}: KubeObject, host: string, section?: string, at?: number): boolean =>
    ((spec?.listeners ?? []) as Listener[]).some(({name, port, protocol, hostname}: Listener): boolean => protocol === 'HTTPS' && (!section || name === section) && (!at || port === at) && isFor(hostname, host))

/**
 * Whether a Gateway has a listener for routes of a kind
 * @returns undefined while its controller has said nothing of its listeners
 */
export function takesKind(gateway: KubeObject, kind: RouteKind, classes?: readonly KubeObject[]): boolean | undefined {
    const {listeners}: GatewayView = gatewayView(gateway, classes)
    return listeners.some(({kinds}: ListenerView): boolean => kinds.length > 0) ? listeners.some(({kinds}: ListenerView): boolean => kinds.includes(kind)) : undefined
}

/**
 * Whether a Gateway has a listener for a host of a route of a kind
 */
export const takesHost = ({spec}: KubeObject, host: string, kind: RouteKind): boolean =>
    ((spec?.listeners ?? []) as Listener[]).some(({protocol, hostname}: Listener): boolean => PROTOCOLS[kind].includes(protocol) && (isFor(hostname, host) || (host.startsWith('*.') && !!hostname && isFor(host, hostname))))

interface ParentRef {
    kind?: string
    name: string
    namespace?: string
    sectionName?: string
    port?: number
}

/**
 * The routes whose requests come in through a listener: they name its Gateway, and it has their host. One that names no listener goes
 * through all that fit it, such as those for HTTP and for HTTPS
 * @param gateway
 * @param name of the listener
 * @param routes of all namespaces, each with its kind
 */
export function routesThrough({metadata, spec}: KubeObject, name: string, routes: readonly KubeObject[]): KubeObject[] {
    const listener: Listener | undefined = ((spec?.listeners ?? []) as Listener[]).find((one: Listener): boolean => one.name === name)
    if (!listener) return []
    const {protocol, port, hostname, allowedRoutes} = listener
    const from: string = allowedRoutes?.namespaces?.from ?? 'Same'
    return routes.filter(({kind = 'HTTPRoute', metadata: {namespace}, spec: of}: KubeObject): boolean => PROTOCOLS[kind as RouteKind].includes(protocol)
        //By the labels of the namespace, which are not known here: said rather than left out
        && (from !== 'Same' || namespace === metadata.namespace)
        && ((of?.parentRefs ?? []) as ParentRef[]).some((one: ParentRef): boolean => (one.kind ?? 'Gateway') === 'Gateway' && one.name === metadata.name && (one.namespace ?? namespace) === metadata.namespace
            && (!one.sectionName || one.sectionName === name) && (!one.port || one.port === port))
        && (!hostname || !of?.hostnames?.length || (of.hostnames as string[]).some((host: string): boolean => isFor(hostname, host) || isFor(host, hostname))))
}
