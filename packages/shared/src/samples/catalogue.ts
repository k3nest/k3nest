import type {WorkloadKind} from '../health/index.js'
import {chanceOf, codeOf} from './objects.js'

/**
 * What a workload of the sample is like
 */
export interface Plan {
    kind: WorkloadKind
    namespace: string
    name: string
    /**
     * With its tag or digest
     */
    image: string
    replicas: number
    /**
     * Some have none, as nobody has put them anywhere yet
     */
    layer?: string
    application?: string
    /**
     * What people call it
     */
    description?: string
    /**
     * The port it listens on. One without has no Service
     */
    port?: number
    service?: 'ClusterIP' | 'Headless' | 'LoadBalancer' | 'NodePort'
    /**
     * Host names and paths that lead to it from outside
     */
    entries?: { host: string, path?: string, tls?: boolean }[]
    /**
     * The size of the volume it keeps its data on
     */
    claim?: string
    /**
     * The memory limit, in MiB
     */
    memory: number
    /**
     * More containers: one that runs beside it, and one that prepares it
     */
    sidecar?: string
    init?: string
    schedule?: string
    timeZone?: string
    command?: string[]
    strategy?: 'Recreate'
    nodeSelector?: Record<string, string>
    /**
     * How many minutes ago it was last rolled out, or a Job was made
     */
    changed: number
    /**
     * How many days it has been there
     */
    age: number
    /**
     * How often it was rolled out
     */
    revision: number
}

type More = Partial<Omit<Plan, 'kind' | 'namespace' | 'name' | 'image'>>

const REGISTRY: string = 'registry.shop.example'

const HOST: string = 'shop.example'

function plan(kind: WorkloadKind, namespace: string, name: string, image: string, more: More): Plan {
    const chance: number = chanceOf(`${namespace}/${name}`)
    const age: number = more.age ?? 20 + Math.floor(chance * 400)
    return {
        kind: kind, namespace: namespace, name: name, image: image, replicas: 1, memory: 256, age: age, revision: 1 + Math.floor(chance * 24),
        //A few in the last hours, most of them days or weeks ago
        changed: age ? Math.min(age * 1440, Math.floor(90 + chance ** 3 * 60 * 24 * 60)) : 30 + Math.floor(chance * 900), ...more
    }
}

/**
 * A program of the shop itself: its image comes from the registry of the shop
 */
function own(name: string, tag: string, more: More = {}): Plan {
    return plan('Deployment', 'shop', name, `${REGISTRY}/${name}:${tag}`, {replicas: 2, layer: 'service', port: 8080, application: 'orders', ...more})
}

function ready(kind: WorkloadKind, name: string, image: string, more: More): Plan {
    return plan(kind, 'shop', name, image, {application: 'platform', ...more})
}

function cron(name: string, tag: string, schedule: string, more: More = {}): Plan {
    return plan('CronJob', 'shop', name, `${REGISTRY}/${name}:${tag}`, {schedule: schedule, replicas: 0, layer: 'task', application: 'back-office', ...more})
}

function job(name: string, image: string, more: More = {}): Plan {
    return plan('Job', 'shop', name, `${REGISTRY}/${image}`, {layer: 'task', application: 'back-office', age: 0, ...more})
}

/**
 * The shop, the most important first: a small sample takes the first ones
 */
