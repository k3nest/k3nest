import {byName, conditionOf, controllerOf, createdOf, earlier, isoOf, later, MINUTE, timeOf, type Condition, type Owner} from './kube.js'
import {hasEnded, judgePod, PATIENCE} from './pods.js'
import {because, isNode, reasonInfo, reasonRank, type Judgement, type ReasonCode} from './reasons.js'
import type {Surroundings} from './surroundings.js'
import type {KubeObject, Mark, WorkloadKind} from './types.js'
import {violationIn} from '../security/index.js'

/**
 * How long a workload may take to start for the first time, where Kubernetes sets no limit: its own default for a Deployment
 */
const START_DEADLINE: number = 10 * MINUTE

/**
 * The kinds that keep pods running
 */
export type ServingKind = 'Deployment' | 'StatefulSet' | 'DaemonSet'

/**
 * A pod, and how it was judged
 */
export interface JudgedPod {
    pod: KubeObject
    judgement: Judgement
}

/**
 * What is found out about a workload: its mark, and what is needed to see which troubles have one cause
 */
export interface WorkloadJudgement extends Judgement {
    /**
     * The nodes that are gone and that a pod of it is on, or is tied to
     */
    lostNodes: string[]
    /**
     * What else is wrong with it, when a lost node is what is told or tells only half of it
     */
    other?: Judgement
}

/**
 * How many pods there are and should be
 */
export interface Replicas {
    wanted: number
    ready: number
    available: number
    /**
     * Of the new version
     */
    updated: number
    total: number
}

/**
 * Whether something is a k3s load balancer (a DaemonSet named svclb-...). It belongs to its Service, and is no application
 * @param object
 */
export function balancedServiceOf(object: KubeObject): { namespace: string, name: string } | undefined {
    const labels: Record<string, string> = object.metadata.labels ?? {}
    const name: string | undefined = labels['svccontroller.k3s.cattle.io/svcname']
    return name ? {namespace: labels['svccontroller.k3s.cattle.io/svcnamespace'] ?? '', name: name} : undefined
}

/**
 * The workload a pod belongs to, as far as its owner tells: for a Deployment the ReplicaSet between them is taken away, for
 * a CronJob it is the Job
 * @param pod
 */
export function workloadOf(pod: KubeObject): Owner | undefined {
    const owner: Owner | undefined = controllerOf(pod)
    const hash: string | undefined = pod.metadata.labels?.['pod-template-hash']
    //A ReplicaSet someone made by hand has no such label
    if (owner?.kind === 'ReplicaSet' && hash && owner.name.endsWith(`-${hash}`)) return {kind: 'Deployment', name: owner.name.slice(0, -hash.length - 1)}
    return owner && {kind: owner.kind, name: owner.name}
}

/**
 * How many pods a workload has and should have, from its own status
 * @param kind
 * @param object
 */
export function replicasOf(kind: ServingKind, object: KubeObject): Replicas {
    const status: Record<string, number | undefined> = object.status ?? {}
    if (kind === 'DaemonSet') return {
        wanted: status.desiredNumberScheduled ?? 0,
        ready: status.numberReady ?? 0,
        available: status.numberAvailable ?? 0,
        updated: status.updatedNumberScheduled ?? 0,
        total: status.currentNumberScheduled ?? 0
    }
    return {
        wanted: object.spec?.replicas ?? 1,
        ready: status.readyReplicas ?? 0,
        available: status.availableReplicas ?? 0,
        updated: status.updatedReplicas ?? 0,
        total: status.replicas ?? 0
    }
}

/**
 * Whether a rollout is not finished yet
 * @param kind
 * @param object
 * @param replicas
 */
export function isRolling(kind: ServingKind, object: KubeObject, replicas: Replicas = replicasOf(kind, object)): boolean {
    const {spec, status} = object
    if (spec?.paused) return false
    if ((status?.observedGeneration ?? 0) < (object.metadata.generation ?? 0)) return true
    if (kind === 'Deployment') {
        //This reason stays when the rollout is done, so that one that was scaled, or lost a pod, is not taken for one
        const done: boolean = conditionOf(object, 'Progressing')?.reason === 'NewReplicaSetAvailable'
        return replicas.total > replicas.updated
            || (replicas.updated < replicas.wanted && (!done || spec?.strategy?.type === 'Recreate'))
            || (replicas.available < replicas.updated && !done)
    }
    const strategy: { type?: string, rollingUpdate?: { partition?: number } } = spec?.updateStrategy ?? {}
    //The pods get the new version when someone deletes them: nothing is under way
    if (strategy.type === 'OnDelete') return false
    if (kind === 'DaemonSet') return replicas.updated < replicas.wanted
    if (status.updateRevision === status.currentRevision) return false
    const partition: number = strategy.rollingUpdate?.partition ?? 0
    return partition === 0 || replicas.updated < replicas.wanted - partition
}

