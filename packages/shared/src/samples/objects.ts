import type {KubeObject, WorkloadKind} from '../health/index.js'

export const SECOND: number = 1000

export const MINUTE: number = 60 * SECOND

export const HOUR: number = 60 * MINUTE

export const DAY: number = 24 * HOUR

/**
 * The characters Kubernetes uses for the names it makes: no vowels, so that they form no words
 */
const ALPHABET: string = 'bcdfghjklmnpqrstvwxz2456789'

/**
 * A number from 0 up to 1 that depends on a text only
 * @param text
 */
export function chanceOf(text: string): number {
    let hash: number = 0x811c9dc5
    for (let index: number = 0; index < text.length; index++) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193)
    hash = Math.imul(hash ^ (hash >>> 15), 0x2c1b3c6d)
    hash = Math.imul(hash ^ (hash >>> 12), 0x297a2d39)
    return ((hash ^ (hash >>> 15)) >>> 0) / 2 ** 32
}

/**
 * A name as Kubernetes makes them, always the same one for a text
 * @param text
 * @param length
 * @param alphabet
 */
export function codeOf(text: string, length: number, alphabet: string = ALPHABET): string {
    let code: string = ''
    for (let index: number = 0; index < length; index++) code += alphabet[Math.floor(chanceOf(`${text}#${index}`) * alphabet.length)]
    return code
}

function hexOf(text: string, length: number): string {
    return codeOf(text, length, '0123456789abcdef')
}

export function uidOf(text: string): string {
    return [8, 4, 4, 4, 12].map((length: number, part: number): string => hexOf(`${text}/${part}`, length)).join('-')
}

/**
 * A time as Kubernetes writes it
 * @param time
 */
export function iso(time: number): string {
    return `${new Date(time).toISOString().slice(0, 19)}Z`
}

/**
 * A copy that can be changed
 * @param object
 */
export function copyOf<T>(object: T): T {
    return JSON.parse(JSON.stringify(object))
}

/**
 * Find a condition of an object, which must have it
 * @param object
 * @param type
 */
export function conditionIn(object: KubeObject, type: string): Record<string, unknown> {
    const conditions: Record<string, unknown>[] = object.status.conditions
    let condition: Record<string, unknown> | undefined = conditions.find((some: Record<string, unknown>): boolean => some.type === type)
    if (!condition) conditions.push(condition = {type: type})
    return condition
}

/**
 * Set a condition of a pod
 * @param pod
 * @param type
 * @param status
 * @param time
 * @param more
 */
export function mark(pod: KubeObject, type: string, status: 'True' | 'False' | 'Unknown', time: number, more: { reason?: string, message?: string } = {}): void {
    const condition: Record<string, unknown> = conditionIn(pod, type)
    delete condition.reason
    delete condition.message
    Object.assign(condition, {status: status, lastTransitionTime: iso(time), ...more})
}

/**
 * The hash in the names of the pods of a workload: it stands for one version of the template, and comes back with it
 * @param object
 * @param image of another version; the one of now without it
 */
export function hashOf(object: KubeObject, image: string = object.spec.template.spec.containers[0].image): string {
    const restarted: string | undefined = object.spec.template.metadata?.annotations?.[RESTARTED]
    return codeOf(`${object.metadata.namespace}/${object.metadata.name}:${image}${restarted ? `@${restarted}` : ''}`, 10)
}

/**
 * Written into the template by whoever restarts a workload: that makes it another version
 */
export const RESTARTED: string = 'kubectl.kubernetes.io/restartedAt'

const NODE_PREFIX: string = '10.89.0.'

function nodeNumber(node: string): number {
    return Number(node.replace(/\D/g, '')) || 1
}

/**
 * The address of a node, as k3nest gives them
 * @param node
 */
export function addressOf(node: string): string {
    return `${NODE_PREFIX}${10 + nodeNumber(node)}`
}

