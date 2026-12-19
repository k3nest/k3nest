import {MIDDLEWARES, refOfRedirector, type KubeObject} from '../health/index.js'
import {
    copyOf, ending, HOUR, iso, lastStateOf, leftBehind, mark, MINUTE, notReady, podOf, preparing, restartedPod, SECOND, uidOf, unscheduled, waits, warningOf
} from './objects.js'
import {balancerOf, claimOf, ingressOf, nodeFor, routeOf, runOf, tcpRouteOf, type Site, type Work} from './works.js'

/**
 * Changes a workload with which all is well into one with which something is not
 */
export type Twist = (work: Work, site: Site) => void

/**
 * Give a Deployment another image. It has no pods of the new version yet
 * @param work
 * @param image
 * @param at
 */
export function rollTo(work: Work, image: string, at: number): void {
    const {object} = work
    const revision: string = String(Number(object.metadata.annotations!['deployment.kubernetes.io/revision']) + 1)
    object.metadata.annotations!['deployment.kubernetes.io/revision'] = revision
    object.metadata.generation = object.metadata.generation! + 1
    object.spec.template.spec.containers[0].image = image
    work.rollout = {changed: at}
}

/**
 * Add a pod of the present version
 */
function addPod(work: Work, site: Site, created: number, serial: string = 'new'): KubeObject {
    const pod: KubeObject = podOf(work.plan.kind, work.object, serial, nodeFor(site, work.plan.name, work.pods.length), created)
    work.pods.push(pod)
    return pod
}

function warn(work: Work, object: KubeObject, reason: string, message: string, count: number, first: number, last: number, kind: string = 'Pod'): void {
    work.warnings.push(warningOf({kind: kind, object: object}, reason, message, count, first, last))
}

/**
 * A Deployment that was made a short while ago, with its first pods
 */
function firstStart(work: Work, site: Site, ago: number): KubeObject[] {
    const created: number = site.now - ago
    work.object.metadata.creationTimestamp = iso(created)
    work.object.metadata.generation = 1
    work.object.metadata.annotations!['deployment.kubernetes.io/revision'] = '1'
    work.rollout = {changed: created}
    work.pods = work.pods.map((pod: KubeObject, index: number): KubeObject => {
        const fresh: KubeObject = podOf('Deployment', work.object, index, pod.spec.nodeName, created + SECOND)
        notReady(fresh, created + 4 * SECOND)
        return fresh
    })
    return work.pods
}

/**
 * A container that ends again and again. Since it never stays, the pod is not available
 */
function crashing(pod: KubeObject, times: number, last: number, since: number, end: { exitCode: number, reason: string, message?: string }): void {
    const name: string = pod.status.containerStatuses[0].name
    waits(pod, 'CrashLoopBackOff', `back-off 5m0s restarting failed container=${name} pod=${pod.metadata.name}_${pod.metadata.namespace}(${pod.metadata.uid})`, since, {restartCount: times, lastState: lastStateOf(pod, last, end)})
}

/**
 * Make the first pod of a Deployment anew
 */
function madeAgain(work: Work, at: number): KubeObject {
    return work.pods[0] = podOf('Deployment', work.object, 'again', work.pods[0].spec.nodeName, at)
}

const IMAGE_TAG: RegExp = /:[^/:@]+$/

function earlierImage(work: Work): string {
    return work.plan.image.replace(IMAGE_TAG, ':0.9.0')
}

/**
 * The twists, by name
 */