const SHOP: Plan[] = [
    own('web', '2.14.1', {description: '商城首页', layer: 'web', replicas: 3, application: 'storefront', entries: [{host: HOST, tls: true}, {host: `www.${HOST}`, tls: true}], changed: 12, revision: 41}),
    own('order-api', '2.14.1', {description: '订单接口', replicas: 3, entries: [{host: `api.${HOST}`, path: '/orders', tls: true}], memory: 512, revision: 38}),
    own('pay-worker', '1.8.3', {description: '支付结果处理', replicas: 3, application: 'payments', port: undefined, memory: 384, revision: 19}),
    ready('StatefulSet', 'search', 'docker.io/getmeili/meilisearch:v1.24.0', {layer: 'middleware', port: 7700, claim: '20Gi', memory: 1024, application: 'storefront', entries: [{host: `search.${HOST}`, tls: true}]}),
    cron('nightly-sales-report', '1.4.0', '0 3 * * *'),
    ready('StatefulSet', 'mysql', 'docker.io/library/mysql:8.4.7', {layer: 'persistence', port: 3306, claim: '50Gi', memory: 2048, application: 'orders'}),
    ready('StatefulSet', 'redis', 'docker.io/library/redis:8.2.3-alpine', {layer: 'middleware', port: 6379, claim: '2Gi', memory: 512, application: 'orders'}),
    own('admin', '1.9.0', {layer: 'web', replicas: 1, application: 'back-office', entries: [{host: `admin.${HOST}`, tls: true}]}),
    ready('DaemonSet', 'log-shipper', 'docker.io/fluent/fluent-bit:4.2.0', {layer: 'monitoring', memory: 128}),
    own('api-gateway', '3.2.0', {layer: 'gateway', replicas: 2, application: 'storefront', service: 'LoadBalancer', port: 8443, entries: [{host: `api.${HOST}`, tls: true}]}),
    own('checkout', 'main-20261210-153012-3f9c2ab', {replicas: 4, application: 'payments', entries: [{host: HOST, path: '/checkout', tls: true}], revision: 112}),
    own('user', '2.11.4', {application: 'storefront'}),
    own('cart', '2.9.0', {application: 'storefront', replicas: 3}),
    own('inventory-reservation-expiry-notification-dispatcher', '0.7.12-rc.2', {replicas: 1, port: undefined}),
    cron('clean-abandoned-carts', '1.0.9', '*/15 * * * *'),
    own('h5', '2.14.1', {layer: 'web', application: 'storefront', entries: [{host: `m.${HOST}`}], changed: 14}),
    own('catalog', '4.0.2', {application: 'storefront', replicas: 3, memory: 512}),
    own('notification', '1.6.1', {application: 'payments'}),
    ready('StatefulSet', 'rabbitmq', 'docker.io/library/rabbitmq:4.2.1-management', {layer: 'middleware', port: 5672, claim: '8Gi', replicas: 3, memory: 1024, service: 'Headless'}),
    ready('Deployment', 'grafana', 'docker.io/grafana/grafana:12.3.0', {layer: 'monitoring', port: 3000, claim: '5Gi', strategy: 'Recreate', entries: [{host: `grafana.${HOST}`, tls: true}]}),
    own('pricing', '1.12.0', {replicas: 3}),
    own('loyalty', '0.19.3', {replicas: 3, application: 'storefront'}),
    own('recommendation', '5.1.0', {application: 'storefront', memory: 1536}),
    own('invoice-pdf', '2.2.0', {application: 'back-office', replicas: 1}),
    job('migrate-orders-2026-12', 'order-api:2.14.1', {changed: 9, command: ['./migrate', '--all']}),
    own('mail-relay', '1.1.0', {application: 'back-office', replicas: 1, port: 2525, init: 'docker.io/library/busybox:1.37'}),
    own('coupon', '1.3.8', {application: 'storefront'}),
    own('order-sync', '2.14.0', {port: undefined}),
    own('report-renderer', '0.4.1', {application: 'back-office', replicas: 1, memory: 4096}),
    own('thumbnailer', '1.0.0', {application: 'storefront', port: undefined}),
    own('feed-export', '3.0.1', {application: 'back-office', replicas: 1, port: undefined}),
    own('wishlist', '1.2.2', {application: 'storefront', replicas: 1, claim: '1Gi', strategy: 'Recreate'}),
    own('media-library', '2.0.0', {application: 'storefront', replicas: 1, claim: '100Gi', strategy: 'Recreate'}),
    own('live-chat', '1.5.5', {application: 'storefront', replicas: 1, sidecar: 'docker.io/envoyproxy/envoy:v1.36.2'}),
    ready('StatefulSet', 'cart-cache', 'docker.io/valkey/valkey:9.0.0', {layer: 'middleware', port: 6379, memory: 256, application: 'storefront'}),
    own('fraud-check', '1.0.4', {application: 'payments'}),
    own('returns', '1.1.3', {}),
    own('gift-cards', '0.9.9', {application: 'payments', replicas: 3}),
    own('tax', '2026.12.1', {application: 'payments', replicas: 1, age: 0}),
    job('import-supplier-catalogue', 'catalog:4.0.2', {changed: 55, command: ['./import', '--supplier', 'all']}),
    job('rebuild-search-index', 'catalog:4.0.2', {changed: 6, command: ['./index', '--rebuild']}),
    cron('sitemap', '1.0.1', '@hourly', {layer: undefined}),
    cron('warehouse-stock-reconciliation', '2.3.0', '30 4 * * mon-fri', {timeZone: 'Europe/Berlin'}),
    ready('DaemonSet', 'gpu-exporter', 'nvcr.io/nvidia/k8s/dcgm-exporter:4.4.1-4.6.0-ubuntu22.04', {layer: 'monitoring', memory: 256, nodeSelector: {'shop.example/gpu': 'true'}}),
    own('reviews', '1.0.0', {application: 'storefront', replicas: 1, age: 0}),
    own('newsletter', '1.0.0', {layer: undefined, application: 'back-office', replicas: 1, age: 0}),
    own('geo', '0.1.0', {layer: undefined, application: 'storefront', replicas: 1, age: 0}),
    own('translations', '0.3.0', {application: 'storefront', replicas: 1, age: 0, init: 'docker.io/library/busybox:1.37'}),
    own('status-page', '0.1.0', {layer: 'web', application: 'storefront', replicas: 1, age: 0, entries: [{host: `status.${HOST}`}]}),
    ready('StatefulSet', 'postgres-analytics', 'docker.io/library/postgres@sha256:3ab4f1a8c2d95f0be1c7d6a4e8b20f97d3c5a1e6b4f80d2c9e7a5b3f1d60c8e2', {layer: 'persistence', port: 5432, claim: '200Gi', memory: 4096}),
    ready('Deployment', 'prometheus', 'quay.io/prometheus/prometheus:v3.8.0', {layer: 'monitoring', port: 9090, claim: '40Gi', strategy: 'Recreate', memory: 2048}),
    ready('DaemonSet', 'node-exporter', 'quay.io/prometheus/node-exporter:v1.10.2', {layer: 'monitoring', port: 9100, memory: 64}),
    ready('Deployment', 'office-tunnel', 'docker.io/cloudflare/cloudflared:2026.11.0', {layer: 'cloud', replicas: 2, memory: 128}),
    own('shipping', '1.7.7', {entries: [{host: `api.${HOST}`, path: '/shipping', tls: true}]}),
    own('supplier', '1.2.0', {application: 'back-office'}),
    own('sms', '1.0.12', {application: 'back-office', replicas: 1, port: undefined})
]

