import {byName} from './kube.js'
import {SERVING_KINDS, workloadsIn} from './lists.js'
import {selects} from './entries.js'
import type {ClusterData, KubeObject, WorkloadKind} from './types.js'

/**
 * The label that holds the layer of a workload. It stands on the workload itself only: a selector could not be changed
 * later, and a change of the pod template starts all pods again
 */
export const LAYER_LABEL: string = 'k3nest.dev/layer'

/**
 * The layers, in the order of the page. task is where Jobs and CronJobs without a label go, and other where the rest goes:
 * both are never written. cloud is for what stands for something outside the cluster, such as a tunnel
 */
export const LAYERS = ['gateway', 'web', 'service', 'middleware', 'persistence', 'monitoring', 'cloud', 'task', 'other'] as const

export type Layer = typeof LAYERS[number]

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
 * A layer that is offered for a workload that has none, and why. It is a guess: it is shown as one, and is no part of the
 * overview until a person accepts it and the label is written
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