export const TWISTS = {
    /**
     * Nothing: what it is comes from its kind, or from the nodes
     */
    none: (): void => undefined,
    /**
     * A rollout to an image that is not there: the new pod cannot start, one old pod is gone already
     */
    imageMissing: (work: Work, {now, ...site}: Site): void => {
        const at: number = now - 6 * MINUTE
        const image: string = work.plan.image.replace(IMAGE_TAG, ':1.9.0')
        rollTo(work, image, at)
        work.object.spec.strategy.rollingUpdate = {maxUnavailable: 1, maxSurge: 0}
        work.pods.splice(0, 1)
        const pod: KubeObject = addPod(work, {now: now, ...site}, at)
        const cause: string = `failed to pull and unpack image "${image}": failed to resolve reference "${image}": ${image}: not found`
        waits(pod, 'ImagePullBackOff', `Back-off pulling image "${image}": ErrImagePull: rpc error: code = NotFound desc = ${cause}`, at)
        warn(work, pod, 'Failed', `Failed to pull image "${image}": rpc error: code = NotFound desc = ${cause}`, 5, at + 2 * SECOND, now - 2 * MINUTE)
        warn(work, pod, 'BackOff', `Back-off pulling image "${image}"`, 22, at + 20 * SECOND, now - 12 * SECOND)
    },
    restarted: (work: Work, {now}: Site): void => {
        restartedPod(work.pods[0], 7, now - 3 * MINUTE, {exitCode: 1, reason: 'Error'})
        warn(work, work.pods[0], 'Unhealthy', 'Liveness probe failed: Get "http://10.42.1.17:7700/health": context deadline exceeded (Client.Timeout exceeded while awaiting headers)', 21, now - 50 * MINUTE, now - 3 * MINUTE)
    },
    /**
     * Half way: the first new pods serve, one is starting, and an old one is still needed
     */
    updating: (work: Work, site: Site): void => {
        const at: number = site.now - 45 * SECOND
        rollTo(work, work.plan.image.replace(IMAGE_TAG, (tag: string): string => `${tag}-1`), site.now - 6 * SECOND)
        const keep: number = Math.max(1, Math.floor(work.plan.replicas / 2))
        work.pods = work.pods.slice(0, keep)
        for (let index: number = 0; index < work.plan.replicas - keep; index++) addPod(work, site, at + index * 8 * SECOND, `new-${index}`)
        const starting: KubeObject = addPod(work, site, site.now - 9 * SECOND, 'starting')
        notReady(starting, site.now - 6 * SECOND)
    },
    stopped: (work: Work): void => {
        if (work.plan.kind === 'CronJob') work.object.spec.suspend = true
        else {
            work.object.spec.replicas = 0
            work.pods = []
        }
    },
    crashLoop: (work: Work, {now}: Site): void => {
        const [pod] = work.pods
        work.rollout = {changed: now - 26 * MINUTE, unavailable: now - 22 * MINUTE}
        crashing(pod, 7, now - 95 * SECOND, now - 94 * SECOND, {exitCode: 1, reason: 'Error'})
        warn(work, pod, 'BackOff', `Back-off restarting failed container ${work.plan.name} in pod ${pod.metadata.name}_shop(${pod.metadata.uid})`, 88, now - 20 * MINUTE, now - 9 * SECOND)
    },
    outOfMemory: (work: Work, {now}: Site): void => {
        work.rollout.unavailable = now - 41 * MINUTE
        crashing(work.pods[0], 9, now - 130 * SECOND, now - 129 * SECOND, {exitCode: 137, reason: 'OOMKilled'})
    },
    /**
     * Killed once for its memory, and running again
     */
    outOfMemoryOnce: (work: Work, {now}: Site): void => restartedPod(work.pods[0], 1, now - 8 * MINUTE, {exitCode: 137, reason: 'OOMKilled'}),
    unschedulable: (work: Work, {now}: Site): void => {
        const at: number = now - 18 * MINUTE
        const message: string = '0/3 nodes are available: 1 node(s) had untolerated taint {node.kubernetes.io/disk-pressure: }, 2 Insufficient memory. preemption: 0/3 nodes are available: 1 Preemption is not helpful for scheduling, 2 No preemption victims found for incoming pod.'
        for (const pod of work.pods) {
            unscheduled(pod, at, message)
            warn(work, pod, 'FailedScheduling', message, 4, at, now - 3 * MINUTE)
        }
        work.rollout = {changed: at, unavailable: at}
    },
    probeFailing: (work: Work, {now}: Site): void => {
        const [pod] = work.pods
        work.rollout.unavailable = now - 4 * MINUTE
        notReady(pod, now - 4 * MINUTE)
        warn(work, pod, 'Unhealthy', 'Readiness probe failed: HTTP probe failed with statuscode: 503', 25, now - 4 * MINUTE, now - 4 * SECOND)
    },
    configMissing: (work: Work, {now}: Site): void => {
        const at: number = now - 11 * MINUTE
        rollTo(work, work.plan.image.replace(IMAGE_TAG, ':1.4.0'), at)
        const pod: KubeObject = work.pods[0] = podOf('Deployment', work.object, 'new', work.pods[0].spec.nodeName, at)
        waits(pod, 'CreateContainerConfigError', 'couldn\'t find key COUPON_SIGNING_KEY in Secret shop/shop-keys', at)
        warn(work, pod, 'Failed', 'Error: couldn\'t find key COUPON_SIGNING_KEY in Secret shop/shop-keys', 52, at, now - 6 * SECOND)
    },
    initFailed: (work: Work, {now}: Site): void => {
        const at: number = now - 14 * MINUTE
        work.rollout = {changed: at, unavailable: at}
        const pod: KubeObject = madeAgain(work, at)
        waits(pod, 'PodInitializing', undefined, at)
        Object.assign(pod.status.initContainerStatuses[0], {
            state: {waiting: {reason: 'CrashLoopBackOff', message: `back-off 5m0s restarting failed container=wait-for-database pod=${pod.metadata.name}_shop(${pod.metadata.uid})`}},
            lastState: lastStateOf(pod, now - 70 * SECOND, {exitCode: 2, reason: 'Error'}), ready: false, restartCount: 6
        })
        mark(pod, 'Initialized', 'False', at, {reason: 'ContainersNotInitialized', message: 'containers with incomplete status: [wait-for-database]'})
    },
    imageNameInvalid: (work: Work, {now}: Site): void => {
        const at: number = now - 33 * MINUTE
        rollTo(work, 'registry.shop.example/invoice-pdf:2.2.1:latest', at)
        work.rollout.unavailable = at
        const [pod] = work.pods = [podOf('Deployment', work.object, 'new', work.pods[0].spec.nodeName, at)]
        waits(pod, 'InvalidImageName', `Failed to apply default image tag "${work.object.spec.template.spec.containers[0].image}": couldn't parse image name: invalid reference format`, at)
        warn(work, pod, 'InspectFailed', 'Failed to apply default image tag: couldn\'t parse image name: invalid reference format', 160, at, now - 7 * SECOND)
    },
    containerNotCreated: (work: Work, {now}: Site): void => {
        const at: number = now - 8 * MINUTE
        work.rollout = {changed: at, unavailable: at}
        waits(madeAgain(work, at), 'CreateContainerError', 'failed to generate container spec: failed to apply OCI options: failed to mkdir "/data/thumbnails": mkdir /data: read-only file system', at)
    },
    containerNotStarted: (work: Work, {now}: Site): void => {
        const at: number = now - 21 * MINUTE
        work.rollout = {changed: at, unavailable: at}
        waits(madeAgain(work, at), 'RunContainerError', 'failed to create containerd task: failed to create shim task: OCI runtime create failed: runc create failed: unable to start container process: exec: "./export": stat ./export: no such file or directory', at)
    },
    /**
     * A volume that cannot be made, of a class that makes it before the pod has a node
     */
    claimFailed: (work: Work, {now}: Site): void => {
        const at: number = now - 16 * MINUTE
        const message: string = '0/3 nodes are available: pod has unbound immediate PersistentVolumeClaims. preemption: 0/3 nodes are available: 3 Preemption is not helpful for scheduling.'
        unscheduled(work.pods[0], at, message)
        work.rollout = {changed: at, unavailable: at}
        const [claim] = work.claims
        unbound(claim, at)
        claim.spec.storageClassName = 'nfs-fast'
        claim.metadata.annotations = {'volume.kubernetes.io/storage-provisioner': 'nfs.csi.k8s.io'}
        warn(work, claim, 'ProvisioningFailed', 'failed to provision volume with StorageClass "nfs-fast": rpc error: code = Internal desc = mount failed: exit status 32: mount.nfs: Connection timed out', 12, at + 15 * SECOND, now - 50 * SECOND, 'PersistentVolumeClaim')
        warn(work, work.pods[0], 'FailedScheduling', message, 3, at, now - MINUTE)
    },
    mountFailed: (work: Work, {now}: Site): void => {
        const at: number = now - 7 * MINUTE
        work.rollout = {changed: at, unavailable: at}
        const [pod] = work.pods
        preparing(pod, at, 'volumes')
        warn(work, pod, 'FailedAttachVolume', 'Multi-Attach error for volume "pvc-media" Volume is already exclusively attached to one node and can\'t be attached to another', 1, at, at)
        warn(work, pod, 'FailedMount', 'MountVolume.SetUp failed for volume "data" : rpc error: code = DeadlineExceeded desc = context deadline exceeded', 3, at + 30 * SECOND, now - MINUTE)
    },
    cannotEnd: (work: Work, site: Site): void => {
        const old: KubeObject = podOf('Deployment', work.object, 'old', nodeFor(site, work.plan.name, 1), site.now - 30 * HOUR, earlierImage(work))
        ending(old, site.now - 9 * MINUTE)
        work.pods.push(old)
    },
    /**
     * An old pod that is just ending, as after a rollout
     */
    terminating: (work: Work, site: Site): void => {
        const old: KubeObject = podOf('Deployment', work.object, 'old', nodeFor(site, work.plan.name, 1), site.now - 30 * HOUR, earlierImage(work))
        ending(old, site.now - 12 * SECOND)
        work.pods.push(old)
    },
    memoryNearLimit: (work: Work): void => {
        work.memory = 0.94
    },
    quotaReached: (work: Work, {now, quota}: Site): void => {
        const at: number = now - 25 * MINUTE
        const pod: KubeObject = work.pods.pop()!
        const message: string = `pods "${pod.metadata.name}" is forbidden: exceeded quota: shop, requested: limits.memory=${work.plan.memory}Mi, used: limits.memory=${quota * 1024 - 128}Mi, limited: limits.memory=${quota}Gi`
        work.rollout = {changed: at, unavailable: at, refused: message}
        warn(work, setOf(work), 'FailedCreate', `Error creating: ${message}`, 17, at, now - 2 * MINUTE, 'ReplicaSet')
    },
    podsRefused: (work: Work, {now}: Site): void => {
        const at: number = now - 52 * MINUTE
        const message: string = `pods "${work.pods[0].metadata.name}" is forbidden: error looking up service account shop/fraud-check: serviceaccount "fraud-check" not found`
        work.pods = []
        work.rollout = {changed: at, unavailable: at, refused: message}
        warn(work, setOf(work), 'FailedCreate', `Error creating: ${message}`, 18, at, now - 8 * MINUTE, 'ReplicaSet')
    },
    podsForbidden: (work: Work, {now}: Site): void => {
        const at: number = now - 34 * MINUTE
        const message: string = `pods "${work.pods[0].metadata.name}" is forbidden: violates PodSecurity "baseline:latest": host namespaces (hostNetwork=true)`
        work.pods = []
        work.rollout = {changed: at, unavailable: at, refused: message}
        warn(work, setOf(work), 'FailedCreate', `Error creating: ${message}`, 17, at, now - 5 * MINUTE, 'ReplicaSet')
    },
    /**
     * The new version takes for ever to start, and was given up
     */
    rolloutStuck: (work: Work, site: Site): void => {
        const at: number = site.now - 24 * MINUTE
        work.object.spec.template.spec.containers[0].startupProbe = {httpGet: {path: '/started', port: 'main', scheme: 'HTTP'}, timeoutSeconds: 1, periodSeconds: 10, successThreshold: 1, failureThreshold: 360}
        rollTo(work, work.plan.image.replace(IMAGE_TAG, ':1.13.0'), at)
        const pod: KubeObject = addPod(work, site, at)
        notReady(pod, at + 4 * SECOND)
        pod.status.containerStatuses[0].started = false
    },
    /**
     * All pods were ended at once, and the new ones take their time
     */
    noneRunning: (work: Work, {now}: Site): void => {
        const at: number = now - 140 * SECOND
        work.rollout.unavailable = at
        work.pods = work.pods.map((pod: KubeObject, index: number): KubeObject => {
            const fresh: KubeObject = podOf('Deployment', work.object, `again-${index}`, pod.spec.nodeName, at)
            preparing(fresh, at, 'image')
            return fresh
        })
    },
    /**
     * A pod is missing, and nothing says why
     */
    partlyRunning: (work: Work, {now}: Site): void => {
        work.pods.pop()
        work.rollout.unavailable = now - 5 * MINUTE
    },
    noStatus: (work: Work, {now}: Site): void => {
        work.object.metadata.creationTimestamp = iso(now - 5 * MINUTE)
        work.object.metadata.generation = 1
        work.object.metadata.annotations = {}
        work.pods = []
        work.unseen = true
    },
    pulling: (work: Work, site: Site): void => {
        for (const pod of firstStart(work, site, 35 * SECOND)) preparing(pod, site.now - 33 * SECOND, 'image')
    },
    scheduling: (work: Work, site: Site): void => {
        for (const pod of firstStart(work, site, 12 * SECOND)) unscheduled(pod, site.now - 11 * SECOND)
    },
    preparing: (work: Work, site: Site): void => {
        for (const pod of firstStart(work, site, 16 * SECOND)) preparing(pod, site.now - 15 * SECOND, 'volumes')
    },
    initializing: (work: Work, site: Site): void => {
        const at: number = site.now - 28 * SECOND
        for (const pod of firstStart(work, site, 30 * SECOND)) {
            waits(pod, 'PodInitializing', undefined, at)
            Object.assign(pod.status.initContainerStatuses[0], {state: {running: {startedAt: iso(at)}}, ready: false, started: true})
            mark(pod, 'Initialized', 'False', at, {reason: 'ContainersNotInitialized', message: 'containers with incomplete status: [wait-for-database]'})
        }
    },
    starting: (work: Work, site: Site): void => {
        firstStart(work, site, 25 * SECOND)
    },
    jobFailed: (work: Work, {now}: Site): void => {
        const {object} = work
        const started: number = Date.parse(object.metadata.creationTimestamp!)
        const message: string = 'Job has reached the specified backoff limit'
        work.pods = [podOf('Job', object, 6, 'node1', now - 20 * MINUTE)]
        failed(work.pods[0], now - 19 * MINUTE)
        object.status = {
            startTime: iso(started), failed: 7, ready: 0, terminating: 0,
            conditions: ['FailureTarget', 'Failed'].map((type: string): object => ({type: type, status: 'True', reason: 'BackoffLimitExceeded', message: message, lastTransitionTime: iso(now - 19 * MINUTE)}))
        }
        warn(work, object, 'BackoffLimitExceeded', message, 1, now - 19 * MINUTE, now - 19 * MINUTE, 'Job')
    },
    retrying: (work: Work, {now}: Site): void => {
        const {object} = work
        work.pods = [podOf('Job', object, 1, 'node1', now - 5 * MINUTE), podOf('Job', object, 2, 'node2', now - 80 * SECOND)]
        failed(work.pods[0], now - 100 * SECOND)
        object.status = {startTime: object.metadata.creationTimestamp, active: 1, failed: 2, ready: 1, terminating: 0}
    },
    lastRunFailed: (work: Work): void => {
        const {status, spec} = work.object
        const due: number = Date.parse(status.lastScheduleTime)
        status.lastSuccessfulTime = iso(due - 24 * HOUR + 40 * SECOND)
        const [run] = work.runs = [runOf(work, due)]
        run.status = {
            startTime: iso(due), failed: 7, ready: 0,
            conditions: [{type: 'Failed', status: 'True', reason: 'BackoffLimitExceeded', message: 'Job has reached the specified backoff limit', lastTransitionTime: iso(due + 11 * MINUTE)}]
        }
        const pod: KubeObject = podOf('Job', {...run, spec: {...run.spec, template: spec.jobTemplate.spec.template}}, 6, 'node2', due + 10 * MINUTE)
        failed(pod, due + 11 * MINUTE)
        work.pods = [pod]
    },
    running: (work: Work): void => {
        const {status} = work.object
        const due: number = Date.parse(status.lastScheduleTime)
        status.lastSuccessfulTime = iso(due - 59 * MINUTE)
        const run: KubeObject = runOf(work, due)
        run.status = {startTime: iso(due), active: 1, ready: 1, terminating: 0}
        work.runs = [run]
        status.active = [{apiVersion: 'batch/v1', kind: 'Job', namespace: work.plan.namespace, name: run.metadata.name, uid: run.metadata.uid}]
        work.pods = [podOf('Job', run, 0, 'node1', due)]
    },
    evicted: (work: Work, {now}: Site): void => {
        const at: number = now - 3 * HOUR
        const pod: KubeObject = podOf('Deployment', work.object, 'evicted', 'node2', at - HOUR)
        pod.status = {
            phase: 'Failed', reason: 'Evicted', message: 'The node was low on resource: ephemeral-storage. Threshold quantity: 4Gi, available: 3187Mi.', startTime: pod.status.startTime,
            conditions: [{type: 'DisruptionTarget', status: 'True', reason: 'TerminationByKubelet', lastTransitionTime: iso(at)}]
        }
        work.pods.push(pod)
        warn(work, pod, 'Evicted', pod.status.message, 1, now - 50 * MINUTE, now - 50 * MINUTE)
    },
    warned: (work: Work, {now}: Site): void => {
        warn(work, work.pods[0], 'DNSConfigForming', 'Nameserver limits were exceeded, some nameservers have been omitted, the applied nameserver line is: 10.43.0.10 10.89.0.1 192.0.2.53', 310, now - 55 * MINUTE, now - 35 * SECOND)
        warn(work, work.pods[0], 'FailedCreatePodSandBox', 'Failed to create pod sandbox: rpc error: code = Unknown desc = failed to setup network for sandbox: plugin type="flannel" failed (add): '
            + 'failed to load flannel \'subnet.env\' file: open /run/flannel/subnet.env: no such file or directory. Check the flannel pod log for this node.', 1, now - 52 * MINUTE, now - 52 * MINUTE)
    },
    /**
     * In another namespace, whose pods are not loaded: only the status tells
     */
    down: (work: Work, {now}: Site): void => {
        work.rollout = {changed: now - 31 * MINUTE, unavailable: now - 26 * MINUTE}
        for (const pod of work.pods) crashing(pod, 9, now - 2 * MINUTE, now - 119 * SECOND, {exitCode: 139, reason: 'Error'})
    }
} satisfies Record<string, Twist>

