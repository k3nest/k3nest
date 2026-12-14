import {LAYER_LABEL, type KubeObject, type WorkloadKind} from 'shared/health'
import {differences, put, same, valueAt, type Difference, type PatchOperation, type Step} from './patch.ts'

export interface Target {
    namespace: string
    kind: WorkloadKind
    name: string
}

/**
 * A version of a workload that Kubernetes keeps
 */
export interface Revision {
    number: number
    at?: string
    /**
     * The annotation kubernetes.io/change-cause, where somebody writes it
     */
    cause?: string
    images: string[]
    /**
     * The object it is kept in: the pods of a version know it by this name
     */
    keptIn: string
    /**
     * The pod template of then
     */
    template: KubeObject
}

/**
 * Another image for one container
 */
export interface ImageChange {
    container: string
    init: boolean
    from: string
    to: string
}

const inList = ({init}: { init: boolean }): string => init ? 'initContainers' : 'containers'

/**
 * What to change. from is what the person saw when it was decided
 */
export type Order =
    | { what: 'restart' }
    | { what: 'scale', from: number, to: number }
    | { what: 'image', images: ImageChange[] }
    | { what: 'rollBack', from: KubeObject, to: Revision }
    | { what: 'layer', to: string | undefined }
    | { what: 'pause', to: boolean }

/**
 * A change as it is sent: a JSON Patch with tests, or a merge patch of the one field of a map that may not be there yet
 */
export type Patch = { type: 'application/json-patch+json', body: PatchOperation[] } | { type: 'application/merge-patch+json', body: object }

/**
 * Somebody else changed the same thing after the person looked at it
 */
export class Conflict extends Error {
    public readonly seen: unknown

    public readonly found: unknown

    public constructor(seen: unknown, found: unknown) {
        super('Somebody else changed this in the meantime')
        this.seen = seen
        this.found = found
    }
}

/**
 * The number of replicas before a workload was stopped, for the day it is started again
 */
export const BEFORE: string = 'k3nest.dev/replicas-before'

const RESTARTED: string = 'kubectl.kubernetes.io/restartedAt'

const TEMPLATE: Record<'CronJob' | 'other', string[]> = {CronJob: ['spec', 'jobTemplate', 'spec', 'template'], other: ['spec', 'template']}

/**
 * Where the pod template of a workload is
 */
export function templateOf(kind: WorkloadKind): string[] {
    return kind === 'CronJob' ? TEMPLATE.CronJob : TEMPLATE.other
}

/**
 * Put the same block somewhere else than the person saw it: never
 */
function change(object: KubeObject, steps: Step[], from: unknown, to: unknown): PatchOperation[] {
    const found: unknown = valueAt(object, steps)
    if (!same(found, from)) throw new Conflict(from, found)
    return put(object, steps, to)
}

/**
 * The patch of an order for an object as it is now
 * @returns undefined when there is nothing to do
 * @throws Conflict
 */
export function patchOf(order: Order, object: KubeObject, kind: WorkloadKind, now: Date): Patch | undefined {
    const merge = (body: object): Patch => ({type: 'application/merge-patch+json', body})
    if (order.what === 'restart') return merge({spec: {template: {metadata: {annotations: {[RESTARTED]: now.toISOString()}}}}})
    if (order.what === 'layer') {
        return (object.metadata.labels?.[LAYER_LABEL] ?? undefined) === order.to ? undefined : merge({metadata: {labels: {[LAYER_LABEL]: order.to ?? null}}})
    }
    const body: PatchOperation[] = []
    if (order.what === 'pause') {
        if (!!object.spec?.paused !== order.to) body.push(...put(object, ['spec', 'paused'], order.to || undefined))
    } else if (order.what === 'scale') {
        body.push(...change(object, ['spec', 'replicas'], order.from, order.to))
        //Without annotations there is no place for it, and one replica is a good guess
        if (body.length && !order.to && object.metadata.annotations) body.push(...put(object, ['metadata', 'annotations', BEFORE], String(order.from)))
    } else if (order.what === 'image') {
        for (const each of order.images) body.push(...change(object, [...templateOf(kind), 'spec', inList(each), {named: each.container}, 'image'], each.from, each.to))
    } else {
        body.push(...change(object, templateOf(kind), order.from, order.to.template))
    }
    return body.length ? {type: 'application/json-patch+json', body} : undefined
}

/**
 * The places an order is about, to tell them from what the server adds by itself
 */
function isMeant(order: Order, kind: WorkloadKind, path: string): boolean {
    const template: string = templateOf(kind).join('.')
    switch (order.what) {
        case 'restart': return path.startsWith(`${template}.metadata`)
        case 'layer': return path.startsWith('metadata.labels')
        case 'scale': return path === 'spec.replicas' || path.startsWith('metadata.annotations')
        case 'image': return order.images.some((each: ImageChange) => path === `${template}.spec.${inList(each)}[${each.container}].image`)
        case 'pause': return path === 'spec.paused'
        case 'rollBack': return path === template || path.startsWith(`${template}.`)
    }
}

/**
 * What would change beside what was asked for, from the answer to a trial: a webhook or somebody else adds it
 */
export function surplusOf(order: Order, kind: WorkloadKind, before: KubeObject, after: KubeObject): Difference[] {
    return differences(before, after, true).filter(({path}: Difference) => !isMeant(order, kind, path))
}

/**
 * A selector as the API takes it in a query
 */