/**
 * Whether it starts for the first time: it has never served
 */
function isFirstStart(kind: ServingKind, object: KubeObject, around: Surroundings): boolean {
    const created: number = timeOf(createdOf(object))
    if (kind !== 'Deployment') return around.now - created < START_DEADLINE
    const available: Condition | undefined = conditionOf(object, 'Available')
    if (available && !(available.status === 'False' && timeOf(available.lastTransitionTime) - created < MINUTE)) return false
    //A Deployment says itself when it took too long
    return conditionOf(object, 'Progressing') ? isRolling(kind, object, replicasOf(kind, object)) : around.now - created < START_DEADLINE
}

/**
 * Pods that are in trouble for the same reason, and the one that stands for them
 */
interface Cause extends JudgedPod {
    count: number
}

/**
 * The cause that is told, of the pods with the worst mark: what most of them have, and what stands first in REASONS when
 * there are as many. A node that is gone comes last, because it has a place of its own
 */
function causeOf(pods: JudgedPod[]): Cause | undefined {
    const severity: Partial<Record<Mark, number>> = {failed: 3, warning: 2, unknown: 1}
    const causes: Map<string, Cause> = new Map()
    for (const judged of pods) {
        if (!severity[judged.judgement.mark]) continue
        const key: string = `${judged.judgement.mark}:${judged.judgement.reason?.code}`
        const known: Cause | undefined = causes.get(key)
        if (!known) causes.set(key, {...judged, count: 1})
        else causes.set(key, {...(standsFor(judged, known) ? judged : known), count: known.count + 1})
    }
    return [...causes.values()].sort((a: Cause, b: Cause): number =>
        severity[b.judgement.mark]! - severity[a.judgement.mark]!
        || Number(isNode(a.judgement)) - Number(isNode(b.judgement))
        || b.count - a.count
        || reasonRank(a.judgement.reason?.code) - reasonRank(b.judgement.reason?.code))[0]
}

/**
 * Whether a pod tells more about a cause than another: it restarted more often, or has been so for longer
 */
function standsFor(a: JudgedPod, b: JudgedPod): boolean {
    const restarts = (judged: JudgedPod): number => Number(judged.judgement.reason?.params?.restarts ?? 0)
    const since = (judged: JudgedPod): number => timeOf(judged.judgement.since ?? createdOf(judged.pod)) || 0
    return ((restarts(a) - restarts(b)) || (since(b) - since(a)) || byName(b.pod.metadata.name, a.pod.metadata.name)) > 0
}

/**
 * The pods of a workload that count: without the ones that ended and were replaced, judged
 * @param pods
 * @param around
 */
export function judgePods(pods: KubeObject[], around: Surroundings): JudgedPod[] {
    return pods.filter((pod: KubeObject): boolean => !hasEnded(pod)).map((pod: KubeObject): JudgedPod => ({pod: pod, judgement: judgePod(pod, around)}))
}

/**
 * Whether a pod finds no node because of one that is gone: it takes the place of a pod there, or its volume is there
 */
function suffersFromLost(judgement: Judgement, replacesLost: boolean, around: Surroundings): boolean {
    if (!around.lost.size || judgement.reason?.code !== 'unschedulable') return false
    const raw: string = judgement.reason.raw ?? ''
    return replacesLost || (/volume node affinity|PersistentVolume/i.test(raw) && /node\.kubernetes\.io\/(unreachable|not-ready)/.test(raw))
}

/**
 * The troubles of the pods of a workload, with the ones that come from a lost node traced back to it
 */
export function troublesOf(pods: JudgedPod[], missing: number, around: Surroundings): { cause?: Cause, other?: Cause, nodes: string[] } {
    const isLost = (judged: JudgedPod): boolean => judged.judgement.mark === 'unknown'
    const lost: string | undefined = pods.find(isLost)?.pod.spec.nodeName
    const nodes: Set<string> = new Set()
    const traced: JudgedPod[] = []
    for (const judged of pods) {
        if (isLost(judged)) {
            //What is left on a lost node after it was replaced elsewhere is no trouble of the workload any more
            if (missing <= 0 && judged.pod.metadata.deletionTimestamp) continue
            nodes.add(judged.pod.spec.nodeName)
            traced.push(judged)
        } else if (suffersFromLost(judged.judgement, lost !== undefined, around)) {
            const node: string = lost ?? [...around.lost.keys()][0]
            nodes.add(node)
            traced.push({pod: judged.pod, judgement: {...around.lost.get(node)!, mark: judged.judgement.mark}})
        } else traced.push(judged)
    }
    return {
        cause: causeOf(traced),
        other: nodes.size ? causeOf(traced.filter((judged: JudgedPod): boolean => !isNode(judged.judgement))) : undefined,
        nodes: [...nodes].sort(byName)
    }
}

