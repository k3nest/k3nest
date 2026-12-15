import type {KubeObject} from 'shared/health'

/*
 * What the pages keep of an object. Three quarters of what the API sends are never looked at, and a phone has to hold all of
 * it
 */

const APPLIED: string = 'kubectl.kubernetes.io/last-applied-configuration'

interface Volume {
    name?: string
    persistentVolumeClaim?: object
    configMap?: { items?: object[] }
    secret?: { items?: object[] }
    projected?: object
}

type Container = Record<string, unknown> & { name: string, resources?: { limits?: { memory?: string } } }

/**
 * An object without what only the API server has a use for
 */
export function plain(object: KubeObject): KubeObject {
    const {managedFields, annotations, ...metadata} = object.metadata as KubeObject['metadata'] & { managedFields?: unknown }
    void managedFields
    if (!annotations) return {...object, metadata}
    const {[APPLIED]: applied, ...rest} = annotations
    void applied
    return {...object, metadata: {...metadata, annotations: rest}}
}

const claims = (volumes: Volume[] | undefined): Volume[] | undefined => volumes?.filter((volume: Volume) => volume.persistentVolumeClaim)

/**
 * The volumes that can tell why a pod does not start: its claims, and those that ask for single keys of a ConfigMap or a Secret.
 * The one with the token is in every pod
 */
const telling = (volumes: Volume[] | undefined): Volume[] | undefined => volumes?.filter(({name, persistentVolumeClaim, configMap, secret, projected}: Volume) =>
    persistentVolumeClaim || configMap?.items || secret?.items || (projected && !name?.startsWith('kube-api-access-')))

const ofContainer = ({name, image, restartPolicy, startupProbe, resources}: Container): object => ({
    name, image, ...restartPolicy ? {restartPolicy} : {}, ...startupProbe ? {startupProbe} : {}, ...resources?.limits?.memory ? {resources: {limits: {memory: resources.limits.memory}}} : {}
})

const ofStatus = ({name, ready, started, restartCount, state, lastState}: Container): object => ({name, ready, started, restartCount, state, lastState})

/**
 * A pod: what the judgement of its health reads, as that says itself
 */
export function pod(object: KubeObject): KubeObject {
    const {name, namespace, uid, labels, ownerReferences, creationTimestamp, deletionTimestamp} = object.metadata
    const {nodeName, restartPolicy, volumes, containers, initContainers} = object.spec ?? {}
    const {phase, reason, message, startTime, conditions, containerStatuses, initContainerStatuses, podIP} = object.status ?? {}
    return {
        metadata: {name, namespace, uid, labels, ownerReferences, creationTimestamp, deletionTimestamp},
        spec: {nodeName, restartPolicy, volumes: telling(volumes), containers: containers?.map(ofContainer), initContainers: initContainers?.map(ofContainer)},
        status: {phase, reason, message, startTime, conditions, podIP, containerStatuses: containerStatuses?.map(ofStatus), initContainerStatuses: initContainerStatuses?.map(ofStatus)}
    }
}

function template(object: KubeObject | undefined): object | undefined {
    if (!object) return undefined
    return {
        metadata: {labels: object.metadata?.labels},
        spec: {containers: object.spec?.containers?.map(({name, image}: Container) => ({name, image})), volumes: claims(object.spec?.volumes)}
    }
}

/**
 * A workload: without the environment, the mounts and the probes of its containers
 */
export function workload(object: KubeObject): KubeObject {
    const {spec, ...rest} = plain(object)
    if (spec?.jobTemplate) return {...rest, spec: {...spec, jobTemplate: {spec: {template: template(spec.jobTemplate.spec?.template)}}}} as KubeObject
    return {...rest, spec: {...spec, template: template(spec?.template)}} as KubeObject
}

/**
 * A node: without the names of all the images on it
 */
export function node(object: KubeObject): KubeObject {
    const {status, ...rest} = plain(object)
    const {images, ...said} = status ?? {}
    void images
    return {...rest, status: said} as KubeObject
}

/**
 * The resource of an operator: only who it is and what people have written on it, as nobody here knows the rest
 */
export function owner(object: KubeObject): KubeObject {
    const {name, namespace, uid, labels, annotations, resourceVersion} = plain(object).metadata
    return {metadata: {name, namespace, uid, labels, annotations, resourceVersion}}
}

const SPANS: Record<string, number> = {y: 365 * 86_400, d: 86_400, h: 3600, m: 60, s: 1}

/**
 * When something was made that is so old: 3d4h, as Kubernetes writes it in a table. As exact as that is
 */
export function madeAt(age: unknown, now: number): string | undefined {
    if (typeof age !== 'string' || !/^(\d+[ydhms])+$/.test(age)) return undefined
    const seconds: number = [...age.matchAll(/(\d+)([ydhms])/g)].reduce((sum: number, [, count, unit]) => sum + Number(count) * SPANS[unit], 0)
    return new Date(now - seconds * 1000).toISOString()
}
