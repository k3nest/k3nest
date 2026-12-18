import type {ClusterData, KubeObject} from 'shared/health'
import {ApiError} from '../api/http'
import {KINDS, kindOfKey, type Kind, type TableColumn, type TableRow} from '../data/kinds'
import type {Followed, ListSpec, ListState} from '../data/list'
import {testOf} from './selector'

type Cell = (object: KubeObject) => string | number

interface Shown {
    kind: Kind
    from: (data: ClusterData) => KubeObject[]
    cells: Record<string, Cell>
}

const core = (resource: string, kind: string, namespaced: boolean): Kind => ({group: '', version: 'v1', resource, kind, namespaced})

const ports: Cell = ({spec}: KubeObject) => (spec?.ports ?? []).map(({port, nodePort, protocol}: { port: number, nodePort?: number, protocol?: string }) => `${port}${nodePort ? `:${nodePort}` : ''}/${protocol ?? 'TCP'}`).join(',')

const ready: Cell = ({spec, status}: KubeObject) => `${status?.readyReplicas ?? 0}/${spec?.replicas ?? 1}`

const tag: Cell = ({spec}: KubeObject) => (spec?.template?.spec?.containers ?? []).map(({image}: { image: string }) => image).join(',')

/**
 * Made up beside the sample, which has only what the health of things is judged by
 */
const CONFIG: readonly [name: string, data: Record<string, string>, labels?: Record<string, string>][] = [
    ['web-config', {'app.conf': 'workers = 4\nkeepalive = 65\nlog_level = "info"\n', 'features.json': '{\n  "newCheckout": true,\n  "recommendations": false\n}\n'}, {app: 'web', 'app.kubernetes.io/part-of': 'storefront'}],
    ['gateway-routes', {'routes.yaml': 'routes:\n  - host: api.shop.example\n    to: api-gateway\n  - host: shop.example\n    to: web\n'}, {app: 'api-gateway', 'app.kubernetes.io/part-of': 'storefront', 'app.kubernetes.io/managed-by': 'Helm', team: 'platform'}],
    ['kube-root-ca.crt', {'ca.crt': '-----BEGIN CERTIFICATE-----\nMIIB…\n-----END CERTIFICATE-----\n'}]
]

const SECRETS: readonly [name: string, type: string, data: Record<string, string>][] = [
    ['postgres', 'Opaque', {username: 'shop', password: 'an example, not a password'}],
    ['registry', 'kubernetes.io/dockerconfigjson', {'.dockerconfigjson': '{"auths": {"registry.shop.example": {}}}'}],
    ['shop-example-tls', 'kubernetes.io/tls', {'tls.crt': '-----BEGIN CERTIFICATE-----…', 'tls.key': 'an example, not a key'}]
]

/**
 * The kind an operator for databases has added
 */
const CLUSTERS: object = {
    apiVersion: 'apiextensions.k8s.io/v1',
    metadata: {name: 'clusters.postgresql.cnpg.io'},
    spec: {
        group: 'postgresql.cnpg.io', scope: 'Namespaced', names: {kind: 'Cluster', plural: 'clusters', singular: 'cluster', listKind: 'ClusterList'},
        versions: [{name: 'v1', served: true, storage: true, schema: {openAPIV3Schema: {type: 'object', required: ['spec'], properties: {spec: {type: 'object', required: ['instances'], properties: {instances: {type: 'integer', default: 1, minimum: 1}, imageName: {type: 'string'}, storage: {type: 'object', properties: {size: {type: 'string'}, storageClass: {type: 'string'}}}}}}}}}]
    }
}

/**
 * That the API has the Gateway API
 */
const GATEWAY_API: object = {apiVersion: 'apiextensions.k8s.io/v1', metadata: {name: 'gateways.gateway.networking.k8s.io'}, spec: {group: 'gateway.networking.k8s.io', scope: 'Namespaced', names: {kind: 'Gateway', plural: 'gateways'}, versions: [{name: 'v1', served: true, storage: true}]}}

const made = (data: ClusterData, kind: string, all: object[]): KubeObject[] => {
    const created: string = data.namespaces?.[0]?.metadata.creationTimestamp ?? ''
    return all.map((object: object) => ({apiVersion: 'v1', kind, ...object, metadata: {...(object as KubeObject).metadata, namespace: 'shop', creationTimestamp: created}}))
}