/**
 * A DaemonSet has a pod on each node, so that when as many are missing as nodes are lost, it is those. Of the other kinds
 * nobody can tell without their pods
 */
function troublesWithoutPods(kind: ServingKind, missing: number, around: Surroundings): ReturnType<typeof troublesOf> {
    if (kind !== 'DaemonSet' || missing <= 0 || missing !== around.lost.size) return {nodes: []}
    const [[, judgement]]: [string, Judgement][] = [...around.lost]
    return {cause: {pod: {metadata: {name: ''}}, judgement: {...judgement, mark: 'unknown'}, count: missing}, nodes: [...around.lost.keys()]}
}

function isReady(pod: KubeObject): boolean {
    return conditionOf(pod, 'Ready')?.status === 'True'
}

/**
 * Judge a workload that keeps pods running. Its numbers come from its own status, the reason from its pods, when they are
 * loaded. Without them an outage is told all the same, but a pod that fails while others serve is only a warning
 * @param kind
 * @param object
 * @param pods the ones that count, judged; undefined when they are not loaded
 * @param around
 */
export function judgeServing(kind: ServingKind, object: KubeObject, pods: JudgedPod[] | undefined, around: Surroundings): WorkloadJudgement {
    const replicas: Replicas = replicasOf(kind, object)
    const {wanted, ready, available, updated} = replicas
    const missing: number = wanted - available
    const availability: Condition | undefined = conditionOf(object, 'Available')
    const unavailableSince: string | undefined = availability?.status === 'False' ? availability.lastTransitionTime : undefined
    const {cause, other, nodes} = pods ? troublesOf(pods, missing, around) : troublesWithoutPods(kind, missing, around)
    const say = (mark: Mark, code: ReasonCode, since?: string, raw?: string, params?: Record<string, string | number | undefined>): WorkloadJudgement => ({
        mark: mark,
        reason: because(code, {...params, ready: ready, wanted: wanted}, raw),
        since: since,
        lostNodes: nodes,
        other: other?.judgement
    })
    //Of a container that ends again and again only the last time is known. Too few pods serve since its first one
    const tell = (mark: Mark, {reason, since}: Judgement): WorkloadJudgement =>
        say(mark, reason!.code as ReasonCode, missing > 0 && mark !== 'progress' ? earlier(since, unavailableSince) : since, reason!.raw, reason!.params)

    if (kind !== 'DaemonSet' && wanted === 0) return say('idle', 'stopped')
    if (object.status?.observedGeneration === undefined) {
        const created: string | undefined = createdOf(object)
        return around.now - timeOf(created) < PATIENCE ? say('progress', 'starting', created) : say('unknown', 'noStatus', created)
    }
    if (wanted === 0) return say('idle', 'fitsNoNode')

    const down: boolean = available === 0
    const rolling: boolean = isRolling(kind, object, replicas)
    const progress: Condition | undefined = conditionOf(object, 'Progressing')
    const refusal: Condition | undefined = conditionOf(object, 'ReplicaFailure')

    //A start, or a rollout that takes all pods away before it makes new ones
    const replacesAll: boolean = kind === 'Deployment' ? object.spec?.strategy?.type === 'Recreate' : wanted === 1
    const first: boolean = isFirstStart(kind, object, around)
    const expected: boolean = first || (rolling && replacesAll && (kind === 'Deployment' || !!pods))

    if (cause?.judgement.mark === 'failed') return tell('failed', cause.judgement)
    //Before the rollout that was given up: this is why it was
    if (refusal?.status === 'True') {
        const {code, params} = refusalOf(refusal.message ?? '')
        return say('failed', code, refusal.lastTransitionTime, refusal.message, params)
    }
    if (progress?.status === 'False') {
        if (cause && !isNode(cause.judgement)) return tell('failed', cause.judgement)
        return say('failed', 'rolloutStuck', earlier(progress.lastTransitionTime, unavailableSince), progress.message, {updated: updated})
    }
    const coming: JudgedPod[] = (pods ?? [])
        .filter(({pod, judgement}: JudgedPod): boolean => judgement.mark === 'progress' && !pod.metadata.deletionTimestamp)
    const start = (): WorkloadJudgement => {
        const pod: JudgedPod | undefined = [...coming].sort((a: JudgedPod, b: JudgedPod): number => standsFor(a, b) ? -1 : 1)[0]
        return pod ? tell('progress', pod.judgement) : say('progress', 'starting', unavailableSince)
    }
    if (down && cause && !first) return tell('failed', cause.judgement)
    if (down && !expected) {
        //The minute after the pods were replaced, or after it was started again by hand. From then on it is an outage
        const since: string | undefined = unavailableSince ?? (pods ? lastChangeOf(pods) : undefined)
        const recent: boolean = around.now - timeOf(since) < PATIENCE
        if (rolling && coming.length) return say('progress', 'updating', since, undefined, {updated: updated})
        if (ready > 0 || recent) return start()
        return say('failed', 'noneRunning', since)
    }
    //Each pod of a DaemonSet is the only one on its node: nothing serves there
    if (cause) return tell(kind === 'DaemonSet' && missing > 0 && !isNode(cause.judgement) && !isReady(cause.pod) ? 'failed' : 'warning', cause.judgement)
    if (rolling && !first) return say('progress', 'updating', undefined, undefined, {updated: updated})
    if (down) return start()
    if (missing > 0) {
        if (first || coming.length || ready >= wanted || (kind === 'DaemonSet' && !pods && missing <= around.joining.size)) return start()
        return say('warning', 'partlyRunning', unavailableSince)
    }
    //A container ended a short while ago, and all is well again: that is told, without a trouble
    const [again]: JudgedPod[] = (pods ?? []).filter(({judgement}: JudgedPod): boolean => judgement.mark === 'ok' && !!judgement.reason).sort((a: JudgedPod, b: JudgedPod): number => standsFor(a, b) ? -1 : 1)
    return again ? tell('ok', again.judgement) : {mark: 'ok', lostNodes: nodes, other: other?.judgement}
}

