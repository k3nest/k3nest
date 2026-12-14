import {byName} from './kube.js'
import {SERVING_KINDS, workloadsIn} from './lists.js'
import {selects} from './entries.js'
import type {ClusterData, KubeObject, LayerSpec, Layout, WorkloadKind} from './types.js'

/**
 * The label that holds the layer of a workload. It stands on the workload itself only: a selector could not be changed
 * later, and a change of the pod template starts all pods again
 */
export const LAYER_LABEL: string = 'k3nest.dev/layer'

/**
 * The annotation with what people call a workload. A label could not hold Chinese, nor a space
 */
export const DESCRIPTION: string = 'k3nest.dev/description'

/**
 * The layers there are unless somebody has chosen others, from the people down to the data as on a drawing of the application,
 * then what stands beside it. task is where Jobs and CronJobs go, and other is none: it is where the rest stands, and never
 * written. cloud is for what stands for something outside the cluster, such as a tunnel
 */
export const LAYERS = ['web', 'gateway', 'service', 'middleware', 'persistence', 'monitoring', 'cloud', 'task', 'other'] as const

export type Layer = typeof LAYERS[number]

/**
 * Where somebody has written down other layers: a ConfigMap of this name, in the namespace they are for, or in LAYOUT_HOME for
 * all that have none of their own. Who may change what is in a namespace can change its layers
 */
export const LAYOUT_NAME: string = 'k3nest-layers'

export const LAYOUT_HOME: string = 'kube-system'

export const LAYOUT_KEY: string = 'layers.json'

const MOST_LAYERS: number = 40

/**
 * What a label can hold
 */
const ID: RegExp = /^[A-Za-z0-9]([\w.-]{0,61}[A-Za-z0-9])?$/

function specsOf(object: KubeObject | undefined): LayerSpec[] | undefined {
    let found: unknown
    try {
        found = (JSON.parse((object?.data as Record<string, string> | undefined)?.[LAYOUT_KEY] ?? '') as { layers?: unknown }).layers
    } catch {
        return undefined
    }
    if (!Array.isArray(found)) return undefined
    const specs: Map<string, LayerSpec> = new Map()
    for (const {id, name} of found.slice(0, MOST_LAYERS).map((each: unknown): Partial<Record<'id' | 'name', unknown>> => each && typeof each === 'object' ? each : {})) {
        if (typeof id !== 'string' || !ID.test(id) || id === 'other' || specs.has(id)) continue
        specs.set(id, {id: id, ...(typeof name === 'string' && name.trim() ? {name: name.trim().slice(0, 40)} : {})})
    }
    return specs.size ? [...specs.values()] : undefined
}

/**
 * The layers of a namespace: its own, those for all, or the ones everybody begins with. What cannot be read counts as not there
 * @param layouts the ConfigMaps called LAYOUT_NAME
 * @param namespace
 */
export function layoutOf(layouts: readonly KubeObject[] | undefined, namespace: string): Layout {
    const at = (name: string): KubeObject | undefined => layouts?.find(({metadata}: KubeObject): boolean => metadata.name === LAYOUT_NAME && metadata.namespace === name)
    const [own, common]: (KubeObject | undefined)[] = [at(namespace), at(LAYOUT_HOME)]
    const versions: Pick<Layout, 'own' | 'common'> = {...(own ? {own: own.metadata.resourceVersion ?? ''} : {}), ...(common ? {common: common.metadata.resourceVersion ?? ''} : {})}
    const [mine, all]: (LayerSpec[] | undefined)[] = [specsOf(own), specsOf(common)]
    if (mine) return {layers: mine, from: 'namespace', ...versions}
    if (all) return {layers: all, from: 'cluster', ...versions}
    return {layers: LAYERS.filter((id: Layer): boolean => id !== 'other').map((id: Layer): LayerSpec => ({id: id})), from: 'default', ...versions}
}

/**
 * The label of Kuboard is read, so that what was made for it keeps its place, and never written
 */
const KUBOARD_LABELS: string[] = ['k8s.kuboard.cn/layer', 'k8s.eip.work/layer']

const KUBOARD_LAYERS: Record<string, Layer> = {
    web: 'web', gateway: 'gateway', svc: 'service', db: 'persistence', monitor: 'monitoring',
    //There it is the name for middleware
    cloud: 'middleware'
}

/**
 * The layer a workload was given. One that is none of LAYERS is told as it is
 * @param object
 */
export function layerOf(object: KubeObject): string | undefined {
    const labels: Record<string, string> = object.metadata.labels ?? {}
    if (labels[LAYER_LABEL]) return labels[LAYER_LABEL]
    const kuboard: string | undefined = KUBOARD_LABELS.map((label: string): string => labels[label]).find(Boolean)
    return kuboard === undefined || kuboard === 'default' ? undefined : KUBOARD_LAYERS[kuboard] ?? kuboard
}

