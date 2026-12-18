import {DESCRIPTION, LAYER_LABEL, REDIRECTOR, type ClusterData, type KubeObject} from '../health/index.js'
import {OTHERS, shopPlans, type Plan} from './catalogue.js'
import {DAY, iso, leftBehind, metricsOf, MINUTE, podOf, restartedPod, SECOND, uidOf} from './objects.js'
import {nodeOf, type NodeState} from './nodes.js'
import {breakEntries, loseNode, SHOP_SCENES, TWISTS, type Twist, type TwistName} from './scenes.js'
import {GATEWAY, gatewayOf, routeOf, balancerOf, metricsIn, settled, workOf, type Site, type Work} from './works.js'

export {advanceSample} from './live.js'
export {changeSample, versionOf, versionsOf} from './change.js'
export {Fleet, FLEET_HOST, type Choice, type FleetOrder, type FleetVolume} from './fleet.js'

export interface SampleOptions {
    now: Date
    /**
     * How many workloads the namespace that is looked at has
     */
    workloads: number
    /**
     * What is wrong: nothing, the usual few things, every mark and reason there is, or a lost node. Every reason needs 50
     * workloads; with fewer there are as many of them as fit in
     */
    scene: 'calm' | 'usual' | 'everything' | 'lostNode'
    /**
     * Whether the workloads carry the label of a layer
     */
    layers: boolean
    /**
     * Another one gives other ages and other times of the last changes
     */
    seed?: number
    /**
     * The namespace that is open, whose pods, Services and so on are there: SAMPLE_NAMESPACE without it. null: none is, as on
     * the page of all namespaces
     */
    open?: string | null
}

/**
 * The name of the namespace that is looked at
 */
export const SAMPLE_NAMESPACE: string = 'shop'

const NAMESPACES: string[] = ['backup', 'blog', 'default', 'kube-node-lease', 'kube-public', 'kube-system', 'media', SAMPLE_NAMESPACE]

/**
 * How many pods a node takes by default, and how many here when there are more to place. Three nodes with the default are
 * full at 330
 */
const PODS_PER_NODE: number[] = [110, 250]

/**
 * The memory of a node, in GiB: the smallest is taken that can hold what the sample uses
 */
const NODE_SIZES: number[] = [8, 16, 32, 64, 128]

/**
 * The nodes of a scene. Everything that can be wrong with one needs more than three
 */
const NODES: Record<SampleOptions['scene'], [string, NodeState][]> = {
    calm: [['node1', 'ready'], ['node2', 'ready'], ['node3', 'ready']],
    usual: [['node1', 'ready'], ['node2', 'ready'], ['node3', 'ready']],
    everything: [['node1', 'ready'], ['node2', 'pressure'], ['node3', 'lost'], ['node4', 'notReady'], ['node5', 'joining'], ['node6', 'cordoned']],
    lostNode: [['node1', 'ready'], ['node2', 'lost'], ['node3', 'ready']]
}

/**
 * In lostNode the node was given up this long ago: its pods have been replaced since a few seconds
 */
const LOST: number = 5 * MINUTE + 20 * SECOND

/**
 * Change the times of a plan with the seed
 */
function shuffled(plan: Plan, seed: number): Plan {
    return seed ? {...plan, age: plan.age + seed % 97, changed: plan.changed > 60 ? plan.changed + (seed * 37) % 600 : plan.changed} : plan
}

function twisted(work: Work, site: Site, twist: TwistName | undefined): Work {
    if (twist) (TWISTS[twist] as Twist)(work, site)
    return work
}

/**
 * Objects as the Kubernetes API gives them, the same ones for the same options: for working on the UI without a cluster, and
 * for the tests
 */