/**
 * Make a pod of a workload, which runs and is ready
 * @param kind
 * @param object the workload, or the Job
 * @param serial tells the pods of a workload apart
 * @param node
 * @param created
 * @param image of another version; the one of now without it
 */
export function podOf(kind: WorkloadKind, object: KubeObject, serial: number | string, node: string, created: number, image?: string): KubeObject {
    const {namespace, name, uid} = object.metadata
    const template: KubeObject = copyOf(object.spec.template)
    const hash: string = hashOf(object, image)
    if (image) template.spec.containers[0].image = image
    const maker: { kind: string, name: string, uid?: string, apiVersion: string } = kind === 'Deployment'
        ? {apiVersion: 'apps/v1', kind: 'ReplicaSet', name: `${name}-${hash}`, uid: uidOf(`rs/${namespace}/${name}/${hash}`)}
        : {apiVersion: kind === 'Job' ? 'batch/v1' : 'apps/v1', kind: kind, name: name, uid: uid}
    const podName: string = kind === 'StatefulSet' ? `${name}-${serial}` : `${maker.name}-${codeOf(`${namespace}/${maker.name}/${serial}`, 5)}`
    const labels: Record<string, string> = kind === 'Deployment' ? {'pod-template-hash': hash}
        : kind === 'StatefulSet' ? {'apps.kubernetes.io/pod-index': String(serial), 'controller-revision-hash': `${name}-${hash}`, 'statefulset.kubernetes.io/pod-name': podName}
            : kind === 'DaemonSet' ? {'controller-revision-hash': hash, 'pod-template-generation': '1'}
                : {'batch.kubernetes.io/job-name': name, 'job-name': name}
    const volumes: object[] = template.spec.volumes ?? []
    for (const claim of object.spec.volumeClaimTemplates ?? []) volumes.push({name: claim.metadata.name, persistentVolumeClaim: {claimName: `${claim.metadata.name}-${podName}`}})
    const started: number = created + 3 * SECOND
    const address: string = `10.42.${nodeNumber(node) - 1}.${10 + Math.floor(chanceOf(podName) * 240)}`
    const statusOf = (container: { name: string, image: string, restartPolicy?: string }, init: boolean): object => ({
        name: container.name,
        state: init && container.restartPolicy !== 'Always'
            ? {terminated: {exitCode: 0, reason: 'Completed', startedAt: iso(started), finishedAt: iso(started + 2 * SECOND), containerID: `containerd://${hexOf(`${podName}/${container.name}`, 64)}`}}
            : {running: {startedAt: iso(started)}},
        lastState: {},
        ready: true,
        restartCount: 0,
        image: container.image,
        imageID: `${container.image.split('@')[0].replace(/:[^/:]*$/, '')}@sha256:${hexOf(container.image, 64)}`,
        containerID: `containerd://${hexOf(`${podName}/${container.name}`, 64)}`,
        started: !init || container.restartPolicy === 'Always'
    })
    const pod: KubeObject = {
        metadata: {
            name: podName,
            namespace: namespace,
            uid: uidOf(`pod/${namespace}/${podName}/${created}`),
            creationTimestamp: iso(created),
            labels: {...template.metadata?.labels, ...labels},
            ownerReferences: [{...maker, controller: true, blockOwnerDeletion: true} as NonNullable<KubeObject['metadata']['ownerReferences']>[number]]
        },
        spec: {...template.spec, ...(volumes.length ? {volumes: volumes} : {}), nodeName: node},
        status: {
            phase: 'Running',
            conditions: ['PodReadyToStartContainers', 'Initialized', 'Ready', 'ContainersReady', 'PodScheduled'].map((type: string): object => ({
                type: type, status: 'True', lastProbeTime: null, lastTransitionTime: iso(type === 'PodScheduled' ? created : type.includes('Ready') ? started + 8 * SECOND : started)
            })),
            hostIP: addressOf(node),
            podIP: address,
            podIPs: [{ip: address}],
            startTime: iso(created),
            containerStatuses: template.spec.containers.map((container: { name: string, image: string }): object => statusOf(container, false)),
            qosClass: 'Burstable'
        }
    }
    if (template.metadata?.annotations) pod.metadata.annotations = template.metadata.annotations
    if (template.spec.initContainers) pod.status.initContainerStatuses = template.spec.initContainers.map((container: { name: string, image: string }): object => statusOf(container, true))
    return pod
}

