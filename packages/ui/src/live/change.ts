import type {KubeObject, WorkloadKind} from 'shared/health'
import {goJson} from 'shared/live'
import {ApiError, kubeJson, pause} from '../api/http'
import {patchOf, revisionsOf, subjectOf, surplusOf, type Order, type Patch, type Subject, type Target} from '../change/orders'
import type {Difference} from '../change/patch'
import {now} from '../lib/clock'
import {store, type Store} from '../lib/store'
import {takeEverywhere} from './kept'
import {Turns} from './turns'

const PLACES: Record<WorkloadKind, [group: string, resource: string]> = {
    Deployment: ['apps', 'deployments'], StatefulSet: ['apps', 'statefulsets'], DaemonSet: ['apps', 'daemonsets'], CronJob: ['batch', 'cronjobs'], Job: ['batch', 'jobs']
}

/**
 * k3nest answers forty requests of a session at a time, and the lists need some of them
 */
const writing: Turns = new Turns(4)

const listPath = ({kind, namespace}: Target): string => `/apis/${PLACES[kind][0]}/v1/namespaces/${encodeURIComponent(namespace)}/${PLACES[kind][1]}`

export const pathOf = (target: Target): string => `${listPath(target)}/${encodeURIComponent(target.name)}`

const read = (target: Target): Promise<KubeObject> => kubeJson<KubeObject>(pathOf(target))

const items = async (path: string): Promise<KubeObject[]> => (await kubeJson<{ items?: KubeObject[] }>(path)).items ?? []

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

/**
 * Read what one has to know before changing a workload
 * @param target
 * @param wanted also the versions it can go back to, or who sets the number of replicas
 */
export async function look(target: Target, wanted?: 'revisions' | 'scale'): Promise<Subject> {
    const object: KubeObject = await read(target)
    const subject: Subject = subjectOf(object, target.kind)
    if (wanted === 'revisions' && (target.kind === 'Deployment' || target.kind === 'StatefulSet' || target.kind === 'DaemonSet')) {
        const query: string = new URLSearchParams({labelSelector: selectorOf(object), limit: '200'}).toString()
        const kept: string = target.kind === 'Deployment' ? 'replicasets' : 'controllerrevisions'
        subject.revisions = revisionsOf(object, await items(`/apis/apps/v1/namespaces/${encodeURIComponent(target.namespace)}/${kept}?${query}`))
    }
    if (wanted === 'scale') {
        //Who may not see it is told nothing of it
        const scalers: KubeObject[] = await items(`/apis/autoscaling/v2/namespaces/${encodeURIComponent(target.namespace)}/horizontalpodautoscalers`).catch(() => [])
        const one: KubeObject | undefined = scalers.find(({spec}: KubeObject) => spec?.scaleTargetRef?.kind === target.kind && spec.scaleTargetRef.name === target.name)
        if (one) subject.keeper = {by: 'autoscaler', name: one.metadata.name}
    }
    return subject
}

const ATTEMPTS: number = 3

const send = (target: Target, {type, body}: Patch, trial: boolean): Promise<KubeObject> =>
    kubeJson<KubeObject>(`${pathOf(target)}?fieldManager=k3nest${trial ? '&dryRun=All&fieldValidation=Strict' : ''}`, {method: 'PATCH', type, body: goJson(body)})

/**
 * Change a workload: first as a trial, then for good. Where somebody else has changed the same place nothing is written
 * @param target
 * @param order
 * @param accepted what else may change is known, and wanted: there is no trial
 * @returns what else would change, when nothing was written because of it
 * @throws Conflict
 * @throws ApiError
 */
export async function carryOut(target: Target, order: Order, accepted: boolean): Promise<Difference[] | undefined> {
    for (let attempt: number = 1; ; attempt++) {
        const before: KubeObject = await read(target)
        const patch: Patch | undefined = patchOf(order, before, target.kind, new Date(now()))
        if (!patch) return undefined
        try {
            if (!accepted) {
                const surplus: Difference[] = surplusOf(order, target.kind, before, await send(target, patch, true))
                if (surplus.length) return surplus
            }
            takeEverywhere(`/apis/${PLACES[target.kind][0]}/v1/${PLACES[target.kind][1]}`, await send(target, patch, false))
            return undefined
        } catch (error) {
            //A test that failed: something has moved between reading and writing. What it is shows the next reading
            const moved: boolean = error instanceof ApiError && (error.status === 409 || error.status === 422 && patch.type === 'application/json-patch+json')
            if (!moved || attempt === ATTEMPTS) throw error
            await pause(150 * attempt)
            if (JSON.stringify(patchOf(order, await read(target), target.kind, new Date(now()))) === JSON.stringify(patch)) throw error
        }
    }
}

/**
 * The same for many, a few at a time
 * @returns what went wrong, for each that did
 */
export async function carryOutAll(orders: [Target, Order][], onDone: (count: number) => void): Promise<{ target: Target, error: unknown }[]> {
    const failed: { target: Target, error: unknown }[] = []
    let done: number = 0
    await Promise.all(orders.map(([target, order]: [Target, Order]) => writing.take(0, () => carryOut(target, order, true)).catch((error: unknown) => failed.push({target, error})).then(() => onDone(++done))))
    return failed
}

/**
 * Whether Kubernetes lets this person do something. undefined until it has said so
 */
const rights: Map<string, Store<boolean | undefined>> = new Map()

export interface Right {
    verb: string
    group: string
    resource: string
    namespace?: string
}

export function rightTo({verb, group, resource, namespace}: Right): Store<boolean | undefined> {
    const key: string = [verb, group, resource, namespace].join('|')
    const known: Store<boolean | undefined> | undefined = rights.get(key)
    if (known) return known
    const made: Store<boolean | undefined> = store<boolean | undefined>(undefined)
    rights.set(key, made)
    const [plainResource, subresource] = resource.split('/')
    const attributes = {verb, group, resource: plainResource, ...subresource ? {subresource} : {}, ...namespace ? {namespace} : {}}
    const ask = (): void => void kubeJson<{ status?: { allowed?: boolean } }>('/apis/authorization.k8s.io/v1/selfsubjectaccessreviews', {
        method: 'POST', polling: true, body: {apiVersion: 'authorization.k8s.io/v1', kind: 'SelfSubjectAccessReview', spec: {resourceAttributes: attributes}}
    }).then(({status}) => made.set(status?.allowed === true), () => setTimeout(ask, 10_000))
    ask()
    return made
}