export function sampleCluster(options: SampleOptions): ClusterData {
    const {workloads, scene, layers, seed = 0, open = SAMPLE_NAMESPACE} = options
    const now: number = Math.floor(options.now.getTime() / SECOND) * SECOND
    const states: [string, NodeState][] = NODES[scene]
    //In everything the pods are on the nodes that answer, and only a few are elsewhere
    const twists: Record<string, TwistName> = {...SHOP_SCENES[scene]}
    if (scene === 'usual' && workloads < 8) twists['nightly-sales-report'] = 'stopped'
    const plans: Plan[] = [...shopPlans(workloads, scene === 'everything' ? Object.keys(twists) : []), ...OTHERS].map((plan: Plan): Plan => shuffled(plan, seed))
    //What the shop could use at most, and some room
    const limits: number = plans.reduce((sum: number, {memory, replicas}: Plan): number => sum + memory * replicas, 0) / 1024
    const quota: number = Math.ceil(limits / 8) * 8
    const site: Site = {now: now, layers: layers, quota: quota, nodes: scene === 'everything' ? ['node1', 'node2', 'node6'] : states.map(([name]: [string, NodeState]): string => name)}
    //Something is wrong in another namespace too
    if (scene === 'usual' || scene === 'everything') twists.jellyfin = 'down'
    const works: Work[] = plans.map((plan: Plan): Work => twisted(workOf(plan, site), site, twists[plan.name]))
    if (scene === 'lostNode') for (const work of works) loseNode(work, site, 'node2', now - LOST)
    if (scene === 'everything') for (const work of works) stray(work, now)
    for (const work of works) settled(work, now)

    const list = (kind: Plan['kind']): KubeObject[] => works.filter(({plan}: Work): boolean => plan.kind === kind).map(({object}: Work): KubeObject => object)
    const here: Work[] = works.filter(({plan}: Work): boolean => plan.namespace === open)
    const gathered = (some: 'pods' | 'services' | 'ingresses' | 'claims' | 'warnings'): KubeObject[] => here.flatMap((work: Work): KubeObject[] => work[some])
    const answering: number = states.filter(([, state]: [string, NodeState]): boolean => state !== 'lost' && state !== 'joining').length
    const balancers: KubeObject[] = works.flatMap(({services}: Work): KubeObject[] => services).filter((service: KubeObject): boolean => service.spec.type === 'LoadBalancer')
        .map((service: KubeObject): KubeObject => balancerOf(service, states.length, answering))
    const pods: number = works.reduce((sum: number, work: Work): number => sum + work.pods.length, 0)
    const size: { pods: number, memory: number } = {pods: PODS_PER_NODE[pods > 300 ? 1 : 0], memory: NODE_SIZES.find((memory: number): boolean => memory * 3 > limits * 0.7) ?? 256}
    const data: ClusterData = {
        deployments: list('Deployment'),
        statefulSets: list('StatefulSet'),
        daemonSets: [...list('DaemonSet'), ...balancers],
        cronJobs: list('CronJob'),
        jobs: [...list('Job'), ...works.flatMap(({runs}: Work): KubeObject[] => runs)],
        namespaces: NAMESPACES.map((name: string): KubeObject => ({
            metadata: {name: name, uid: uidOf(`Namespace/${name}`), creationTimestamp: iso(now - 412 * DAY), labels: {'kubernetes.io/metadata.name': name}},
            spec: {finalizers: ['kubernetes']},
            status: {phase: 'Active'}
        })),
        gateways: [gatewayOf(iso(now - 30 * DAY))],
        gatewayClasses: [{metadata: {name: 'traefik', uid: uidOf('GatewayClass/traefik'), creationTimestamp: iso(now - 30 * DAY)}, spec: {controllerName: 'traefik.io/gateway-controller'}}],
        classes: [{metadata: {name: 'traefik', uid: uidOf('IngressClass/traefik'), creationTimestamp: iso(now - 412 * DAY), annotations: {'ingressclass.kubernetes.io/is-default-class': 'true'}}, spec: {controller: 'traefik.io/ingress-controller'}}],
        redirectors: [{metadata: {name: REDIRECTOR, namespace: GATEWAY.namespace, uid: uidOf(`Middleware/${REDIRECTOR}`), creationTimestamp: iso(now - 30 * DAY)}, spec: {redirectRegex: {}}}],
        nodes: states.map(([name, state]: [string, NodeState]): KubeObject => nodeOf(name, state, now, size, state === 'lost' && scene === 'lostNode' ? now - LOST : undefined))
    }
    if (open === null) return data
    Object.assign(data, {
        pods: gathered('pods'), services: gathered('services'), ingresses: gathered('ingresses'), routes: open === SAMPLE_NAMESPACE && scene !== 'calm' ? [routeOf('preview', iso(now - 9 * DAY), 'preview.shop.example', gathered('services').slice(0, 1).map(({metadata, spec}: KubeObject) => ({name: metadata.name, port: spec.ports[0].port})))] : [], tcpRoutes: [], claims: gathered('claims'), warnings: gathered('warnings'),
        podMetrics: here.flatMap((work: Work): KubeObject[] => metricsIn(work, now)),
        quotas: open === SAMPLE_NAMESPACE ? [quotaOf(now, quota, scene === 'everything' ? quota * 1024 - 128 : Math.round(limits * 1024), data.pods?.length ?? 0)] : []
    })
    if ((scene === 'usual' || scene === 'everything') && open === SAMPLE_NAMESPACE) {
        const {owner, pods} = databaseOf(site, scene === 'everything')
        data.owners = [owner]
        data.pods!.push(...pods)
        data.podMetrics!.push(...pods.map((pod: KubeObject): KubeObject => metricsOf(pod, now)))
    }
    if (scene === 'everything' && open === SAMPLE_NAMESPACE) {
        breakEntries(site, data as Parameters<typeof breakEntries>[1])
        data.pods!.push(looseOf(works[0], now))
    }
    return data
}