const SUBJECTS: string[] = [
    'account', 'address', 'audit', 'banner', 'basket', 'billing', 'booking', 'brand', 'campaign', 'category', 'content', 'courier', 'currency', 'customs', 'delivery', 'device',
    'discount', 'document', 'export', 'feedback', 'identity', 'import', 'label', 'ledger', 'marketplace', 'newsfeed', 'packaging', 'partner', 'picking', 'refund', 'session', 'warehouse'
]

const TASKS: [string, string][] = [
    ['api', 'service'], ['worker', 'service'], ['web', 'web'], ['sync', 'service'], ['events-consumer', 'service'], ['cache', 'middleware'], ['scheduler', 'service'], ['db', 'persistence'],
    ['webhook-delivery-retry-worker', 'service'], ['cleanup', 'task']
]

const APPLICATIONS: string[] = ['storefront', 'orders', 'payments', 'back-office', 'platform']

/**
 * The plans of as many workloads of the shop as asked for
 * @param count
 * @param first the names of those that come first, in their order
 */
export function shopPlans(count: number, first: readonly string[] = []): Plan[] {
    const placeOf = ({name}: Plan): number => first.includes(name) ? first.indexOf(name) : first.length
    const chosen: Plan[] = [...SHOP].sort((a: Plan, b: Plan): number => placeOf(a) - placeOf(b)).slice(0, count)
    for (const [task, layer] of TASKS) for (const subject of SUBJECTS) {
        if (chosen.length >= count) return chosen
        const name: string = `${subject}-${task}`
        const chance: number = chanceOf(name)
        const application: string = APPLICATIONS[Math.floor(chanceOf(subject) * APPLICATIONS.length)]
        const tag: string = `${1 + Math.floor(chance * 4)}.${Math.floor(chance * 97) % 20}.${Math.floor(chance * 997) % 10}`
        if (task === 'cleanup') chosen.push(cron(name, tag, `${Math.floor(chance * 60)} ${Math.floor(chance * 600) % 24} * * *`, {application: application}))
        else if (task === 'db') chosen.push(ready('StatefulSet', name, 'docker.io/library/postgres:18.1', {layer: layer, port: 5432, claim: '10Gi', application: application}))
        else if (task === 'cache') chosen.push(ready('StatefulSet', name, 'docker.io/valkey/valkey:9.0.0', {layer: layer, port: 6379, memory: 128, application: application}))
        else chosen.push(own(name, tag, {layer: layer, application: application, replicas: 1 + Math.floor(chance * 3), port: /worker|consumer/.test(task) ? undefined : 8080, memory: 128}))
    }
    //More than there are names for: numbered, as tenants are
    for (let number: number = 1; chosen.length < count; number++) chosen.push(own(`tenant-${codeOf(String(number), 4)}-${number}`, '1.0.0', {replicas: 1, memory: 128}))
    return chosen
}