/**
 * A pod whose containers do not run, and why
 * @param pod
 * @param reason
 * @param message
 * @param since
 * @param more the restarts and the last end, for a container that ran before
 */
export function waits(pod: KubeObject, reason: string, message: string | undefined, since: number, more: { restartCount?: number, lastState?: object } = {}): void {
    const [status] = pod.status.containerStatuses
    const {name, image} = status
    Object.assign(status, {state: {waiting: {reason: reason, ...(message ? {message: message} : {})}}, ready: false, started: false, restartCount: 0, ...more})
    if (!more.restartCount) {
        delete status.containerID
        status.image = image
        status.imageID = ''
        pod.status.phase = 'Pending'
    }
    for (const type of ['Ready', 'ContainersReady']) mark(pod, type, 'False', since, {reason: 'ContainersNotReady', message: `containers with unready status: [${name}]`})
}

/**
 * A pod that runs without being ready
 * @param pod
 * @param since
 */
export function notReady(pod: KubeObject, since: number): void {
    const [status] = pod.status.containerStatuses
    status.ready = false
    for (const type of ['Ready', 'ContainersReady']) mark(pod, type, 'False', since, {reason: 'ContainersNotReady', message: `containers with unready status: [${status.name}]`})
}

/**
 * A pod that was not given a node
 * @param pod
 * @param since
 * @param message why, when the scheduler has tried
 */
export function unscheduled(pod: KubeObject, since: number, message?: string): void {
    delete pod.spec.nodeName
    const scheduled: object = message
        ? {type: 'PodScheduled', status: 'False', lastProbeTime: null, lastTransitionTime: iso(since), reason: 'Unschedulable', message: message}
        : {type: 'PodScheduled', status: 'False', lastProbeTime: null, lastTransitionTime: iso(since)}
    pod.status = {phase: 'Pending', conditions: [scheduled], qosClass: 'Burstable'}
}

/**
 * A pod that was given its node a short while ago: its volumes are made ready, or its image is pulled
 * @param pod
 * @param since
 * @param step
 */
export function preparing(pod: KubeObject, since: number, step: 'volumes' | 'image'): void {
    waits(pod, 'ContainerCreating', undefined, since)
    mark(pod, 'PodScheduled', 'True', since)
    mark(pod, 'PodReadyToStartContainers', step === 'image' ? 'True' : 'False', since)
}

/**
 * A pod whose container ended and was started again
 * @param pod
 * @param times altogether
 * @param at when it ended the last time
 * @param end
 */
export function restartedPod(pod: KubeObject, times: number, at: number, end: { exitCode: number, reason: string, message?: string }): void {
    const [status] = pod.status.containerStatuses
    Object.assign(status, {restartCount: times, lastState: lastStateOf(pod, at, end), state: {running: {startedAt: iso(at + SECOND)}}})
    for (const type of ['Ready', 'ContainersReady']) mark(pod, type, 'True', at + 9 * SECOND)
}

/**
 * How a container ended the last time
 * @param pod
 * @param at
 * @param end
 */
export function lastStateOf(pod: KubeObject, at: number, end: { exitCode: number, reason: string, message?: string }): object {
    return {terminated: {...end, startedAt: iso(at - 40 * SECOND), finishedAt: iso(at), containerID: `containerd://${hexOf(`${pod.metadata.name}/${at}`, 64)}`}}
}

/**
 * A pod that was asked to end
 * @param pod
 * @param at when it was asked
 */