export type TwistName = keyof typeof TWISTS

/**
 * The ReplicaSet of a Deployment, as far as an event tells it
 */
function setOf(work: Work): KubeObject {
    const name: string = `${work.plan.name}-${uidOf(work.plan.name).slice(0, 8)}`
    return {metadata: {name: name, namespace: work.plan.namespace, uid: uidOf(`ReplicaSet/${name}`)}}
}

function failed(pod: KubeObject, at: number): void {
    const [status] = pod.status.containerStatuses
    pod.status.phase = 'Failed'
    Object.assign(status, {ready: false, started: false, state: {terminated: {exitCode: 1, reason: 'Error', startedAt: pod.status.startTime, finishedAt: iso(at)}}})
    for (const type of ['Ready', 'ContainersReady']) mark(pod, type, 'False', at, {reason: 'PodFailed'})
}

/**
 * A claim that has no volume yet
 */
function unbound(claim: KubeObject, created: number): void {
    claim.metadata.creationTimestamp = iso(created)
    delete claim.spec.volumeName
    claim.status = {phase: 'Pending'}
}

/**
 * Which workloads of the shop are what, in each scene. In everything the first five have five different marks, for a small one
 */
export const SHOP_SCENES: Record<'calm' | 'usual' | 'everything' | 'lostNode', Record<string, TwistName>> = {
    calm: {},
    lostNode: {},
    usual: {'pay-worker': 'imageMissing', search: 'memoryNearLimit', 'order-api': 'updating', admin: 'stopped'},
    everything: {
        'pay-worker': 'imageMissing', search: 'memoryNearLimit', checkout: 'updating', admin: 'stopped', tax: 'noStatus', 'order-sync': 'crashLoop',
        'report-renderer': 'unschedulable', notification: 'probeFailing', recommendation: 'outOfMemory', coupon: 'configMissing', 'mail-relay': 'initFailed',
        'invoice-pdf': 'imageNameInvalid', thumbnailer: 'containerNotCreated', 'feed-export': 'containerNotStarted', wishlist: 'claimFailed', 'media-library': 'mountFailed',
        'live-chat': 'cannotEnd', 'cart-cache': 'restarted', loyalty: 'quotaReached', 'fraud-check': 'podsRefused', 'office-tunnel': 'podsForbidden', pricing: 'rolloutStuck',
        returns: 'noneRunning', 'gift-cards': 'partlyRunning', 'import-supplier-catalogue': 'jobFailed', 'nightly-sales-report': 'lastRunFailed',
        'rebuild-search-index': 'retrying', sitemap: 'running', 'clean-abandoned-carts': 'stopped', reviews: 'pulling', newsletter: 'scheduling',
        geo: 'preparing', translations: 'initializing', 'status-page': 'starting', web: 'terminating', cart: 'evicted', user: 'warned', catalog: 'outOfMemoryOnce',
        'log-shipper': 'none', 'gpu-exporter': 'none', 'migrate-orders-2026-12': 'none', 'api-gateway': 'none', mysql: 'none'
    }
}