const SHOWN: readonly Shown[] = [
    {kind: KINDS.deployments, from: (data) => data.deployments ?? [], cells: {Ready: ready, 'Up-to-date': ({status}) => status?.updatedReplicas ?? 0, Available: ({status}) => status?.availableReplicas ?? 0, Images: tag}},
    {kind: KINDS.statefulSets, from: (data) => data.statefulSets ?? [], cells: {Ready: ready, Images: tag}},
    {kind: KINDS.daemonSets, from: (data) => data.daemonSets ?? [], cells: {Desired: ({status}) => status?.desiredNumberScheduled ?? 0, Ready: ({status}) => status?.numberReady ?? 0, Images: tag}},
    {kind: KINDS.cronJobs, from: (data) => data.cronJobs ?? [], cells: {Schedule: ({spec}) => spec?.schedule ?? '', Suspend: ({spec}) => String(!!spec?.suspend)}},
    {kind: KINDS.jobs, from: (data) => data.jobs ?? [], cells: {Completions: ({spec, status}) => `${status?.succeeded ?? 0}/${spec?.completions ?? 1}`}},
    {kind: KINDS.pods, from: (data) => data.pods ?? [], cells: {Status: ({status}) => status?.phase ?? '', Node: ({spec}) => spec?.nodeName ?? ''}},
    {kind: KINDS.services, from: (data) => data.services ?? [], cells: {Type: ({spec}) => spec?.type ?? 'ClusterIP', 'Cluster-IP': ({spec}) => spec?.clusterIP ?? '', 'Port(s)': ports}},
    {kind: KINDS.ingresses, from: (data) => data.ingresses ?? [], cells: {Class: ({spec}) => spec?.ingressClassName ?? '', Hosts: ({spec}) => (spec?.rules ?? []).map(({host}: { host?: string }) => host ?? '*').join(',')}},
    {kind: KINDS.claims, from: (data) => data.claims ?? [], cells: {Status: ({status}) => status?.phase ?? '', Capacity: ({status}) => status?.capacity?.storage ?? '', StorageClass: ({spec}) => spec?.storageClassName ?? ''}},
    {kind: KINDS.configMaps, from: (data) => made(data, 'ConfigMap', CONFIG.map(([name, values, labels]) => ({metadata: {name, ...labels ? {labels} : {}}, data: values}))), cells: {Data: ({data}) => Object.keys(data ?? {}).length}},
    {kind: KINDS.secrets, from: (data) => made(data, 'Secret', SECRETS.map(([name, type, values]) => ({metadata: {name}, type, data: Object.fromEntries(Object.entries(values).map(([key, value]) => [key, btoa(value.replace('…', '...'))]))}))), cells: {Type: ({type}) => type, Data: ({data}) => Object.keys(data ?? {}).length}},
    {kind: KINDS.storageClasses, from: (data) => [{apiVersion: 'storage.k8s.io/v1', kind: 'StorageClass', metadata: {name: 'local-path', creationTimestamp: data.namespaces?.[0]?.metadata.creationTimestamp}, provisioner: 'rancher.io/local-path', reclaimPolicy: 'Delete', volumeBindingMode: 'WaitForFirstConsumer'}],
        cells: {Provisioner: ({provisioner}) => provisioner, ReclaimPolicy: ({reclaimPolicy}) => reclaimPolicy}},
    {kind: KINDS.volumes, from: () => [], cells: {}},
    {kind: KINDS.csiDrivers, from: () => [], cells: {}},
    {kind: KINDS.volumeSnapshots, from: () => [], cells: {}},
    {kind: KINDS.volumeSnapshotClasses, from: () => [], cells: {}},
    {kind: KINDS.definitions, from: (data) => made(data, 'CustomResourceDefinition', [CLUSTERS, GATEWAY_API]).map(({metadata: {namespace, ...metadata}, ...object}: KubeObject) => (void namespace, {...object, metadata})), cells: {}},
    {kind: {group: 'postgresql.cnpg.io', version: 'v1', resource: 'clusters', kind: 'Cluster', namespaced: true}, from: (data) => data.owners ?? [], cells: {Instances: ({spec}) => spec?.instances ?? 0, Ready: ({status}) => status?.readyInstances ?? 0, Status: ({status}) => status?.phase ?? '', Primary: ({status}) => status?.currentPrimary ?? ''}},
    {kind: KINDS.ingressClasses, from: (data) => data.classes ?? [], cells: {Controller: ({spec}) => spec?.controller ?? ''}},
    {kind: KINDS.policies, from: () => [], cells: {}},
    {kind: KINDS.middlewares, from: (data) => data.redirectors ?? [], cells: {}},
    {kind: KINDS.gatewayClasses, from: (data) => data.gatewayClasses ?? [], cells: {Controller: ({spec}) => spec?.controllerName ?? ''}},
    {kind: KINDS.routes, from: (data) => data.routes ?? [], cells: {Hostnames: ({spec}) => (spec?.hostnames ?? []).join(',')}},
    {kind: KINDS.grpcRoutes, from: (data) => data.grpcRoutes ?? [], cells: {Hostnames: ({spec}) => (spec?.hostnames ?? []).join(',')}},
    {kind: KINDS.tlsRoutes, from: (data) => data.tlsRoutes ?? [], cells: {Hostnames: ({spec}) => (spec?.hostnames ?? []).join(',')}},
    {kind: KINDS.tcpRoutes, from: (data) => data.tcpRoutes ?? [], cells: {}},
    {kind: KINDS.udpRoutes, from: (data) => data.udpRoutes ?? [], cells: {}},
    {kind: KINDS.gateways, from: (data) => data.gateways ?? [], cells: {Class: ({spec}) => spec?.gatewayClassName ?? ''}},
    {kind: KINDS.grants, from: () => [], cells: {}},
    {kind: core('events', 'Event', true), from: (data) => data.warnings ?? [], cells: {Type: ({type}) => type ?? 'Warning', Reason: ({reason}) => reason ?? '', Message: ({message}) => message ?? ''}},
    {kind: core('resourcequotas', 'ResourceQuota', true), from: (data) => data.quotas ?? [], cells: {}},
    {kind: core('namespaces', 'Namespace', false), from: (data) => data.namespaces ?? [], cells: {Status: ({status}) => status?.phase ?? 'Active'}},
    {kind: core('nodes', 'Node', false), from: (data) => data.nodes ?? [], cells: {Version: ({status}) => status?.nodeInfo?.kubeletVersion ?? ''}}
]