/**
 * Something of another namespace, as a Helm chart makes it
 */
function other(kind: WorkloadKind, namespace: string, name: string, image: string, more: More = {}): Plan {
    return plan(kind, namespace, name, image, {application: namespace, ...more})
}

/**
 * The other namespaces: what a person runs beside the shop, and what k3s brings along
 */
export const OTHERS: Plan[] = [
    other('Deployment', 'media', 'jellyfin', 'docker.io/jellyfin/jellyfin:10.11.4', {port: 8096, claim: '500Gi', strategy: 'Recreate', memory: 4096, entries: [{host: 'media.home.example'}]}),
    other('Deployment', 'media', 'photoprism', 'docker.io/photoprism/photoprism:251130', {port: 2342, claim: '200Gi', strategy: 'Recreate', memory: 4096, entries: [{host: 'photos.home.example', tls: true}]}),
    other('StatefulSet', 'media', 'photoprism-db', 'docker.io/library/mariadb:12.1.2', {port: 3306, claim: '10Gi'}),
    other('CronJob', 'backup', 'restic-nightly', 'docker.io/restic/restic:0.18.1', {schedule: '15 2 * * *', replicas: 0}),
    other('CronJob', 'backup', 'restic-prune', 'docker.io/restic/restic:0.18.1', {schedule: '0 5 * * 0', replicas: 0}),
    other('Deployment', 'backup', 'rest-server', 'docker.io/restic/rest-server:0.14.0', {port: 8000, claim: '1Ti', strategy: 'Recreate'}),
    other('Deployment', 'blog', 'ghost', 'docker.io/library/ghost:6.10.0-alpine', {port: 2368, claim: '5Gi', strategy: 'Recreate', memory: 512, entries: [{host: 'blog.example', tls: true}, {host: 'www.blog.example', tls: true}]}),
    other('StatefulSet', 'blog', 'ghost-mysql', 'docker.io/library/mysql:8.4.7', {port: 3306, claim: '5Gi', memory: 1024}),
    other('Deployment', 'kube-system', 'coredns', 'docker.io/rancher/mirrored-coredns-coredns:1.13.1', {application: undefined, port: 53, memory: 170}),
    other('Deployment', 'kube-system', 'local-path-provisioner', 'docker.io/rancher/local-path-provisioner:v0.0.32', {application: undefined, memory: 64}),
    other('Deployment', 'kube-system', 'metrics-server', 'docker.io/rancher/mirrored-metrics-server:v0.8.0', {application: undefined, port: 443, memory: 70}),
    other('Deployment', 'kube-system', 'traefik', 'docker.io/rancher/mirrored-library-traefik:3.6.2', {application: 'traefik-kube-system', port: 443, service: 'LoadBalancer', memory: 170}),
    other('Job', 'kube-system', 'helm-install-traefik', 'docker.io/rancher/klipper-helm:v0.9.10-build20251111', {application: undefined, memory: 128}),
    other('Job', 'kube-system', 'helm-install-traefik-crd', 'docker.io/rancher/klipper-helm:v0.9.10-build20251111', {application: undefined, memory: 128})
]