/**
 * What is broken in the shop beside the workloads: entries, Services and claims that lead nowhere
 * @param site
 * @param objects
 */
export function breakEntries({now, nodes}: Site, objects: { services: KubeObject[], ingresses: KubeObject[], routes: KubeObject[], tcpRoutes: KubeObject[], claims: KubeObject[], daemonSets: KubeObject[], warnings: KubeObject[] }): void {
    const created: string = iso(now - 40 * 24 * HOUR)
    const service = (name: string, spec: object, status: object = {loadBalancer: {}}): KubeObject => ({
        metadata: {name: name, namespace: 'shop', uid: uidOf(`Service/shop/${name}`), creationTimestamp: created},
        spec: {type: 'ClusterIP', clusterIP: '10.43.200.7', ports: [{name: 'http', protocol: 'TCP', port: 80, targetPort: 8080}], ...spec},
        status: status
    })
    const balanced: KubeObject = service('legacy-shop', {type: 'LoadBalancer', selector: {'app.kubernetes.io/name': 'web'}, ports: [{name: 'http', protocol: 'TCP', port: 443, targetPort: 8080, nodePort: 31443}]})
    objects.services.push(
        service('warehouse-erp', {}),
        service('old-landing-page', {selector: {app: 'landing-2024'}}),
        balanced
    )
    //Traefik has port 443 on every node
    objects.daemonSets.push(balancerOf(balanced, nodes.length, 0))
    const moved: KubeObject = ingressOf('shop', 'partners', created, [{host: 'partners.shop.example', service: 'web', port: {number: 80}}])
    const secured: KubeObject = ingressOf('shop', 'newsletter', created, [{host: 'news.shop.example', tls: true, service: 'web', port: {number: 80}}])
    objects.ingresses.push(
        ingressOf('shop', 'campaigns', created, [
            {host: 'shop.example', path: '/summer-sale', tls: true, service: 'campaign-2026', port: {number: 80}},
            {host: 'shop.example', path: '/landing', tls: true, service: 'old-landing-page', port: {number: 80}},
            {host: 'shop.example', path: '/account', tls: true, service: 'user', port: {number: 8081}}
        ]),
        ingressOf('shop', 'erp', created, [{host: 'erp.shop.example', service: 'warehouse-erp', port: {name: 'http'}}]),
        //From a cluster with another controller
        {...moved, spec: {...moved.spec, ingressClassName: 'nginx'}},
        //From one whose Traefik was in another namespace
        {...secured, metadata: {...secured.metadata, annotations: {[MIDDLEWARES]: refOfRedirector('edge')}}}
    )
    objects.routes.push(
        routeOf('wholesale', created, 'wholesale.example', [{name: 'warehouse-erp', port: 80}], undefined, ['NoMatchingListenerHostname', 'No listener matches this hostname']),
        routeOf('old-gateway', created, 'status.shop.example', [{name: 'warehouse-erp', port: 80}], 'internal-gateway', null)
    )
    objects.tcpRoutes.push(tcpRouteOf('scanners', created, {name: 'warehouse-erp', port: 80}))
    const unused = (name: string, size: string, ago: number, annotations: Record<string, string>): KubeObject => {
        const claim: KubeObject = claimOf('shop', name, size, created, 'node1')
        unbound(claim, now - ago)
        claim.metadata.annotations = annotations
        return claim
    }
    const lost: KubeObject = claimOf('shop', 'uploads-2025', '80Gi', created, 'node1')
    lost.status = {phase: 'Lost'}
    objects.claims.push(
        lost,
        unused('exports', '10Gi', 3 * HOUR, {}),
        unused('reports-archive', '30Gi', 12 * MINUTE, {'volume.kubernetes.io/storage-provisioner': 'nfs.csi.k8s.io'}),
        unused('scratch', '1Gi', 20 * SECOND, {'volume.kubernetes.io/storage-provisioner': 'nfs.csi.k8s.io'})
    )
}