export function ending(pod: KubeObject, at: number): void {
    const grace: number = pod.spec.terminationGracePeriodSeconds ?? 30
    pod.metadata.deletionTimestamp = iso(at + grace * SECOND)
    Object.assign(pod.metadata, {deletionGracePeriodSeconds: grace})
}

/**
 * A pod on a node that does not answer any more. What its containers do is still what was true before
 * @param pod
 * @param lost when the node was given up
 * @param now
 */
export function leftBehind(pod: KubeObject, lost: number, now: number): void {
    mark(pod, 'Ready', 'False', lost + SECOND)
    //After 5 minutes Kubernetes asks the pods to end, all but those of the DaemonSets. Nobody is there to do it
    const daemon: boolean = pod.metadata.ownerReferences?.[0].kind === 'DaemonSet'
    if (!daemon && now - lost > 5 * MINUTE) ending(pod, lost + 5 * MINUTE)
}

/**
 * How long a Deployment waits for progress before it gives up
 */
const PATIENCE: number = 10 * MINUTE

/**
 * What is true of the rollout of a Deployment, beside its pods
 */
export interface Rollout {
    /**
     * When it last made progress
     */
    changed: number
    /**
     * Since when too few of its pods serve
     */
    unavailable?: number
    refused?: string
}

/**
 * Write the status of a workload as its controller would, from its pods
 * @param kind
 * @param object
 * @param pods those that have not ended
 * @param rollout
 * @param nodes how many nodes a DaemonSet is meant for
 * @param now
 */
export function settle(kind: WorkloadKind, object: KubeObject, pods: KubeObject[], rollout: Rollout, nodes: number, now: number): void {
    const present: KubeObject[] = pods.filter((pod: KubeObject): boolean => !pod.metadata.deletionTimestamp && pod.status.phase !== 'Failed')
    const ready: number = present.filter((pod: KubeObject): boolean => conditionIn(pod, 'Ready').status === 'True').length
    const hash: string = hashOf(object)
    const updated: number = present.filter((pod: KubeObject): boolean => [pod.metadata.labels?.['pod-template-hash'], pod.metadata.labels?.['controller-revision-hash']].some((label: string | undefined): boolean => !!label?.endsWith(hash))).length
    const generation: number = object.metadata.generation ?? 1
    if (kind === 'DaemonSet') {
        object.status = {
            currentNumberScheduled: present.length, desiredNumberScheduled: nodes, numberMisscheduled: 0, numberReady: ready, observedGeneration: generation,
            updatedNumberScheduled: updated, ...(ready ? {numberAvailable: ready} : {}), ...(nodes > ready ? {numberUnavailable: nodes - ready} : {})
        }
        return
    }
    const wanted: number = object.spec.replicas
    if (kind === 'StatefulSet') {
        object.status = {
            observedGeneration: generation, replicas: present.length, readyReplicas: ready, availableReplicas: ready, currentReplicas: present.length, updatedReplicas: updated,
            currentRevision: `${object.metadata.name}-${hash}`, updateRevision: `${object.metadata.name}-${hash}`, collisionCount: 0
        }
        return
    }
    const created: string = object.metadata.creationTimestamp!
    const spared: string | number = object.spec.strategy.rollingUpdate?.maxUnavailable ?? 0
    const enough: boolean = ready >= wanted - (typeof spared === 'number' ? spared : Math.floor(wanted * parseInt(spared) / 100))
    const done: boolean = updated >= wanted && present.length <= updated && ready >= updated
    const set: string = `ReplicaSet "${object.metadata.name}-${hash}"`
    //What breaks later does not undo that the rollout was finished
    const finished: boolean = done || (rollout.unavailable !== undefined && rollout.unavailable > rollout.changed)
    const givenUp: string | undefined = !finished && now - rollout.changed > PATIENCE ? iso(rollout.changed + PATIENCE) : undefined
    const progress: object = givenUp
        ? {status: 'False', reason: 'ProgressDeadlineExceeded', message: `${set} has timed out progressing.`, lastUpdateTime: givenUp, lastTransitionTime: givenUp}
        : {
            status: 'True', reason: finished ? 'NewReplicaSetAvailable' : 'ReplicaSetUpdated',
            message: finished ? `${set} has successfully progressed.` : `${set} is progressing.`, lastUpdateTime: iso(rollout.changed), lastTransitionTime: created
        }
    object.status = {
        observedGeneration: generation,
        ...(present.length ? {replicas: present.length} : {}),
        ...(updated ? {updatedReplicas: updated} : {}),
        ...(ready ? {readyReplicas: ready, availableReplicas: ready} : {}),
        ...(wanted > ready ? {unavailableReplicas: wanted - ready} : {}),
        conditions: [
            enough
                ? {type: 'Available', status: 'True', reason: 'MinimumReplicasAvailable', message: 'Deployment has minimum availability.', lastUpdateTime: created, lastTransitionTime: created}
                : {
                    type: 'Available', status: 'False', reason: 'MinimumReplicasUnavailable', message: 'Deployment does not have minimum availability.',
                    lastUpdateTime: iso(rollout.unavailable ?? rollout.changed), lastTransitionTime: iso(rollout.unavailable ?? rollout.changed)
                },
            {type: 'Progressing', ...progress},
            ...(rollout.refused ? [{
                type: 'ReplicaFailure', status: 'True', reason: 'FailedCreate', message: rollout.refused, lastUpdateTime: iso(rollout.changed), lastTransitionTime: iso(rollout.changed)
            }] : [])
        ]
    }
}

