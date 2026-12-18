import type {JudgedEntry} from './entries.js'
import type {JudgedInstance} from './instances.js'
import {byName, MINUTE, timeOf} from './kube.js'
import {isNode, reasonRank, type Judgement} from './reasons.js'
import type {Surroundings} from './surroundings.js'
import type {Attention, Mark, PodView, RouteKind} from './types.js'
import {isDown, isGivenUp, type JudgedWorkload} from './views.js'
import {actionsFor, canRollBack, isRolling, type ServingKind} from './workloads.js'

/**
 * How long after a change something may go wrong for the change to be told with it
 */
const AFTER_CHANGE: number = 15 * MINUTE

/**
 * Within this time after a node was lost, its pods are counted out
 */
const COUNTED_OUT: number = 2 * MINUTE

/**
 * What a workload suffers from when a claim it uses has no volume
 */
const FOR_LACK_OF_VOLUME: ReadonlySet<string> = new Set([
    'claimNotBound', 'scheduling', 'preparing', 'mountFailed', 'noneRunning', 'partlyRunning', 'rolloutStuck', 'starting', 'updating'
])

/**
 * Something other than a workload that may need a person, and the workloads it takes along
 */
export interface Suspect {
    kind: 'Node' | 'PersistentVolumeClaim' | 'Ingress' | RouteKind | 'Service'
    namespace?: string
    name: string
    judgement: Judgement
    /**
     * Tells two troubles of one object apart
     */
    detail?: string
    /**
     * The workloads that use it
     */
    users?: JudgedWorkload[]
}

/**
 * What there is to look at
 */
export interface Scene {
    workloads: readonly JudgedWorkload[]
    instances: readonly JudgedInstance[]
    nodes: readonly Suspect[]
    claims: readonly Suspect[]
    /**
     * Ingresses, routes and Services
     */
    others: readonly Suspect[]
    /**
     * Whether the pods of all the workloads are loaded, so that it is known whom a lost node touches
     */
    certain: boolean
}

interface Row {
    attention: Attention
    rank: number
}

const NEEDY: readonly Mark[] = ['failed', 'warning', 'unknown']

/**
 * Whether a mark asks for a person
 * @param mark
 */
export function isNeedy(mark: Mark): boolean {
    return NEEDY.includes(mark)
}

function rankOf(mark: Mark, down: boolean): number {
    return mark === 'failed' ? (down ? 0 : 1) : mark === 'warning' ? 2 : 3
}

function rowOfWorkload(workload: JudgedWorkload, judgement: Judgement): Row {
    const {kind, object, view} = workload
    const reason: NonNullable<Judgement['reason']> = judgement === workload.judgement
        ? judgement.reason!
        : {...judgement.reason!, params: {...judgement.reason!.params, ...(isServing(kind) ? {ready: view.ready, wanted: view.wanted} : {})}}
    const attention: Attention = {
        id: `${kind}/${view.namespace}/${view.name}`,
        mark: judgement.mark,
        subject: {kind: kind, namespace: view.namespace, name: view.name},
        reason: reason,
        actions: []
    }
    if (judgement.since) attention.since = judgement.since
    const lead: number = timeOf(judgement.since) - timeOf(view.changedAt)
    const arriving: boolean = isServing(kind) && (isGivenUp(object) || isRolling(kind, object))
    if (view.changedAt && (arriving || (lead > -MINUTE && lead < AFTER_CHANGE))) attention.changedBefore = view.changedAt
    attention.actions = [...actionsFor(reason.code, !!attention.changedBefore && canRollBack(kind, object))]
    return {attention: attention, rank: rankOf(judgement.mark, isDown(workload))}
}

function isServing(kind: string): kind is ServingKind {
    return kind === 'Deployment' || kind === 'StatefulSet' || kind === 'DaemonSet'
}

/**
 * An instance is no workload that could be started again or rolled back from here
 */
