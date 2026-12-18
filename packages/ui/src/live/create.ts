import type {Reason} from 'shared'
import type {KubeObject} from 'shared/health'
import {ApiError, kubeJson, pause, reasonOf, tryPods} from '../api/http'
import {pathOfKind, type Kind} from '../data/kinds'
import {inOrder, waitsFor, type Piece} from '../create/pieces'
import type {Creator, Trial} from '../data/model'
import {takeEverywhere} from './kept'

const WORKLOADS: ReadonlySet<string> = new Set(['deployments', 'statefulsets', 'daemonsets', 'cronjobs', 'jobs'])

interface Resources {
    resources?: { name: string, kind: string, namespaced: boolean, verbs?: string[] }[]
}

/**
 * The kind an object says it is, in exactly the version it says. undefined when this cluster has no such thing
 */
async function kindOf({apiVersion, kind}: Pick<Piece, 'apiVersion' | 'kind'>): Promise<Kind | undefined> {
    const [group, version] = apiVersion.includes('/') ? apiVersion.split('/', 2) : ['', apiVersion]
    const {resources = []} = await kubeJson<Resources>(group ? `/apis/${encodeURIComponent(group)}/${encodeURIComponent(version)}` : `/api/${encodeURIComponent(version)}`).catch((error: unknown): Resources => {
        if (error instanceof ApiError && error.status === 404) return {}
        throw error
    })
    const found = resources.find(({name, kind: each, verbs}) => each === kind && !name.includes('/') && verbs?.includes('create'))
    return found && {group, version, resource: found.name, kind, namespaced: found.namespaced}
}

const send = (kind: Kind, namespace: string | undefined, {body, type}: Piece, trial: boolean): Promise<KubeObject> => {
    const path: string = `${pathOfKind(kind, namespace)}?fieldManager=k3nest&fieldValidation=Strict${trial ? '&dryRun=All' : ''}`
    return trial && namespace && WORKLOADS.has(kind.resource) ? tryPods<KubeObject>(namespace, path, {method: 'POST', type, body}) : kubeJson<KubeObject>(path, {method: 'POST', type, body})
}

/**
 * Ask Kubernetes what would become of objects, without making any. What can only be made after another one of them cannot be
 * tried yet
 * @param pieces
 * @param namespace for those that name none
 */
async function attempt(pieces: readonly Piece[], namespace: string): Promise<Trial[]> {
    const all: Piece[] = inOrder(pieces)
    const trials: Trial[] = []
    for (const piece of all) {
        const made: Piece[] = trials.filter(({state}: Trial) => state === 'new').map((trial: Trial) => trial.piece)
        let kind: Kind | undefined
        let at: string | undefined = piece.namespace ?? namespace
        try {
            kind = await kindOf(piece)
            if (kind && !kind.namespaced) at = undefined
            if (waitsFor(piece, at, made)) trials.push({piece, kind, namespace: at, state: 'later'})
            else if (!kind) trials.push({piece, state: 'unknown'})
            else {
                await send(kind, at, piece, true)
                trials.push({piece, kind, namespace: at, state: 'new'})
            }
        } catch (error) {
            const reason: Reason = reasonOf(error)
            trials.push({piece, kind, namespace: at, state: reason.code === 'K8S_AlreadyExists' ? 'exists' : 'refused', reason})
        }
    }
    return trials
}

/**
 * So long a new kind or a new namespace may take until it can be used
 */
const SETTLES: number = 15

/**
 * Make one object. An object of the same name is never touched
 */
async function make({piece, kind: known, namespace}: Trial): Promise<Trial> {
    let kind: Kind | undefined = known
    for (let count: number = 0; !kind && count < SETTLES; count++) {
        kind = await kindOf(piece)
        if (!kind) await pause(1000)
    }
    if (!kind) return {piece, namespace, state: 'unknown'}
    const at: string | undefined = kind.namespaced ? namespace : undefined
    for (let count: number = 0; ; count++) {
        try {
            const object: KubeObject = await send(kind, at, piece, false)
            if (WORKLOADS.has(kind.resource)) takeEverywhere(pathOfKind(kind), object)
            return {piece: {...piece, name: object.metadata.name}, kind, namespace: at, state: 'made'}
        } catch (error) {
            const reason: Reason = reasonOf(error)
            //A namespace gets its account a moment after it was made, and no pod can be made before
            if (kind.kind === 'Pod' && count < SETTLES && /service ?account .*not found/i.test(reason.raw ?? '')) await pause(1000)
            else return {piece, kind, namespace: at, state: reason.code === 'K8S_AlreadyExists' ? 'exists' : 'refused', reason}
        }
    }
}

export const creator: Creator = {attempt, make}
