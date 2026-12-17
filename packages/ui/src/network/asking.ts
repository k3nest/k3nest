import {useMemo} from 'react'
import type {NodeView} from 'shared'
import {allowsFrom, isOpen, type KubeObject} from 'shared/health'
import {useOutside} from '../api/session'
import {KINDS, pathOfKind} from '../data/kinds'
import type {ListState} from '../data/list'
import {orders, useList, useNodes} from '../data/store'
import type {HelmTarget} from '../helm/model'
import type {EntryPorts} from '../lib/entry'
import {doorsOf, entryPortsOf, INSTANCE, newGateway, TRAEFIK_CONTROLLER} from './traefik'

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

const NONE: readonly KubeObject[] = []

/**
 * The items of a list, and none where the cluster has no such kind. undefined as long as it is not known
 */
const orNone = ({items, reason}: ListState): readonly KubeObject[] | undefined => items ?? (reason?.code === 'K8S_NotFound' ? NONE : undefined)

export const useGateways = (): readonly KubeObject[] | undefined => orNone(useList({path: pathOfKind(KINDS.gateways)}))

export const useGatewayClasses = (): readonly KubeObject[] | undefined => orNone(useList({path: pathOfKind(KINDS.gatewayClasses)}))

/**
 * The HTTPRoutes of a namespace, or of all
 */
export const useRoutes = (namespace?: string): readonly KubeObject[] | undefined => orNone(useList({path: pathOfKind(KINDS.routes, namespace)}))

/**
 * The Gateway a new route of a namespace is for, where there is one that works and takes it. Without one, a new way in is an Ingress
 */
export function useUsualGateway(namespace: string): KubeObject | undefined {
    const gateways: readonly KubeObject[] | undefined = useGateways()
    const classes: readonly KubeObject[] | undefined = useGatewayClasses()
    return gateways?.find((one: KubeObject) => isOpen(one, classes) && allowsFrom(one, namespace))
}

/**
 * The HTTPRoutes that go through the controller of a class of Ingresses: by the Gateways of its class of those. Only of Traefik it is known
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
