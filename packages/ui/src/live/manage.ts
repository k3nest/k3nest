import type {KubeObject, WorkloadKind} from 'shared/health'
import {goJson} from 'shared/live'
import {labelsOfLevel, type SecurityLevel, type Unfit, unfitIn, warningsIn} from 'shared/security'
import {ApiError, type Call, kube, kubeJson, pause, tryPods} from '../api/http'
import {Conflict, type Target} from '../change/orders'
import {changesBetween, differences, patchFor, type Change, type Difference, type PatchOperation} from '../change/patch'
import {newScaler, scalerPatch, type ScalerDraft} from '../change/scaler'
import {KINDS, pathOfKind, ROUTES, type Kind} from '../data/kinds'
import type {Bundle, SaveStep} from '../edit/model'
import type {Removal} from '../change/removal'
import {everywhere, listPath, pathOf, writing} from './change'
import {takeEverywhere} from './kept'
import {forgetKinds} from './discovery'

const TRIAL: string = '&dryRun=All'

/**
 * Make or change the autoscaler of a workload, after a trial. One that somebody else has changed is refused by the tests of
 * the patch, one that somebody else has made by its name
 */
export async function saveScaler(target: Target, before: KubeObject | undefined, draft: ScalerDraft): Promise<void> {
    const list: string = `/apis/autoscaling/v2/namespaces/${encodeURIComponent(target.namespace)}/horizontalpodautoscalers`
    const query: string = '?fieldManager=k3nest&fieldValidation=Strict'
    if (!before) {
        for (const trial of [TRIAL, '']) await kubeJson(`${list}${query}${trial}`, {method: 'POST', body: newScaler(target, draft)})
        return
    }
    const body = scalerPatch(before, draft)
    if (!body.length) return
    for (const trial of [TRIAL, '']) await kubeJson(`${list}/${encodeURIComponent(before.metadata.name)}${query}${trial}`, {method: 'PATCH', type: 'application/json-patch+json', body: goJson(body)})
}

export async function removeScaler({metadata: {namespace = '', name, uid}}: KubeObject): Promise<void> {
    await kubeJson(`/apis/autoscaling/v2/namespaces/${encodeURIComponent(namespace)}/horizontalpodautoscalers/${encodeURIComponent(name)}`, {method: 'DELETE', body: {apiVersion: 'v1', kind: 'DeleteOptions', preconditions: {uid}}})
}

/**
 * Delete a workload and what it has made. One of the same name that came in the meantime is left alone
 */
export async function removeWorkload(target: Target, uid: string): Promise<void> {
    await kubeJson(pathOf(target), {method: 'DELETE', body: {apiVersion: 'v1', kind: 'DeleteOptions', propagationPolicy: 'Background', preconditions: {uid}}})
}

const ATTEMPTS: number = 3

const listOf = (namespace: string): Record<string, string> => ({
    Service: `/api/v1/namespaces/${encodeURIComponent(namespace)}/services`, PersistentVolumeClaim: `/api/v1/namespaces/${encodeURIComponent(namespace)}/persistentvolumeclaims`,
    Ingress: `/apis/networking.k8s.io/v1/namespaces/${encodeURIComponent(namespace)}/ingresses`, Middleware: pathOfKind(KINDS.middlewares, namespace),
    ...Object.fromEntries(Object.values(ROUTES).map((kind: Kind) => [kind.kind, pathOfKind(kind, namespace)]))
})

/**
 * Read a workload with all that may lead to it, whole
 */
export async function open(target: Target): Promise<Bundle> {
    const {Service: services, Ingress: ingresses, HTTPRoute: routes} = listOf(target.namespace)
    const items = async (path: string, apiVersion: string, kind: string): Promise<KubeObject[]> => ((await kubeJson<{ items?: KubeObject[] }>(path)).items ?? []).map((item: KubeObject) => ({apiVersion, kind, ...item}))
    const [workload, ...rest] = await Promise.all([kubeJson<KubeObject>(pathOf(target)), items(services, 'v1', 'Service'), items(ingresses, 'networking.k8s.io/v1', 'Ingress'),
        //Many clusters have no such kind
        items(routes, 'gateway.networking.k8s.io/v1', 'HTTPRoute').catch((error: unknown) => {
            if (error instanceof ApiError && error.status === 404) return []
            throw error
        })])
    return {workload, services: rest[0], ingresses: rest[1], routes: rest[2]}
}

