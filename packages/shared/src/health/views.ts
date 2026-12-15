import {byName, conditionOf, controllerOf, createdOf, keyOf, timeOf, type Owner} from './kube.js'
import {judgeCronJob, judgeJob, scheduleOf, type Run} from './jobs.js'
import {applicationOf, DESCRIPTION, layerOf} from './layers.js'
import {podView} from './pods.js'
import type {Surroundings} from './surroundings.js'
import type {KubeObject, WorkloadKind, WorkloadView} from './types.js'
import {
    changedAt, isRolling, judgePods, judgeServing, replicasOf, workloadOf, type JudgedPod, type Replicas, type ServingKind, type WorkloadJudgement
} from './workloads.js'

/**
 * A workload with all that was found out about it
 */
export interface JudgedWorkload {
    kind: WorkloadKind
    object: KubeObject
    view: WorkloadView
    judgement: WorkloadJudgement
    /**
     * Whether its pods are loaded
     */
    certain: boolean
}

/**
 * The tag of an image, or the start of its digest
 * @param image
 */
export function tagOf(image: string): string {
    const [name, digest] = image.split('@')
    const tag: string | undefined = name.split('/').pop()!.split(':')[1]
    return tag ?? (digest ? digest.replace(/^sha256:/, '').slice(0, 12) : image ? 'latest' : '')
}

/**
 * The pods and the runs of the workloads, found by whom they belong to
 */
export interface Belongings {
    /**
     * @param namespace
     * @param kind
     * @param name
     */
    podsOf(namespace: string | undefined, kind: string, name: string): KubeObject[]
    /**
     * The Jobs a CronJob made
     * @param namespace
     * @param name of the CronJob
     */
    runsOf(namespace: string | undefined, name: string): KubeObject[]
}

/**
 * Sort pods and Jobs by the workload they belong to
 * @param pods
 * @param jobs
 */
export function belongings(pods: readonly KubeObject[], jobs: readonly KubeObject[]): Belongings {
    const owned: Map<string, KubeObject[]> = new Map()
    const put = (key: string, object: KubeObject): void => {
        const known: KubeObject[] | undefined = owned.get(key)
        if (known) known.push(object)
        else owned.set(key, [object])
    }
    for (const pod of pods) {
        const owner: Owner | undefined = workloadOf(pod)
        if (owner) put(`${owner.kind}:${keyOf(pod.metadata.namespace, owner.name)}`, pod)
    }
    for (const job of jobs) {
        const owner: Owner | undefined = controllerOf(job)
        if (owner?.kind === 'CronJob') put(`run:${keyOf(job.metadata.namespace, owner.name)}`, job)
    }
    //The same for any order of the lists
    for (const some of owned.values()) some.sort((a: KubeObject, b: KubeObject): number => byName(a.metadata.name, b.metadata.name))
    return {
        podsOf: (namespace: string | undefined, kind: string, name: string): KubeObject[] => owned.get(`${kind}:${keyOf(namespace, name)}`) ?? [],
        runsOf: (namespace: string | undefined, name: string): KubeObject[] => owned.get(`run:${keyOf(namespace, name)}`) ?? []
    }
}

/**
 * What is judged, its numbers, and its pods
 */
interface Parts {
    judgement: WorkloadJudgement
    ready: number
    wanted: number
    pods: JudgedPod[]
}

function partsOfServing(kind: ServingKind, object: KubeObject, pods: KubeObject[] | undefined, around: Surroundings): Parts {
    const {ready, wanted}: Replicas = replicasOf(kind, object)
    const judged: JudgedPod[] | undefined = pods && judgePods(pods, around)
    return {judgement: judgeServing(kind, object, judged, around), ready: ready, wanted: wanted, pods: judged ?? []}
}

/**
 * The pods of a job that count, and the last one when it failed: its log is what one wants to read
 */
function podsOfJob(pods: KubeObject[], around: Surroundings): JudgedPod[] {
    const judged: JudgedPod[] = judgePods(pods, around)
    const newest: KubeObject | undefined = [...pods].sort((a: KubeObject, b: KubeObject): number =>
        (timeOf(createdOf(b)) - timeOf(createdOf(a))) || byName(a.metadata.name, b.metadata.name))[0]
    if (newest?.status?.phase === 'Failed') judged.push({pod: newest, judgement: {mark: 'failed', reason: podView(newest, around).reason}})
    return judged
}

