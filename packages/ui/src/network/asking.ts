import {useMemo} from 'react'
import type {NodeView} from 'shared'
import {allowsFrom, isOpen, ROUTE_KINDS, takesKind, type KubeObject, type RouteKind} from 'shared/health'
import {useOutside} from '../api/session'
import {KINDS, pathOfKind, ROUTES} from '../data/kinds'
import type {ListState} from '../data/list'
import {orders, useList, useNodes} from '../data/store'
import type {HelmTarget} from '../helm/model'
import type {EntryPorts} from '../lib/entry'
import {doorsOf, entryPortsOf, INSTANCE, newGateway, releaseOf, TRAEFIK_CONTROLLER, type Door} from './traefik'

/**
 * The classes of ingress controllers there are. undefined as long as it is not known
 */
export function useIngressClasses(): readonly KubeObject[] | undefined {
    const classes: ListState = useList({path: pathOfKind(KINDS.ingressClasses)})
    return classes.items
}

/**
 * Whether k3s is there, whose own chart of Traefik is the one installed here
 */
export function useHasTraefik(): boolean {
    const machines: NodeView[] = useNodes()
    return !useOutside() || machines.some(({kubernetes}: NodeView) => kubernetes?.version.includes('+k3s'))
}

/**
 * Whether the API has the kinds of the Gateway API. undefined as long as it is not known
 */
export function useGatewayApi(): boolean | undefined {
    const definitions: ListState = useList({path: pathOfKind(KINDS.definitions), fieldSelector: `metadata.name=${KINDS.gateways.resource}.${KINDS.gateways.group}`})
    return definitions.items && definitions.items.length > 0
}

export const GATEWAY_CONTROLLER: string = 'traefik.io/gateway-controller'

const itemsOf = async (path: string): Promise<KubeObject[]> => ((await orders().read(path)) as unknown as { items?: KubeObject[] }).items ?? []

/**
 * Make the Gateway of Traefik where there is none. It is asked of the API and not of the lists of the page, as Traefik may have made its
 * class a moment ago
 * @returns whether there is one now
 */
export async function ensureGateway({release, namespace}: HelmTarget): Promise<boolean> {
    const [classes, gateways] = await Promise.all([itemsOf(pathOfKind(KINDS.gatewayClasses)), itemsOf(pathOfKind(KINDS.gateways))])
    const mine: string[] = classes.filter(({spec}: KubeObject) => spec?.controllerName === GATEWAY_CONTROLLER).map(({metadata}: KubeObject) => metadata.name)
    if (!mine.length) return false
    if (gateways.some(({spec}: KubeObject) => mine.includes(spec?.gatewayClassName))) return true
    const [services, deployments] = await Promise.all([KINDS.services, KINDS.deployments].map((kind) => itemsOf(pathOfKind(kind, namespace))))
    const of = (all: KubeObject[]): KubeObject[] => all.filter(({metadata}: KubeObject) => metadata.annotations?.['meta.helm.sh/release-name'] === release)
    const web = doorsOf(of(services).find(({spec}: KubeObject) => spec?.type === 'LoadBalancer'), of(deployments)[0]).find(({name}) => name === 'web')
    await orders().manager!.make(KINDS.gateways, newGateway(mine[0], namespace, web?.inner ?? 8000))
    return true
}

/**
 * What belongs to one installation of a controller, by the label its chart gives to all of it
 */
export function useInstallation(namespace: string | undefined, instance: string | undefined): { service?: KubeObject, workloads: readonly KubeObject[], known: boolean } {
    const spec = namespace && instance ? {labelSelector: `${INSTANCE}=${instance}`} : undefined
    const services: ListState = useList(spec && {...spec, path: pathOfKind(KINDS.services, namespace)})
    const deployments: ListState = useList(spec && {...spec, path: pathOfKind(KINDS.deployments, namespace)})
    const daemons: ListState = useList(spec && {...spec, path: pathOfKind(KINDS.daemonSets, namespace)})
    return {
        service: services.items?.find((one: KubeObject) => one.spec?.type === 'LoadBalancer') ?? services.items?.[0],
        workloads: [...deployments.items ?? [], ...daemons.items ?? []], known: !spec || !!services.items && !!deployments.items && !!daemons.items
    }
}

/**
 * What runs all the time, of all namespaces, each with its kind. The page follows these lists anyway
 */
export function useRunning(): readonly KubeObject[] {
    const [deployments, stateful, daemons] = [useList({path: pathOfKind(KINDS.deployments)}), useList({path: pathOfKind(KINDS.statefulSets)}), useList({path: pathOfKind(KINDS.daemonSets)})]
    return useMemo(() => [[deployments, 'Deployment'] as const, [stateful, 'StatefulSet'] as const, [daemons, 'DaemonSet'] as const]
        .flatMap(([{items}, kind]) => (items ?? []).map((object: KubeObject) => ({...object, kind}))), [deployments.items, stateful.items, daemons.items]) // eslint-disable-line react-hooks/exhaustive-deps
}

const NONE: readonly KubeObject[] = []

/**
 * The items of a list, and none where the cluster has no such kind. undefined as long as it is not known
 */
const orNone = ({items, reason}: ListState): readonly KubeObject[] | undefined => items ?? (reason?.code === 'K8S_NotFound' ? NONE : undefined)

export const useGateways = (): readonly KubeObject[] | undefined => orNone(useList({path: pathOfKind(KINDS.gateways)}))