/**
 * Take a node away from a workload, and let Kubernetes do what it does then: after 5 minutes a Deployment gets new pods on
 * the nodes that are left, unless its volume was on that node. The pods of a StatefulSet and of a DaemonSet are not replaced
 * @param work
 * @param site
 * @param node
 * @param lost when the node was given up
 */
export function loseNode(work: Work, site: Site, node: string, lost: number): void {
    const {plan, object} = work
    if (plan.kind === 'Job' || plan.kind === 'CronJob') return
    const left: KubeObject[] = work.pods.filter((pod: KubeObject): boolean => pod.spec.nodeName === node)
    if (!left.length) return
    for (const pod of left) leftBehind(pod, lost, site.now)
    work.rollout.unavailable = lost + SECOND
    if (plan.kind !== 'Deployment' || site.now - lost <= 5 * MINUTE) return
    const others: string[] = site.nodes.filter((some: string): boolean => some !== node)
    left.forEach((pod: KubeObject, index: number): void => {
        const replaced: number = lost + 5 * MINUTE + SECOND
        const fresh: KubeObject = podOf('Deployment', copyOf(object), `${pod.metadata.name}/again`, others[(index + plan.name.length) % others.length], replaced)
        if (plan.claim) {
            unscheduled(fresh, replaced, `0/3 nodes are available: 1 node(s) had untolerated taint {node.kubernetes.io/unreachable: }, 2 node(s) didn't match PersistentVolume's node affinity. preemption: 0/3 nodes are available: 3 Preemption is not helpful for scheduling.`)
        } else if (plan.name.length % 3) notReady(fresh, replaced + 4 * SECOND)
        work.pods.push(fresh)
    })
}