/**
 * What is behind each Service, from the pods it selects
 */
const slicesIn = ({services = [], pods = []}: ClusterData): KubeObject[] => services.flatMap(({metadata, spec}: KubeObject): KubeObject[] => {
    const wanted: [string, string][] = Object.entries((spec?.selector ?? {}) as Record<string, string>)
    if (!wanted.length) return []
    const mine: KubeObject[] = pods.filter((pod: KubeObject) => pod.metadata.namespace === metadata.namespace && pod.status?.phase === 'Running' && wanted.every(([name, value]) => pod.metadata.labels?.[name] === value))
    return [{
        metadata: {name: `${metadata.name}-demo`, namespace: metadata.namespace, uid: `slice-${metadata.name}`, labels: {'kubernetes.io/service-name': metadata.name}},
        endpoints: mine.map((pod: KubeObject) => ({addresses: [pod.status?.podIP ?? ''], nodeName: pod.spec?.nodeName, targetRef: {kind: 'Pod', name: pod.metadata.name}, conditions: {ready: (pod.status?.conditions ?? []).some(({type, status}: { type: string, status: string }) => type === 'Ready' && status === 'True')}}))
    } as unknown as KubeObject]
})

/**
 * What the pages read beside the kinds one can look through
 */
const BESIDE: readonly Shown[] = [
    {kind: KINDS.slices, from: slicesIn, cells: {}},
    {kind: {group: 'metrics.k8s.io', version: 'v1beta1', resource: 'pods', kind: 'PodMetrics', namespaced: true}, from: (data) => data.podMetrics ?? [], cells: {}},
    {kind: {group: 'helm.cattle.io', version: 'v1', resource: 'helmcharts', kind: 'HelmChart', namespaced: true}, from: () => [{metadata: {name: 'traefik', namespace: 'kube-system'}}] as KubeObject[], cells: {}},
    {kind: {group: 'autoscaling', version: 'v2', resource: 'horizontalpodautoscalers', kind: 'HorizontalPodAutoscaler', namespaced: true}, from: () => [], cells: {}}
]

export const DEMO_KINDS: Kind[] = SHOWN.map(({kind}: Shown) => kind)

/**
 * The parts of a path of the API: what of which kind, where
 */
