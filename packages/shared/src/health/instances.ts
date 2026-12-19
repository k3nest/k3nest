import {byName, later, type Owner} from './kube.js'
import {applicationOf, DESCRIPTION, layerOf} from './layers.js'
import {podView} from './pods.js'
import type {Surroundings} from './surroundings.js'
import {tagOf} from './views.js'
import {MARKS, type InstanceView, type KubeObject, type Mark, type PodView} from './types.js'

/**
 * Who looks after a pod
 */
export interface Maker extends Owner {
    apiVersion: string
    uid?: string
}

/**
 * Who looks after a pod that belongs to no workload: the resource of an operator, such as a database of CloudNativePG, or nobody,
 * and then it is the pod itself. The node is named as the owner of the pods it starts from its own files
 */
export function makerOf(pod: KubeObject): Maker {
    const owners: NonNullable<KubeObject['metadata']['ownerReferences']> = pod.metadata.ownerReferences ?? []
    const owner = owners.find(({controller}): boolean => controller === true) ?? owners[0]
    if (!owner?.apiVersion || owner.kind === 'Node') return {apiVersion: 'v1', kind: 'Pod', name: pod.metadata.name, uid: pod.metadata.uid}
    return {apiVersion: owner.apiVersion, kind: owner.kind, name: owner.name, uid: owner.uid}
}

/**
 * An instance, and the claims its pods use
 */
export interface JudgedInstance {
    view: InstanceView
    claims: ReadonlySet<string>
}

interface Volume {
    persistentVolumeClaim?: { claimName: string }
}

const claimsOf = (pods: readonly KubeObject[]): ReadonlySet<string> => new Set(pods.flatMap(({spec}: KubeObject): string[] => (spec?.volumes ?? [])
    .flatMap(({persistentVolumeClaim}: Volume): string[] => persistentVolumeClaim ? [persistentVolumeClaim.claimName] : [])))

/**
 * What runs in a namespace beside the workloads. Nothing is known of what a resource of an operator means: it stands as its pods do
 * @param pods those that belong to no workload, and have not ended
 * @param owners the resources themselves, as far as they are loaded: they say the layer and the description
 * @param around
 */
export function instancesOf(pods: readonly KubeObject[], owners: readonly KubeObject[], around: Surroundings): JudgedInstance[] {
    const groups: Map<string, { maker: Maker, pods: KubeObject[] }> = new Map()
    for (const pod of pods) {
        const maker: Maker = makerOf(pod)
        const key: string = `${maker.apiVersion}/${maker.kind}/${maker.name}`
        const known = groups.get(key)
        if (known) known.pods.push(pod)
        else groups.set(key, {maker: maker, pods: [pod]})
    }
    return [...groups.values()].map(({maker, pods: own}): JudgedInstance => {
        const views: PodView[] = own.map((pod: KubeObject): PodView => podView(pod, around)).sort((a: PodView, b: PodView): number => byName(a.name, b.name))
        const mark: Mark = MARKS.find((each: Mark): boolean => views.some((view: PodView): boolean => view.mark === each)) ?? 'ok'
        const worst: PodView = views.find((view: PodView): boolean => view.mark === mark && !!view.reason) ?? views.find((view: PodView): boolean => view.mark === mark)!
        const images: string[] = [...new Set(own.flatMap(({spec}: KubeObject): string[] => (spec?.containers ?? []).map(({image}: { image?: string }): string => image ?? '')))].filter(Boolean)
        const object: KubeObject | undefined = maker.kind === 'Pod' ? own[0] : owners.find(({metadata}: KubeObject): boolean => !!maker.uid && metadata.uid === maker.uid)
        const view: InstanceView = {
            apiVersion: maker.apiVersion, kind: maker.kind, namespace: own[0].metadata.namespace ?? '', name: maker.name, mark: mark,
            ready: views.filter(({ready}: PodView): boolean => ready).length, wanted: views.length, images: images, tag: tagOf(images[0] ?? ''), pods: views,
            nodes: [...new Set(views.map(({node}: PodView): string | undefined => node))].filter((node: string | undefined): node is string => !!node).sort(byName)
        }
        const description: string | undefined = object?.metadata.annotations?.[DESCRIPTION]?.trim()
        const layer: string | undefined = object && layerOf(object)
        const application: string | undefined = object && applicationOf(object)
        const since: string | undefined = worst.since
        const changed: string | undefined = views.map(({created}: PodView): string | undefined => created || undefined).reduce(later, undefined)
        if (maker.uid) view.uid = maker.uid
        if (object?.metadata.labels && Object.keys(object.metadata.labels).length) view.labels = object.metadata.labels
        if (description) view.description = description
        if (layer) view.layer = layer
        if (application) view.application = application
        if (worst.reason) view.reason = worst.reason
        if (since) view.since = since
        if (changed) view.changedAt = changed
        return {view: view, claims: claimsOf(own)}
    }).sort(({view: a}: JudgedInstance, {view: b}: JudgedInstance): number => byName(a.name, b.name) || byName(a.kind, b.kind))
}