/**
 * Do one step of what an editor has to save
 * @param namespace
 * @param step
 * @param trial only find out what would become of it
 * @returns what is different afterwards
 * @throws Conflict when somebody else has changed the same place since it was read
 */
export async function save(namespace: string, step: SaveStep, trial: boolean): Promise<Difference[]> {
    //The Middleware of Traefik is in the namespace of Traefik
    const beside: string | undefined = listOf((step.what === 'change' ? step.from : step.object).metadata.namespace ?? namespace)[step.kind]
    const kind = step.kind as WorkloadKind
    const list: string = beside ?? listPath({kind, namespace})
    const path: string = `${list}/${encodeURIComponent(step.name)}`
    const query: string = `?fieldManager=k3nest&fieldValidation=Strict${trial ? TRIAL : ''}`
    if (step.what === 'create') {
        const body: KubeObject = step.owner && !trial ? await owned(`${list}/${encodeURIComponent(step.owner)}`, step.object) : step.object
        const made: KubeObject = trial && !beside ? await tryPods<KubeObject>(namespace, `${list}${query}`, {method: 'POST', body}) : await kubeJson<KubeObject>(`${list}${query}`, {method: 'POST', body})
        //Its own page is the next one, and shall not say that there is no such workload
        if (!trial && !beside) takeEverywhere(everywhere(kind), made)
        return []
    }
    if (step.what === 'remove') {
        await kubeJson(`${path}${trial ? '?dryRun=All' : ''}`, {method: 'DELETE', body: {apiVersion: 'v1', kind: 'DeleteOptions', preconditions: {uid: step.object.metadata.uid}}})
        return []
    }
    //What stays as it is holds nobody up, whatever its pods are like: only those of a new version are refused
    return carry(path, step.from, step.to, trial, trial && !beside && podsDiffer(step.from, step.to) ? namespace : undefined)
}

const podsDiffer = (from: KubeObject, to: KubeObject): boolean => {
    const podsOf = ({spec}: KubeObject): string => JSON.stringify((spec?.jobTemplate?.spec ?? spec)?.template)
    return podsOf(from) !== podsOf(to)
}

/**
 * An object that goes with another one when that is deleted. Only the API knows the uid of that, once it is made, and a trial has none
 */
async function owned(path: string, object: KubeObject): Promise<KubeObject> {
    const {apiVersion, kind, metadata} = await kubeJson<KubeObject>(path)
    return {...object, metadata: {...object.metadata, ownerReferences: [{apiVersion: apiVersion!, kind: kind!, name: metadata.name, uid: metadata.uid}]}} as KubeObject
}

/**
 * Change an object at the places where two versions of it differ, and only if these are still what they were
 * @param path
 * @param from
 * @param to
 * @param trial
 * @param pods the namespace, when new pods come of it
 * @throws Conflict
 */
async function carry(path: string, from: KubeObject, to: KubeObject, trial: boolean, pods?: string): Promise<Difference[]> {
    const query: string = `?fieldManager=k3nest&fieldValidation=Strict${trial ? TRIAL : ''}`
    const changes: Change[] = changesBetween(from, to)
    const conflict = (seen: unknown, found: unknown): never => {
        throw new Conflict(seen, found)
    }
    for (let attempt: number = 1; ; attempt++) {
        const now: KubeObject = await kubeJson<KubeObject>(path)
        //Somebody has deleted it and made another one
        if (now.metadata.uid !== from.metadata.uid) throw new Conflict(from.metadata.uid, now.metadata.uid)
        const body: PatchOperation[] = patchFor(now, changes, conflict)
        try {
            const call: Call = {method: 'PATCH', type: 'application/json-patch+json', body: goJson(body)}
            return differences(now, await (pods ? tryPods<KubeObject>(pods, `${path}${query}`, call) : kubeJson<KubeObject>(`${path}${query}`, call)), true)
        } catch (error) {
            //A test that failed: something has moved between reading and writing. What it is shows the next reading
            const moved: boolean = error instanceof ApiError && (error.status === 409 || error.status === 422)
            if (!moved || attempt === ATTEMPTS) throw error
            await pause(150 * attempt)
            if (JSON.stringify(patchFor(await kubeJson<KubeObject>(path), changes, conflict)) === JSON.stringify(body)) throw error
        }
    }
}

