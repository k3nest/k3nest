import type {KubeObject, RouteKind} from 'shared/health'

/**
 * A kind of object the API of the cluster has
 */
export interface Kind {
    group: string
    version: string
    /**
     * The name in the path: deployments
     */
    resource: string
    kind: string
    namespaced: boolean
}

/**
 * A kind in an address of the UI: v1/pods, apps/v1/deployments
 */
export const keyOfKind = ({group, version, resource}: Pick<Kind, 'group' | 'version' | 'resource'>): string => [group, version, resource].filter(Boolean).join('/')

/**
 * Where the objects of a kind are in the API: all of them, those of a namespace, or one
 */
export function pathOfKind({group, version, resource, namespaced}: Omit<Kind, 'kind'>, namespace?: string, name?: string): string {
    const place: string = namespaced && namespace ? `/namespaces/${encodeURIComponent(namespace)}` : ''
    return `${group ? `/apis/${group}` : '/api'}/${version}${place}/${resource}${name === undefined ? '' : `/${encodeURIComponent(name)}`}`
}

const kind = (group: string, version: string, resource: string, name: string, namespaced: boolean = true): Kind => ({group, version, resource, kind: name, namespaced})

/**
 * The kinds that have a place of their own in the navigation. All others are asked for
 */
export const KINDS = {
    services: kind('', 'v1', 'services', 'Service'),
    ingresses: kind('networking.k8s.io', 'v1', 'ingresses', 'Ingress'),
    ingressClasses: kind('networking.k8s.io', 'v1', 'ingressclasses', 'IngressClass', false),
    slices: kind('discovery.k8s.io', 'v1', 'endpointslices', 'EndpointSlice'),
    policies: kind('networking.k8s.io', 'v1', 'networkpolicies', 'NetworkPolicy'),
    gatewayClasses: kind('gateway.networking.k8s.io', 'v1', 'gatewayclasses', 'GatewayClass', false),
    gateways: kind('gateway.networking.k8s.io', 'v1', 'gateways', 'Gateway'),
    routes: kind('gateway.networking.k8s.io', 'v1', 'httproutes', 'HTTPRoute'),
    grpcRoutes: kind('gateway.networking.k8s.io', 'v1', 'grpcroutes', 'GRPCRoute'),
    tlsRoutes: kind('gateway.networking.k8s.io', 'v1', 'tlsroutes', 'TLSRoute'),
    tcpRoutes: kind('gateway.networking.k8s.io', 'v1', 'tcproutes', 'TCPRoute'),
    udpRoutes: kind('gateway.networking.k8s.io', 'v1', 'udproutes', 'UDPRoute'),
    middlewares: kind('traefik.io', 'v1alpha1', 'middlewares', 'Middleware'),
    grants: kind('gateway.networking.k8s.io', 'v1beta1', 'referencegrants', 'ReferenceGrant'),
    scalers: kind('autoscaling', 'v2', 'horizontalpodautoscalers', 'HorizontalPodAutoscaler'),
    configMaps: kind('', 'v1', 'configmaps', 'ConfigMap'),
    secrets: kind('', 'v1', 'secrets', 'Secret'),
    claims: kind('', 'v1', 'persistentvolumeclaims', 'PersistentVolumeClaim'),
    volumes: kind('', 'v1', 'persistentvolumes', 'PersistentVolume', false),
    csiDrivers: kind('storage.k8s.io', 'v1', 'csidrivers', 'CSIDriver', false),
    volumeSnapshots: kind('snapshot.storage.k8s.io', 'v1', 'volumesnapshots', 'VolumeSnapshot', true),
    volumeSnapshotClasses: kind('snapshot.storage.k8s.io', 'v1', 'volumesnapshotclasses', 'VolumeSnapshotClass', false),
    storageClasses: kind('storage.k8s.io', 'v1', 'storageclasses', 'StorageClass', false),
    definitions: kind('apiextensions.k8s.io', 'v1', 'customresourcedefinitions', 'CustomResourceDefinition', false),
    namespaces: kind('', 'v1', 'namespaces', 'Namespace', false),
    pods: kind('', 'v1', 'pods', 'Pod'),
    deployments: kind('apps', 'v1', 'deployments', 'Deployment'),
    statefulSets: kind('apps', 'v1', 'statefulsets', 'StatefulSet'),
    daemonSets: kind('apps', 'v1', 'daemonsets', 'DaemonSet'),
    cronJobs: kind('batch', 'v1', 'cronjobs', 'CronJob'),
    jobs: kind('batch', 'v1', 'jobs', 'Job')
} as const

