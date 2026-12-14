import type {KubeObject} from 'shared/health'
import {goJson} from 'shared/live'
import {ApiError, kubeJson, pause} from '../api/http'
import {Conflict, type Target} from '../change/orders'
import {changesBetween, differences, patchFor, type Change, type Difference, type PatchOperation} from '../change/patch'
import {newScaler, scalerPatch, type ScalerDraft} from '../change/scaler'
import type {Bundle, SaveStep} from '../edit/model'
import {pathOf} from './change'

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
    Ingress: `/apis/networking.k8s.io/v1/namespaces/${encodeURIComponent(namespace)}/ingresses`
})

/**
 * Read a workload with all that may lead to it, whole
 */
export async function open(target: Target): Promise<Bundle> {
    const {Service: services, Ingress: ingresses} = listOf(target.namespace)
    const items = async (path: string, apiVersion: string, kind: string): Promise<KubeObject[]> => ((await kubeJson<{ items?: KubeObject[] }>(path)).items ?? []).map((item: KubeObject) => ({apiVersion, kind, ...item}))
    const [workload, ...rest] = await Promise.all([kubeJson<KubeObject>(pathOf(target)), items(services, 'v1', 'Service'), items(ingresses, 'networking.k8s.io/v1', 'Ingress')])
    return {workload, services: rest[0], ingresses: rest[1]}
}

/**
 * Do one step of what an editor has to save
 * @param target the workload that is edited
 * @param step
 * @param trial only find out what would become of it
 * @returns what is different afterwards
 * @throws Conflict when somebody else has changed the same place since it was read
 */
export async function save(target: Target, step: SaveStep, trial: boolean): Promise<Difference[]> {
    const list: string | undefined = listOf(target.namespace)[step.kind]
    const path: string = list ? `${list}/${encodeURIComponent(step.name)}` : pathOf(target)
    const query: string = `?fieldManager=k3nest&fieldValidation=Strict${trial ? TRIAL : ''}`
    if (step.what === 'create') {
        await kubeJson(`${list}${query}`, {method: 'POST', body: step.object})
        return []
    }
    if (step.what === 'remove') {
        await kubeJson(`${path}${trial ? '?dryRun=All' : ''}`, {method: 'DELETE', body: {apiVersion: 'v1', kind: 'DeleteOptions', preconditions: {uid: step.object.metadata.uid}}})
        return []
    }
    const changes: Change[] = changesBetween(step.from, step.to)
    const conflict = (seen: unknown, found: unknown): never => {
        throw new Conflict(seen, found)
    }
    for (let attempt: number = 1; ; attempt++) {
        const now: KubeObject = await kubeJson<KubeObject>(path)
        //Somebody has deleted it and made another one
        if (now.metadata.uid !== step.from.metadata.uid) throw new Conflict(step.from.metadata.uid, now.metadata.uid)
        const body: PatchOperation[] = patchFor(now, changes, conflict)
        try {
            return differences(now, await kubeJson<KubeObject>(`${path}${query}`, {method: 'PATCH', type: 'application/json-patch+json', body: goJson(body)}), true)
        } catch (error) {
            //A test that failed: something has moved between reading and writing. What it is shows the next reading
            const moved: boolean = error instanceof ApiError && (error.status === 409 || error.status === 422)
            if (!moved || attempt === ATTEMPTS) throw error
            await pause(150 * attempt)
            if (JSON.stringify(patchFor(await kubeJson<KubeObject>(path), changes, conflict)) === JSON.stringify(body)) throw error
        }
    }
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