const STRICT: string = '?fieldManager=k3nest&fieldValidation=Strict'

export async function make(kind: Kind, object: KubeObject): Promise<void> {
    await kubeJson(`${pathOfKind(kind, object.metadata.namespace)}${STRICT}`, {method: 'POST', body: object})
}

export async function alter(kind: Kind, from: KubeObject, to: KubeObject): Promise<void> {
    await carry(pathOfKind(kind, from.metadata.namespace, from.metadata.name), from, to, false)
}

/**
 * With the version that was read, Kubernetes refuses it when somebody else was faster. Only what changes is sent
 */
export async function alterSecret({metadata}: KubeObject, set: Record<string, string>, drop: string[], fixed: boolean): Promise<void> {
    const {resourceVersion, uid} = metadata
    try {
        await kubeJson(`${pathOfKind(KINDS.secrets, metadata.namespace, metadata.name)}${STRICT}`, {
            method: 'PATCH', type: 'application/merge-patch+json',
            body: {metadata: {resourceVersion, uid}, ...fixed ? {immutable: true} : {}, ...Object.keys(set).length ? {stringData: set} : {}, ...drop.length ? {data: Object.fromEntries(drop.map((key: string) => [key, null]))} : {}}
        })
    } catch (error) {
        //What it was and what it is stays out of it: these are the values
        if (error instanceof ApiError && error.status === 409) throw new Conflict(undefined, undefined)
        throw error
    }
}

/**
 * Of a Secret only its name is known here, as its uid would have to be read together with its values
 */
export async function remove(kind: Kind, {metadata: {namespace, name, uid}}: Pick<KubeObject, 'metadata'>): Promise<void> {
    await kubeJson(pathOfKind(kind, namespace, name), {method: 'DELETE', body: {apiVersion: 'v1', kind: 'DeleteOptions', propagationPolicy: 'Background', ...uid ? {preconditions: {uid}} : {}}})
    if (kind.resource === KINDS.definitions.resource) forgetKinds()
}

/**
 * Delete many, a few at a time. One that is refused does not stop the others
 * @param tell is called for each: with what went wrong, or without
 */
export async function removeEach(all: readonly Removal[], tell: (index: number, error?: unknown) => void): Promise<void> {
    await Promise.all(all.map(({kind, name, namespace, uid}: Removal, i: number) => writing.take(0, () => remove(kind, {metadata: {name, namespace, uid}})).then(() => tell(i), (error: unknown) => tell(i, error))))
}

/**
 * Put an object that a person has edited as a whole in the place of the one it was made of. What only the cluster writes, such
 * as its status, may have changed since; anything else that has is a conflict
 * @param path of the object
 * @param base as it was read
 * @param next as it shall be, without a status
 * @param trial only find out what would become of it
 * @returns what is different afterwards
 * @throws Conflict
 * @throws ApiError
 */
export async function replace(path: string, base: KubeObject, next: KubeObject, trial: boolean): Promise<Difference[]> {
    let now: KubeObject = base
    for (let attempt: number = 1; ; attempt++) {
        const body: KubeObject = {...next, metadata: {...next.metadata, resourceVersion: (now.metadata as { resourceVersion?: string }).resourceVersion} as KubeObject['metadata'], ...now.status === undefined ? {} : {status: now.status}}
        try {
            return differences(base, await kubeJson<KubeObject>(`${path}?fieldManager=k3nest&fieldValidation=Strict${trial ? TRIAL : ''}`, {method: 'PUT', body}), true)
        } catch (error) {
            if (!(error instanceof ApiError) || error.status !== 409 || attempt === ATTEMPTS) throw error
            await pause(150 * attempt)
            now = await kubeJson<KubeObject>(path)
            const others: Difference[] = differences(base, now, true)
            if (others.length) throw new Conflict(base, now)
        }
    }
}

/**
 * The pods there are now that a namespace would refuse at a level. Nothing is changed
 */
export async function unfit(namespace: string, level: SecurityLevel): Promise<Unfit[]> {
    const response: Response = await kube(`/api/v1/namespaces/${encodeURIComponent(namespace)}?dryRun=All`, {method: 'PATCH', type: 'application/merge-patch+json', body: {metadata: {labels: labelsOfLevel(level)}}})
    return unfitIn(warningsIn(response.headers.get('Warning')))
}