/**
 * Why no pod could be made, from the message of the controller
 * @param message
 */
export function refusalOf(message: string): { code: 'quotaReached' | 'podsForbidden' | 'podsRefused', params?: Record<string, string | undefined> } {
    const quota: string | undefined = message.match(/exceeded quota: ([^,\s]+)/)?.[1] ?? message.match(/failed quota: ([^:\s]+)/)?.[1]
    if (quota) return {code: 'quotaReached', params: {quota: quota, resource: message.match(/requested: ([\w./-]+)=/)?.[1]}}
    const violation = violationIn(message)
    return violation ? {code: 'podsForbidden', params: {what: violation.what.join(', ')}} : {code: 'podsRefused'}
}

/**
 * When something last happened to the pods: one was made, was asked to end, or is ready or not any more. The status of the
 * workload follows a moment later
 */
function lastChangeOf(pods: JudgedPod[]): string | undefined {
    return pods.flatMap(({pod}: JudgedPod): (string | undefined)[] =>
        [createdOf(pod), pod.metadata.deletionTimestamp, conditionOf(pod, 'Ready')?.lastTransitionTime]).reduce(later, undefined)
}

/**
 * When a workload was last rolled out. A Deployment keeps it. Of the others only the pods tell: the oldest one of the newest
 * version was made when its rollout began, as long as one from then is left
 * @param kind
 * @param object
 * @param pods
 */
export function changedAt(kind: WorkloadKind, object: KubeObject, pods: KubeObject[] | undefined): string | undefined {
    if (kind === 'Deployment') {
        const progress: Condition | undefined = conditionOf(object, 'Progressing')
        if (progress?.reason !== 'ProgressDeadlineExceeded' || !progress.lastUpdateTime) return progress?.lastUpdateTime ?? createdOf(object)
        //Now it is the time it was given up: so long after the last progress
        return isoOf(timeOf(progress.lastUpdateTime) - (object.spec?.progressDeadlineSeconds ?? 600) * 1000)
    }
    if (kind !== 'StatefulSet' && kind !== 'DaemonSet') return undefined
    const begun: Map<string, string | undefined> = new Map()
    for (const pod of pods ?? []) {
        const version: string = pod.metadata.labels?.['controller-revision-hash'] ?? ''
        begun.set(version, earlier(begun.get(version), createdOf(pod)))
    }
    return [...begun.values()].reduce(later, undefined)
}

/**
 * Whether there is an earlier version to go back to
 * @param kind
 * @param object
 */
export function canRollBack(kind: WorkloadKind, object: KubeObject): boolean {
    if (kind === 'Deployment') return Number(object.metadata.annotations?.['deployment.kubernetes.io/revision'] ?? 1) > 1
    return kind === 'StatefulSet' && object.status?.currentRevision !== object.status?.updateRevision
}

/**
 * What helps with a reason, at most two things
 * @param code
 * @param rollback whether there is an earlier version
 */
export function actionsFor(code: string, rollback: boolean): readonly ('logs' | 'rollback' | 'restart' | 'events' | 'node' | 'storage')[] {
    return (reasonInfo(code)?.actions ?? []).filter((action: string): boolean => action !== 'rollback' || rollback).slice(0, 2)
}