function partsOf(kind: WorkloadKind, object: KubeObject, belongs: Belongings, certain: boolean, around: Surroundings): Parts {
    const {namespace, name} = object.metadata
    const podsOf = (some: KubeObject): KubeObject[] => belongs.podsOf(namespace, 'Job', some.metadata.name)
    if (kind === 'Job') {
        const pods: KubeObject[] = podsOf(object)
        return {
            judgement: judgeJob(object, certain ? pods : undefined, around),
            ready: object.status?.succeeded ?? 0,
            wanted: object.spec?.completions ?? object.spec?.parallelism ?? 1,
            pods: podsOfJob(pods, around)
        }
    }
    if (kind === 'CronJob') {
        const runs: KubeObject[] = belongs.runsOf(namespace, name)
        const active: string[] = (object.status?.active ?? []).map((run: { name: string }): string => run.name)
        const running: Run[] = runs.filter((run: KubeObject): boolean => active.includes(run.metadata.name))
            .map((run: KubeObject): Run => ({job: run, pods: certain ? podsOf(run) : undefined}))
        return {
            judgement: judgeCronJob(object, running, around),
            ready: active.length,
            wanted: active.length,
            pods: podsOfJob(runs.flatMap(podsOf), around)
        }
    }
    return partsOfServing(kind, object, certain ? belongs.podsOf(namespace, kind, name) : undefined, around)
}

/**
 * Judge a workload, and make what the pages show of it. Whether a Service or an Ingress leads to it is added by the overview
 * @param kind
 * @param object
 * @param belongs its pods, and for a CronJob its runs
 * @param certain whether the pods of its namespace are loaded. Without them less is found
 * @param around
 */
export function judgeWorkload(kind: WorkloadKind, object: KubeObject, belongs: Belongings, certain: boolean, around: Surroundings): JudgedWorkload {
    const {judgement, ready, wanted, pods} = partsOf(kind, object, belongs, certain, around)
    const template: KubeObject | undefined = kind === 'CronJob' ? object.spec?.jobTemplate?.spec?.template : object.spec?.template
    const images: string[] = (template?.spec?.containers ?? []).map((container: { image?: string }): string => container.image ?? '')
    const changed: string | undefined = changedAt(kind, object, pods.map(({pod}: JudgedPod): KubeObject => pod))
    const nodes: (string | undefined)[] = pods.map(({pod}: JudgedPod): string | undefined => pod.spec?.nodeName)
    const layer: string | undefined = layerOf(object)
    const application: string | undefined = applicationOf(object)
    const view: WorkloadView = {
        kind: kind,
        namespace: object.metadata.namespace ?? '',
        name: object.metadata.name,
        mark: judgement.mark,
        ready: ready,
        wanted: wanted,
        images: images,
        tag: tagOf(images[0] ?? ''),
        service: false,
        entry: false,
        nodes: [...new Set(nodes)].filter((node: string | undefined): node is string => !!node).sort(byName),
        pods: pods.map(({pod, judgement: found}: JudgedPod): WorkloadView['pods'][number] => podView(pod, around, found))
            .sort((a: { name: string }, b: { name: string }): number => byName(a.name, b.name))
    }
    const description: string | undefined = object.metadata.annotations?.[DESCRIPTION]?.trim()
    if (object.metadata.uid) view.uid = object.metadata.uid
    if (object.metadata.labels && Object.keys(object.metadata.labels).length) view.labels = object.metadata.labels
    if (description) view.description = description
    if (judgement.reason) view.reason = judgement.reason
    if (judgement.since) view.since = judgement.since
    if (changed) view.changedAt = changed
    if (layer) view.layer = layer
    if (application) view.application = application
    if (kind === 'CronJob') view.schedule = scheduleOf(object, around.now)
    if (kind === 'Deployment' && object.spec?.paused) view.paused = true
    if ((kind === 'Deployment' || kind === 'StatefulSet' || kind === 'DaemonSet') && isRolling(kind, object)) view.rolling = true
    return {kind: kind, object: object, view: view, judgement: judgement, certain: certain}
}

/**
 * Whether a workload is there to serve, and not one pod of it does
 * @param workload
 */
export function isDown({kind, view}: Pick<JudgedWorkload, 'kind' | 'view'>): boolean {
    return kind !== 'Job' && kind !== 'CronJob' && view.wanted > 0 && view.ready === 0
}

/**
 * Whether a Deployment has given up its rollout
 * @param object
 */
export function isGivenUp(object: KubeObject): boolean {
    return conditionOf(object, 'Progressing')?.status === 'False'
}