/**
 * The application a workload is part of, as Helm charts and others tell it
 * @param object
 */
export function applicationOf(object: KubeObject): string | undefined {
    const {labels, annotations} = object.metadata
    return labels?.['app.kubernetes.io/part-of'] ?? labels?.['app.kubernetes.io/instance'] ?? annotations?.['meta.helm.sh/release-name']
}

/**
 * What an image is for, by the words in its name, without registry, owner and tag
 */
const IMAGES: [Layer, string[]][] = [
    ['monitoring', [
        'prometheus', 'grafana', 'alertmanager', 'exporter', 'loki', 'promtail', 'alloy', 'fluentd', 'fluent', 'jaeger', 'tempo', 'zipkin',
        'skywalking', 'kuma', 'metrics', 'opentelemetry', 'victoria', 'telegraf', 'vector'
    ]],
    ['cloud', ['cloudflared', 'tailscale', 'frpc', 'ngrok', 'inlets']],
    ['gateway', ['traefik', 'haproxy', 'envoy', 'kong', 'apisix', 'caddy', 'ingress', 'openresty', 'gateway']],
    ['middleware', [
        'redis', 'valkey', 'memcached', 'keydb', 'dragonfly', 'rabbitmq', 'kafka', 'rocketmq', 'activemq', 'nats', 'pulsar', 'emqx',
        'mosquitto', 'nacos', 'consul', 'zookeeper', 'etcd', 'eureka', 'sentinel', 'seata', 'temporal'
    ]],
    ['persistence', [
        'mysql', 'mariadb', 'percona', 'postgres', 'postgresql', 'timescaledb', 'pgvector', 'mongo', 'mongodb', 'clickhouse', 'influxdb',
        'cassandra', 'couchdb', 'elasticsearch', 'opensearch', 'meilisearch', 'minio', 'tidb', 'cockroach', 'neo4j'
    ]]
]

function knownLayerOf(image: string): Layer | undefined {
    const name: string = image.split('@')[0].split('/').pop()!.replace(/:.*$/, '')
    const words: string[] = name.toLowerCase().split(/[-_.]/)
    return IMAGES.find(([, known]: [Layer, string[]]): boolean => words.some((word: string): boolean => known.includes(word)))?.[0]
}

/**
 * Where a workload stands that was given no layer, and why. It is a guess, and shown as one, until a person accepts it and the
 * label is written
 */
export interface LayerGuess {
    kind: WorkloadKind
    namespace: string
    name: string
    layer: Layer
    /**
     * image: the image is a known one. name: the name says so. ingress: an Ingress leads to it. storage: a StatefulSet that
     * keeps data. everyNode: a DaemonSet. otherwise: none of these
     */
    because: 'image' | 'name' | 'ingress' | 'storage' | 'everyNode' | 'otherwise'
}

/**
 * Guess a layer for each workload of a namespace that has none. Jobs and CronJobs are left out: they have a place of their own
 * @param data Services and Ingresses make the guesses better
 * @param namespace
 */
export function guessLayers(data: ClusterData, namespace: string): LayerGuess[] {
    const open: Set<string> = new Set()
    for (const ingress of data.ingresses ?? []) {
        if (ingress.metadata.namespace !== namespace) continue
        const backends: ({ service?: { name: string } } | undefined)[] = [ingress.spec?.defaultBackend]
        for (const rule of ingress.spec?.rules ?? []) for (const path of rule.http?.paths ?? []) backends.push(path.backend)
        for (const backend of backends) if (backend?.service) open.add(backend.service.name)
    }
    const services: KubeObject[] = (data.services ?? [])
        .filter(({metadata}: KubeObject): boolean => metadata.namespace === namespace && open.has(metadata.name))
    const guesses: LayerGuess[] = []
    for (const {kind, object} of workloadsIn(data, namespace)) {
        if (!SERVING_KINDS.includes(kind) || layerOf(object)) continue
        const name: string = object.metadata.name
        const guess = (layer: Layer, reason: LayerGuess['because']): number =>
            guesses.push({kind: kind, namespace: namespace, name: name, layer: layer, because: reason})
        const known: Layer | undefined = knownLayerOf(object.spec?.template?.spec?.containers?.[0]?.image ?? '')
        if (known) guess(known, 'image')
        else if (/(^|-)(gateway|gw)(-|$)/.test(name)) guess('gateway', 'name')
        else if (services.some((service: KubeObject): boolean => selects(service, object.spec?.template?.metadata?.labels))) guess('web', 'ingress')
        else if (kind === 'StatefulSet' && object.spec?.volumeClaimTemplates?.length) guess('persistence', 'storage')
        else if (kind === 'DaemonSet') guess('monitoring', 'everyNode')
        else guess('service', 'otherwise')
    }
    return guesses.sort((a: LayerGuess, b: LayerGuess): number => byName(a.name, b.name) || byName(a.kind, b.kind))
}