export const useGatewayClasses = (): readonly KubeObject[] | undefined => orNone(useList({path: pathOfKind(KINDS.gatewayClasses)}))

/**
 * The routes of every kind, of a namespace or of all, each with its kind: what comes in a list does not say it
 */
export function useRoutes(namespace?: string): readonly KubeObject[] | undefined {
    //Always the same five, in the same order
    const lists: (readonly KubeObject[] | undefined)[] = ROUTE_KINDS.map((kind: RouteKind) => orNone(useList({path: pathOfKind(ROUTES[kind], namespace)}))) // eslint-disable-line react-hooks/rules-of-hooks
    return useMemo(() => lists.every(Boolean) ? ROUTE_KINDS.flatMap((kind: RouteKind, i: number) => lists[i]!.map((route: KubeObject) => ({...route, kind}))) : undefined, lists) // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * The Gateway a new route of a namespace is for, where there is one that works and takes it. Without one, a new way in is an Ingress
 */
export function useUsualGateway(namespace: string, kind: RouteKind = 'HTTPRoute'): KubeObject | undefined {
    const gateways: readonly KubeObject[] | undefined = useGateways()
    const classes: readonly KubeObject[] | undefined = useGatewayClasses()
    return gateways?.find((one: KubeObject) => isOpen(one, classes) && allowsFrom(one, namespace, kind) && takesKind(one, kind, classes) !== false)
}

/**
 * The kinds of routes that can come to something here: some Gateway has a listener for them, or its controller says that it knows them, and
 * then a listener can be added. undefined as long as it is not known
 */
export function useRouteKinds(): readonly RouteKind[] | undefined {
    const gateways: readonly KubeObject[] | undefined = useGateways()
    const classes: readonly KubeObject[] | undefined = useGatewayClasses()
    return useMemo(() => gateways && classes && ROUTE_KINDS.filter((kind: RouteKind) => kind === 'HTTPRoute' || gateways.some((one: KubeObject) => takesKind(one, kind, classes)) || classes.some((one: KubeObject) => knows(one, kind))), [gateways, classes])
}

/**
 * Whether the controller of a class says of itself that it knows a kind of route. Not everyone does who knows it
 */
export const knows = ({status}: KubeObject, kind: RouteKind): boolean => ((status?.supportedFeatures ?? []) as { name: string }[]).some(({name}) => name === kind)

/**
 * The ports of Traefik, by the number it has for them itself
 */
export function useDoors(protocol?: string): readonly Door[] {
    const traefik: KubeObject | undefined = useIngressClasses()?.find(({spec}: KubeObject) => spec?.controller === TRAEFIK_CONTROLLER)
    const {service, workloads} = useInstallation(traefik && releaseOf(traefik)?.namespace, traefik?.metadata.labels?.[INSTANCE])
    const workload: KubeObject | undefined = workloads[0]
    return useMemo(() => doorsOf(service, workload, protocol), [service, workload, protocol])
}

/**
 * Whether a Gateway is one of Traefik, whose listeners have other ports than it is open at. All others take the ones of the listeners
 */
export const isOfTraefik = ({spec}: KubeObject, classes: readonly KubeObject[] | undefined): boolean => !!classes?.some(({metadata, spec: of}: KubeObject) => metadata.name === spec?.gatewayClassName && of?.controllerName === GATEWAY_CONTROLLER)

/**
 * The routes that go through the controller of a class of Ingresses: by the Gateways of its class of those. Only of Traefik it is known
 * which one that is
 * @returns without: it takes the Gateway API, but has no Gateway, as somebody has closed the page before it was made
 */
export function useRoutesOf({spec}: KubeObject): { routes: readonly KubeObject[], without: boolean } {
    const classes: readonly KubeObject[] | undefined = useGatewayClasses()
    const gateways: readonly KubeObject[] | undefined = useGateways()
    const routes: readonly KubeObject[] | undefined = useRoutes()
    return useMemo(() => {
        if (spec?.controller !== TRAEFIK_CONTROLLER) return {routes: NONE, without: false}
        const mine: string[] = (classes ?? []).filter((one: KubeObject) => one.spec?.controllerName === GATEWAY_CONTROLLER).map(({metadata}: KubeObject) => metadata.name)
        const ids: ReadonlySet<string> = new Set((gateways ?? []).filter((one: KubeObject) => mine.includes(one.spec?.gatewayClassName)).map(({metadata}: KubeObject) => `${metadata.namespace}/${metadata.name}`))
        const found: readonly KubeObject[] = (routes ?? []).filter(({metadata, spec: of}: KubeObject) => ((of?.parentRefs ?? []) as { name: string, namespace?: string }[]).some(({name, namespace = metadata.namespace}) => ids.has(`${namespace}/${name}`)))
        return {routes: found, without: !!mine.length && !!gateways && !ids.size}
    }, [spec?.controller, classes, gateways, routes])
}

/**
 * The ports of the nodes the ingress controller takes requests at, for the links to the applications
 */
export function useEntryPorts(): EntryPorts {
    const classes: readonly KubeObject[] | undefined = useIngressClasses()
    const services: ListState = useList({path: pathOfKind(KINDS.services), fieldSelector: 'spec.type=LoadBalancer'})
    return useMemo(() => entryPortsOf(classes, services.items), [classes, services.items])
}