/**
 * Make a warning, as core/v1 has them
 * @param about
 * @param reason
 * @param message
 * @param count
 * @param first
 * @param last
 */
export function warningOf(about: { kind: string, object: KubeObject }, reason: string, message: string, count: number, first: number, last: number): KubeObject {
    const {namespace, name, uid} = about.object.metadata
    const source: string = ['FailedScheduling'].includes(reason) ? 'default-scheduler'
        : ['FailedCreate', 'BackoffLimitExceeded', 'DeadlineExceeded'].includes(reason) ? `${about.kind.toLowerCase()}-controller`
            : about.kind === 'PersistentVolumeClaim' ? 'persistentvolume-controller' : 'kubelet'
    return {
        metadata: {name: `${name}.${hexOf(`${name}/${reason}/${first}`, 16)}`, namespace: namespace ?? 'default', uid: uidOf(`event/${namespace}/${name}/${reason}/${first}`), creationTimestamp: iso(first)},
        involvedObject: {kind: about.kind, namespace: namespace, name: name, uid: uid},
        reason: reason,
        message: message,
        type: 'Warning',
        count: count,
        firstTimestamp: iso(first),
        lastTimestamp: iso(last),
        eventTime: null,
        source: {component: source, ...(source === 'kubelet' && about.object.spec?.nodeName ? {host: about.object.spec.nodeName} : {})},
        reportingComponent: source,
        reportingInstance: about.object.spec?.nodeName ?? ''
    }
}

/**
 * What a pod uses, as metrics-server tells it
 * @param pod
 * @param now
 * @param share of its memory limit; some plausible one without it
 */
export function metricsOf(pod: KubeObject, now: number, share?: number): KubeObject {
    const {name, namespace, labels, creationTimestamp} = pod.metadata
    return {
        metadata: {name: name, namespace: namespace, labels: labels, creationTimestamp: iso(now)},
        timestamp: iso(now),
        window: '15.2s',
        containers: pod.spec.containers.map((container: { name: string, resources?: { limits?: { memory?: string } } }): object => {
            const chance: number = chanceOf(`${name}/${container.name}/${creationTimestamp}`)
            const limit: number = Number(container.resources?.limits?.memory?.replace('Mi', '') ?? 128)
            return {name: container.name, usage: {cpu: `${Math.round((2 + chance * 60) * 1e6)}n`, memory: `${Math.round(limit * 1024 * (share ?? 0.25 + chance * 0.45))}Ki`}}
        })
    }
}