/**
 * The routes of the Gateway API: they stand in one list
 */
export const ROUTES: Readonly<Record<RouteKind, Kind>> = {HTTPRoute: KINDS.routes, GRPCRoute: KINDS.grpcRoutes, TLSRoute: KINDS.tlsRoutes, TCPRoute: KINDS.tcpRoutes, UDPRoute: KINDS.udpRoutes}

/**
 * The kind of route an address names, if it is one
 */
export const routeKindOf = (key: string): RouteKind | undefined => (Object.keys(ROUTES) as RouteKind[]).find((kind: RouteKind) => keyOfKind(ROUTES[kind]) === key)

/**
 * Read a kind out of an address. Whether it is one of a namespace is known of the common ones only
 */
export function kindOfKey(key: string): Omit<Kind, 'kind' | 'namespaced'> | undefined {
    const parts: string[] = key.split('/')
    if (parts.length === 2) return {group: '', version: parts[0], resource: parts[1]}
    return parts.length === 3 ? {group: parts[0], version: parts[1], resource: parts[2]} : undefined
}

/**
 * The groups Kubernetes itself has. All others come from somebody who added them to the cluster, and what is in those may look
 * after pods
 */
const OWN: ReadonlySet<string> = new Set([
    '', 'admissionregistration.k8s.io', 'apiextensions.k8s.io', 'apiregistration.k8s.io', 'apps', 'authentication.k8s.io', 'authorization.k8s.io', 'autoscaling', 'batch', 'certificates.k8s.io', 'coordination.k8s.io',
    'discovery.k8s.io', 'events.k8s.io', 'flowcontrol.apiserver.k8s.io', 'metrics.k8s.io', 'networking.k8s.io', 'node.k8s.io', 'policy', 'rbac.authorization.k8s.io', 'resource.k8s.io', 'scheduling.k8s.io', 'storage.k8s.io',
    'storagemigration.k8s.io',
    //Not of Kubernetes itself, but its own work, and shown with the claims: the add-on Volume snapshots
    'snapshot.storage.k8s.io'
])

/**
 * Of a group somebody added, but with pages of their own here
 */
const AT_HOME: ReadonlySet<string> = new Set([KINDS.gatewayClasses, KINDS.gateways, ...Object.values(ROUTES)].map(({group, resource}: Kind) => `${group}/${resource}`))

export const isCustom = (kind: Pick<Kind, 'group' | 'resource'> | undefined): boolean => !!kind && !OWN.has(kind.group) && !AT_HOME.has(`${kind.group}/${kind.resource}`)

export const isSecrets = ({group, resource}: Pick<Kind, 'group' | 'resource'>): boolean => !group && resource === 'secrets'

interface Discovered {
    items?: { metadata?: { name?: string }, versions?: { version: string, resources?: { resource: string, responseKind?: { kind?: string }, scope?: string, verbs?: string[] }[] }[] }[]
}

/**
 * The kinds in an answer to the discovery of all groups at once. Of each group the version it prefers, which is the first
 */
export function kindsOfDiscovery({items = []}: Discovered): Kind[] {
    return items.flatMap(({metadata, versions = []}) => {
        const seen: Set<string> = new Set()
        return versions.flatMap(({version, resources = []}) => resources.flatMap(({resource, responseKind, scope, verbs}): Kind[] => {
            if (seen.has(resource) || !verbs?.includes('list') || !responseKind?.kind) return []
            seen.add(resource)
            return [{group: metadata?.name ?? '', version, resource, kind: responseKind.kind, namespaced: scope === 'Namespaced'}]
        }))
    })
}

/**
 * The kinds in an answer to the discovery of one version of one group
 */
export function kindsOfVersion(group: string, version: string, {resources = []}: { resources?: { name: string, kind: string, namespaced: boolean, verbs?: string[] }[] }): Kind[] {
    return resources.filter(({name, verbs}) => !name.includes('/') && verbs?.includes('list')).map(({name, kind, namespaced}) => ({group, version, resource: name, kind, namespaced}))
}

/**
 * A row of a table as the API makes it, kept like an object
 */
export interface TableRow extends KubeObject {
    cells: unknown[]
}

export interface TableColumn {
    name: string
    type: string
    format?: string
    description?: string
    /**
     * 0: for everybody. More: only where there is room
     */
    priority?: number
}