/**
 * In everything, some pods are on the nodes that are gone: those of the DaemonSets, and one of the gateway
 */
function stray(work: Work, now: number): void {
    const {plan, object, pods} = work
    if (plan.kind === 'DaemonSet' && work.nodes) {
        for (const node of ['node3', 'node4']) pods.push(podOf('DaemonSet', object, node, node, now - 3 * DAY))
        work.nodes += 2
    } else if (plan.name === 'api-gateway') pods[0] = podOf('Deployment', object, 'stray', 'node4', now - 3 * DAY)
    else return
    for (const pod of pods) {
        if (pod.spec.nodeName === 'node3') leftBehind(pod, now - 4 * MINUTE, now)
        if (pod.spec.nodeName === 'node4') leftBehind(pod, now - 3 * MINUTE, now)
    }
    work.rollout.unavailable = now - 3 * MINUTE
}

/**
 * A database that an operator looks after: its pods belong to a resource that is no workload
 * @param site
 * @param failing whether the last of them ends again and again
 */
function databaseOf({now, layers, nodes}: Site, failing: boolean): { owner: KubeObject, pods: KubeObject[] } {
    const name: string = 'orders-db'
    const image: string = 'ghcr.io/cloudnative-pg/postgresql:17.5'
    const apiVersion: string = 'postgresql.cnpg.io/v1'
    const owner: KubeObject = {
        apiVersion: apiVersion, kind: 'Cluster',
        metadata: {
            name: name, namespace: SAMPLE_NAMESPACE, uid: uidOf(`Cluster/${SAMPLE_NAMESPACE}/${name}`), creationTimestamp: iso(now - 40 * DAY),
            labels: {app: name, ...(layers ? {[LAYER_LABEL]: 'persistence'} : {})}, annotations: {[DESCRIPTION]: '订单数据库'}
        },
        spec: {instances: 3, imageName: image, storage: {size: '20Gi', storageClass: 'local-path'}},
        status: {phase: 'Cluster in healthy state', instances: 3, readyInstances: 3, currentPrimary: `${name}-1`}
    }
    const like: KubeObject = {
        metadata: {name: name, namespace: SAMPLE_NAMESPACE, uid: owner.metadata.uid},
        spec: {template: {metadata: {labels: {'cnpg.io/cluster': name}}, spec: {containers: [{name: 'postgres', image: image, resources: {limits: {memory: '256Mi'}}}]}}}
    }
    const pods: KubeObject[] = [1, 2, 3].map((serial: number): KubeObject => {
        const pod: KubeObject = podOf('StatefulSet', like, serial, nodes[(serial - 1) % nodes.length], now - 40 * DAY)
        pod.metadata.labels = {'cnpg.io/cluster': name, 'cnpg.io/instanceName': pod.metadata.name, 'cnpg.io/instanceRole': serial === 1 ? 'primary' : 'replica'}
        pod.metadata.ownerReferences = [{apiVersion: apiVersion, kind: 'Cluster', name: name, uid: owner.metadata.uid, controller: true}]
        return pod
    })
    if (failing) restartedPod(pods[2], 7, now - 3 * MINUTE, {exitCode: 1, reason: 'Error'})
    return {owner: owner, pods: pods}
}

/**
 * A pod somebody started by hand and forgot
 */
function looseOf(like: Work, now: number): KubeObject {
    const pod: KubeObject = podOf('Deployment', like.object, 'debug', 'node1', now - 2 * DAY)
    pod.metadata.name = 'debug-shell'
    pod.metadata.labels = {run: 'debug-shell'}
    delete pod.metadata.ownerReferences
    return pod
}

/**
 * The quota of the shop
 */
function quotaOf(now: number, memory: number, used: number, pods: number): KubeObject {
    const hard: Record<string, string> = {'limits.memory': `${memory}Gi`, 'requests.cpu': '40', pods: '900'}
    return {
        metadata: {name: 'shop', namespace: SAMPLE_NAMESPACE, uid: uidOf('ResourceQuota/shop'), creationTimestamp: iso(now - 90 * DAY)},
        spec: {hard: hard},
        status: {hard: hard, used: {'limits.memory': `${used}Mi`, 'requests.cpu': `${pods * 50}m`, pods: String(pods)}}
    }
}