function partsOf(path: string): { shown: Shown, namespace?: string, name?: string } {
    const [, root, ...rest] = path.split('/').map(decodeURIComponent)
    const group: string = root === 'apis' ? rest.shift()! : ''
    const version: string = rest.shift()!
    const namespace: string | undefined = rest[0] === 'namespaces' && rest.length > 2 ? rest.splice(0, 2)[1] : undefined
    const [resource, name] = rest
    const wanted = kindOfKey([group, version, resource].filter(Boolean).join('/'))
    const shown: Shown | undefined = [...SHOWN, ...BESIDE].find(({kind}: Shown) => kind.group === wanted?.group && kind.resource === wanted.resource)
    if (!shown) throw new ApiError({code: 'K8S_NotFound', params: {name: resource}}, 404)
    return {shown, namespace, name}
}

const whole = ({kind}: Shown, object: KubeObject): KubeObject => ({apiVersion: kind.group ? `${kind.group}/${kind.version}` : kind.version, kind: kind.kind, ...object})

/**
 * The fields the API can select by, beside the name and the namespace
 */
const FIELDS: Record<string, readonly string[]> = {
    pods: ['spec.nodeName', 'spec.restartPolicy', 'spec.serviceAccountName', 'status.phase', 'status.podIP'], jobs: ['status.successful'], secrets: ['type'], services: ['spec.clusterIP', 'spec.type'], nodes: ['spec.unschedulable'], namespaces: ['status.phase'],
    events: ['involvedObject.kind', 'involvedObject.namespace', 'involvedObject.name', 'involvedObject.uid', 'reason', 'type']
}

/**
 * Whether an object fits a question. undefined: the question is none the API would take
 */
function testFor({kind}: Shown, {fieldSelector = '', labelSelector = ''}: ListSpec): ((object: KubeObject) => boolean) | string {
    const labels = testOf(labelSelector)
    if (!labels) return `unable to parse requirement: ${labelSelector}`
    const terms: [path: string, not: boolean, value: string][] = fieldSelector.split(',').filter(Boolean).map((term: string) => [term.split(/!?==?/)[0].trim(), term.includes('!='), term.split(/!?==?/)[1]?.trim() ?? ''])
    const unknown = terms.find(([path]) => !['metadata.name', 'metadata.namespace', ...FIELDS[kind.resource] ?? []].includes(path))
    if (unknown) return `field label not supported: ${unknown[0]}`
    const at = (object: KubeObject, path: string): unknown => path.split('.').reduce((value: unknown, name: string) => (value as Record<string, unknown> | undefined)?.[name], object)
    return (object: KubeObject) => labels(object.metadata.labels ?? {}) && terms.every(([path, not, value]) => (String(at(object, path) ?? '') === value) !== not)
}

export function listIn(data: (namespace: string | undefined) => ClusterData, spec: ListSpec, subscribe: Followed['subscribe']): Followed {
    const {shown, namespace} = partsOf(spec.path)
    const fits = testFor(shown, spec)
    const refused: ListState | undefined = typeof fits === 'string' ? {reason: {code: 'K8S_BadRequest', raw: fits}} : undefined
    return {
        get state(): ListState {
            if (typeof fits === 'string') return refused!
            const objects: KubeObject[] = shown.from(data(namespace)).filter((object: KubeObject) => (!namespace || object.metadata.namespace === namespace) && fits(object))
            if (!spec.table) return {items: objects.map((object: KubeObject) => whole(shown, object))}
            const columns: TableColumn[] = ['Name', ...Object.keys(shown.cells), 'Age'].map((name: string) => ({name, type: 'string', format: name === 'Name' ? 'name' : ''}))
            return {columns, items: objects.map((object: KubeObject): TableRow => ({metadata: object.metadata, cells: [object.metadata.name, ...Object.values(shown.cells).map((cell: Cell) => cell(object)), '']}))}
        },
        subscribe,
        hold: () => () => undefined
    }
}

export function objectIn(data: (namespace: string | undefined) => ClusterData, path: string): KubeObject {
    const {shown, namespace, name} = partsOf(path)
    const found: KubeObject | undefined = shown.from(data(namespace)).find(({metadata}: KubeObject) => metadata.name === name && (!namespace || metadata.namespace === namespace))
    if (!found) throw new ApiError({code: 'K8S_NotFound', params: {name: name ?? ''}}, 404)
    return whole(shown, found)
}