function rowOfInstance({view}: JudgedInstance): Row {
    const {apiVersion, kind, namespace, name, mark, ready, wanted} = view
    const reason: NonNullable<Judgement['reason']> = view.reason!
    const attention: Attention = {
        id: `${kind}/${namespace}/${name}`,
        mark: mark,
        subject: {kind: kind, namespace: namespace, name: name, apiVersion: apiVersion},
        reason: {...reason, params: {...reason.params, ready: ready, wanted: wanted}},
        actions: actionsFor(reason.code, false).filter((action: Attention['actions'][number]): boolean => action !== 'restart')
    }
    if (view.since) attention.since = view.since
    return {attention: attention, rank: rankOf(mark, !ready)}
}

const isAilingInstance = ({view}: JudgedInstance): boolean => isNeedy(view.mark) && !!view.reason

const lacksVolume = (reason: Judgement['reason']): boolean => {
    const {code, params} = reason ?? {code: ''}
    return FOR_LACK_OF_VOLUME.has(code) || (code === 'unschedulable' && (params?.cause === 'volume' || params?.cause === 'other'))
}

function rowOfSuspect(suspect: Suspect, touched: readonly JudgedWorkload[], certain: boolean, instances: readonly JudgedInstance[] = []): Row {
    const {kind, namespace, name, judgement, detail} = suspect
    const attention: Attention = {
        id: [kind, namespace ?? '', name, ...(detail ? [detail] : [])].join('/'),
        mark: judgement.mark,
        subject: {kind: kind, ...(namespace ? {namespace: namespace} : {}), name: name},
        reason: judgement.reason!,
        actions: [...actionsFor(judgement.reason!.code, false)]
    }
    if (judgement.since) attention.since = judgement.since
    if (certain && (kind === 'Node' || kind === 'PersistentVolumeClaim')) attention.affected = touched.length + instances.length
    return {attention: attention, rank: rankOf(judgement.mark, touched.some(isDown) || instances.some(({view}: JudgedInstance): boolean => !view.ready))}
}

/**
 * Whether a workload whose pods are not loaded lost some of them at the moment a node was lost
 */
function wentWith(workload: JudgedWorkload, node: Suspect): boolean {
    const {judgement, certain} = workload
    if (certain || (judgement.reason?.code !== 'noneRunning' && judgement.reason?.code !== 'partlyRunning')) return false
    const after: number = timeOf(judgement.since) - timeOf(node.judgement.since)
    return after > -10_000 && after < COUNTED_OUT
}

/**
 * Find what needs a person: one row for each cause. A node that is gone, or a claim without a volume, is one row, and the
 * workloads that suffer only from it have none. What has nothing running comes first, then what failed, then what is only
 * worth a look; among equals the newest first
 * @param scene
 * @param around
 * @param everyNode whether a node is told also when it touches none of these workloads
 */
