import {LAYER_LABEL, type InstanceView, type KubeObject} from 'shared/health'
import {ApiError} from '../api/http'
import {pathOfKind, type Kind} from '../data/kinds'
import {orders} from '../data/store'

/**
 * Where the API has the objects of a kind that is known by its name only, as from an owner of pods
 */
export async function kindNamed(apiVersion: string, kind: string): Promise<Kind | undefined> {
    const group: string = apiVersion.includes('/') ? apiVersion.split('/')[0] : ''
    return (await orders().kinds()).find((each: Kind) => each.group === group && each.kind === kind)
}

/**
 * Put the resource of an operator into a layer. The label stands on the resource only, its pods are left alone
 */
export async function layerInstance({apiVersion, kind, namespace, name}: InstanceView, to: string | undefined): Promise<void> {
    const where: Kind | undefined = await kindNamed(apiVersion, kind)
    if (!where) throw new ApiError({code: 'K8S_NotFound', params: {name: kind}}, 404)
    const from: KubeObject = await orders().read(pathOfKind(where, namespace, name))
    const {[LAYER_LABEL]: before, ...others} = from.metadata.labels ?? {}
    void before
    await orders().manager!.alter(where, from, {...from, metadata: {...from.metadata, labels: {...others, ...to ? {[LAYER_LABEL]: to} : {}}}})
}