export function selectorOf(object: KubeObject): string {
    const {matchLabels, matchExpressions} = (object.spec?.selector ?? {}) as { matchLabels?: Record<string, string>, matchExpressions?: { key: string, operator: string, values?: string[] }[] }
    return [
        ...Object.entries(matchLabels ?? {}).map(([key, value]: [string, string]) => `${key}=${value}`),
        ...(matchExpressions ?? []).map(({key, operator, values = []}) => operator === 'Exists' ? key : operator === 'DoesNotExist' ? `!${key}` : `${key} ${operator === 'In' ? 'in' : 'notin'} (${values.join(',')})`)
    ].join(',')
}

const REVISION: string = 'deployment.kubernetes.io/revision'
const CAUSE: string = 'kubernetes.io/change-cause'
const HASH: string = 'pod-template-hash'

const imagesOf = (template: KubeObject): string[] => ((template.spec?.containers ?? []) as { image?: string }[]).map(({image}) => image ?? '')

const owns = (owner: KubeObject, object: KubeObject): boolean => !!object.metadata.ownerReferences?.some((each) => each.controller && (each as { uid?: string }).uid === owner.metadata.uid)

/**
 * The versions of a workload, the newest first: from the ReplicaSets of a Deployment, or the ControllerRevisions of the
 * others. The first one is the one of now
 */
export function revisionsOf(workload: KubeObject, kept: KubeObject[]): Revision[] {
    return kept.filter((object: KubeObject) => owns(workload, object)).map((object: KubeObject): Revision => {
        const {annotations, creationTimestamp} = object.metadata
        let template: KubeObject
        let number: number
        if (object.kind === 'ControllerRevision' || 'revision' in object) {
            //It is kept as a patch that says that it replaces the whole template
            const {$patch, ...rest} = (object.data?.spec?.template ?? {}) as KubeObject
            void $patch
            template = rest as KubeObject
            number = Number(object.revision ?? 0)
        } else {
            const {[HASH]: hash, ...labels} = object.spec?.template?.metadata?.labels ?? {}
            void hash
            template = {...object.spec?.template, metadata: {...object.spec?.template?.metadata, labels}}
            number = Number(annotations?.[REVISION] ?? 0)
        }
        return {number, at: creationTimestamp, ...annotations?.[CAUSE] ? {cause: annotations[CAUSE]} : {}, images: imagesOf(template), keptIn: object.metadata.name, template}
    }).filter(({template}: Revision) => template.spec).sort((one: Revision, other: Revision) => other.number - one.number)
}

/**
 * What going back would change in the pods. The time of the last restart is not worth a line
 */
export function changesOf(now: KubeObject, then: KubeObject): Difference[] {
    return differences(now, then).filter(({path}: Difference) => path !== `metadata.annotations.${RESTARTED}` && !(path === 'metadata.annotations' && isOnlyRestart(now, then)))
}

function isOnlyRestart(...templates: KubeObject[]): boolean {
    return templates.every(({metadata}: KubeObject) => Object.keys(metadata?.annotations ?? {}).every((name: string) => name === RESTARTED))
}

/**
 * Who puts a workload back as it was: a chart at its next upgrade, or the controller it belongs to
 */
export interface Keeper {
    by: 'helm' | 'owner' | 'autoscaler'
    name: string
}

/**
 * The version a pod was made of, by the name of the object that keeps it
 */
export function versionIn(pod: KubeObject, workload: string): string | undefined {
    const hash: string | undefined = pod.metadata.labels?.['controller-revision-hash']
    const owner = pod.metadata.ownerReferences?.find((each) => each.controller)
    if (owner?.kind === 'ReplicaSet') return owner.name
    //The label of a StatefulSet is the whole name, that of a DaemonSet only its end
    return hash && (hash.startsWith(`${workload}-`) ? hash : `${workload}-${hash}`)
}

export function keeperOf(object: KubeObject): Keeper | undefined {
    const owner = object.metadata.ownerReferences?.find((each) => each.controller)
    if (owner) return {by: 'owner', name: `${owner.kind} ${owner.name}`}
    const release: string | undefined = object.metadata.annotations?.['meta.helm.sh/release-name']
    return release || object.metadata.labels?.['app.kubernetes.io/managed-by'] === 'Helm' ? {by: 'helm', name: release ?? object.metadata.name} : undefined
}

/**
 * What one has to know of a workload before changing it
 */
export interface Subject {
    uid: string
    containers: { name: string, image: string, init: boolean }[]
    replicas: number
    /**
     * How many there were before it was stopped
     */
    before: number
    template: KubeObject
    paused: boolean
    layer?: string
    keeper?: Keeper
    /**
     * Only where they were asked for
     */
    revisions?: Revision[]
    /**
     * Its autoscaler, only where it was asked for
     */
    scaler?: KubeObject
}

export function subjectOf(object: KubeObject, kind: WorkloadKind): Subject {
    const template = (valueAt(object, templateOf(kind)) ?? {metadata: {name: ''}}) as KubeObject
    const list = (init: boolean): Subject['containers'] => ((template.spec?.[init ? 'initContainers' : 'containers'] ?? []) as { name: string, image: string }[]).map(({name, image}) => ({name, image, init}))
    const keeper: Keeper | undefined = keeperOf(object)
    return {
        uid: object.metadata.uid ?? '', containers: [...list(false), ...list(true)], replicas: object.spec?.replicas ?? 1, before: Number(object.metadata.annotations?.[BEFORE]) || 1, template, paused: !!object.spec?.paused,
        ...object.metadata.labels?.[LAYER_LABEL] ? {layer: object.metadata.labels[LAYER_LABEL]} : {},
        ...keeper ? {keeper} : {}
    }
}