export function attentionOf(scene: Scene, around: Surroundings, everyNode: boolean): Attention[] {
    const rows: Row[] = []
    const explained: Set<JudgedWorkload | JudgedInstance> = new Set()

    for (const node of scene.nodes) {
        if (!isNeedy(node.judgement.mark)) continue
        const touched: JudgedWorkload[] = []
        //Of the marks of its pods the one of a lost node comes last: with another one it has another trouble
        const taken: JudgedInstance[] = !around.lost.has(node.name) ? [] : scene.instances.filter((instance: JudgedInstance): boolean => isAilingInstance(instance) && isNode(instance.view)
            && instance.view.pods.some(({node: place, mark}: PodView): boolean => place === node.name && mark === 'unknown'))
        for (const instance of taken) explained.add(instance)
        if (around.lost.has(node.name)) for (const workload of scene.workloads) {
            if (!isNeedy(workload.judgement.mark)) continue
            if (!workload.judgement.lostNodes.includes(node.name) && !wentWith(workload, node)) continue
            touched.push(workload)
            if (!workload.judgement.other) explained.add(workload)
        }
        if (everyNode || touched.length || taken.length) rows.push(rowOfSuspect(node, touched, scene.certain, taken))
    }

    for (const claim of scene.claims) {
        if (!isNeedy(claim.judgement.mark)) continue
        const troubled: JudgedWorkload[] = (claim.users ?? []).filter(({judgement}: JudgedWorkload): boolean => judgement.mark !== 'ok' && judgement.mark !== 'idle')
        const suffering: JudgedWorkload[] = troubled.filter(({judgement}: JudgedWorkload): boolean => lacksVolume(judgement.reason))
        const others: JudgedInstance[] = scene.instances.filter(({view, claims}: JudgedInstance): boolean => view.namespace === claim.namespace && claims.has(claim.name) && view.mark !== 'ok' && view.mark !== 'idle')
        const lacking: JudgedInstance[] = others.filter(({view}: JudgedInstance): boolean => lacksVolume(view.reason))
        //A claim is also without a volume because its pod finds no node for another reason. Then that is the cause
        if (claim.judgement.mark !== 'failed' && troubled.length + others.length > suffering.length + lacking.length) continue
        for (const one of [...suffering, ...lacking]) explained.add(one)
        rows.push(rowOfSuspect(claim, troubled, true, others))
    }

    for (const other of scene.others) if (isNeedy(other.judgement.mark)) rows.push(rowOfSuspect(other, [], true))

    for (const workload of scene.workloads) {
        if (!isNeedy(workload.judgement.mark) || explained.has(workload)) continue
        const {other} = workload.judgement
        rows.push(rowOfWorkload(workload, isNode(workload.judgement) && other ? other : workload.judgement))
    }

    for (const instance of scene.instances) if (isAilingInstance(instance) && !explained.has(instance)) rows.push(rowOfInstance(instance))

    return rows.sort((a: Row, b: Row): number => a.rank - b.rank
        || (timeOf(b.attention.since) || 0) - (timeOf(a.attention.since) || 0)
        || reasonRank(a.attention.reason.code) - reasonRank(b.attention.reason.code)
        || byName(a.attention.id, b.attention.id)).map(({attention}: Row): Attention => attention)
}

const WITHOUT_CONTROLLER: ReadonlySet<string> = new Set(['noIngressClass', 'routeUntaken', 'routeKindUntaken'])

/**
 * The Ingresses and routes that lead nowhere, one for each Service that is missing, and those that nobody takes
 * @param namespace
 * @param entries
 */
export function brokenEntries(namespace: string, entries: readonly JudgedEntry[]): Suspect[] {
    const broken: Map<string, Suspect> = new Map()
    for (const {view, judgement} of entries) {
        const {by}: JudgedEntry['view'] = view
        //One for all that ask for the same: what is missing is the controller
        if (by && WITHOUT_CONTROLLER.has(judgement.reason?.code ?? '')) {
            const key: string = `${by.kind}/class/${judgement.reason!.params?.class ?? judgement.reason!.params?.gateway ?? ''}`
            if (!broken.has(key)) broken.set(key, {kind: by.kind, namespace: namespace, name: by.name, judgement: judgement, detail: 'class'})
            continue
        }
        //The same for all of them: one thing is missing
        if (by && judgement.reason?.code === 'redirectMissing') {
            if (!broken.has('redirect')) broken.set('redirect', {kind: by.kind, namespace: namespace, name: by.name, judgement: judgement, detail: 'redirect'})
            continue
        }
        if (by && judgement.reason?.code === 'routeRefused') {
            broken.set(`${by.kind}/${by.name}/refused`, {kind: by.kind, namespace: namespace, name: by.name, judgement: judgement, detail: 'refused'})
            continue
        }
        if (!by || (judgement.reason?.code !== 'serviceMissing' && judgement.reason?.code !== 'portMissing')) continue
        const detail: string = `${view.service}${judgement.reason.params?.port !== undefined ? `:${judgement.reason.params.port}` : ''}`
        const key: string = `${by.kind}/${by.name}/${detail}`
        if (!broken.has(key)) broken.set(key, {kind: by.kind, namespace: namespace, name: by.name, judgement: judgement, detail: detail})
    }
    return [...broken.values()]
}
