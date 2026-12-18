import {Exception} from 'lakutata'
import type {KubeObject} from 'shared/health'
import {isReady} from './drain.js'

/**
 * What became of the request to evict a pod. refused: a budget does not allow it now, it may later. misconfigured: it will
 * not be allowed before someone changes something, such as two budgets for one pod
 */
export interface Eviction {
    result: 'accepted' | 'gone' | 'refused' | 'misconfigured'
    /**
     * What Kubernetes says
     */
    message?: string
}

/**
 * What the life of the nodes needs of the Kubernetes API, with the rights of an administrator. The paths are those of the
 * API, such as /api/v1/nodes/node2. Each call fails with a ClusterDownException when the API does not answer, and with a
 * KubernetesException when it refuses
 */
export interface KubernetesAccess {
    /**
     * Whether the API is ready. It never fails
     */
    isReady(signal: AbortSignal): Promise<boolean>

    /**
     * @param path of a list, which may have a query
     */
    list(path: string, signal: AbortSignal): Promise<KubeObject[]>

    /**
     * @returns undefined when there is no such object
     */
    get(path: string, signal: AbortSignal): Promise<KubeObject | undefined>

    /**
     * @param path of the list it goes into
     */
    create(path: string, object: object, signal: AbortSignal): Promise<KubeObject>

    /**
     * Change an object with a merge patch: null removes a key
     */
    patch(path: string, changes: object, signal: AbortSignal): Promise<void>

    /**
     * @param path
     * @param signal
     * @param uid only this one, and not another one that came under its name
     * @returns false when there was no such object
     */
    delete(path: string, signal: AbortSignal, uid?: string): Promise<boolean>

    /**
     * Ask for a pod to be moved away, as kubectl drain does
     */
    evict(namespace: string, pod: string, signal: AbortSignal): Promise<Eviction>
}

/**
 * The Kubernetes API refused a request. The code is K8S_ and the reason Kubernetes gives, such as K8S_Forbidden
 */
export class KubernetesException extends Exception {
    public errno: string

    public readonly statusCode: number = 502

    public constructor(reason: string, message: string) {
        super('{message}', {message: message})
        this.errno = `K8S_${reason}`
    }
}

/**
 * The Kubernetes API does not answer
 */
export class ClusterDownException extends Exception {
    public errno: string = 'E_CLUSTER_DOWN'

    public readonly statusCode: number = 503
}

/**
 * The paths of the API used for the nodes
 */
export const NODES: string = '/api/v1/nodes'

export const VOLUMES: string = '/api/v1/persistentvolumes'

export const CLAIMS: string = '/api/v1/persistentvolumeclaims'

export const LEASES: string = '/apis/coordination.k8s.io/v1/namespaces/kube-node-lease/leases'

/**
 * Where the password of a node is kept: the server refuses another machine by the same name as long as it is there
 * @param name
 */
export function passwordOf(name: string): string {
    return `/api/v1/namespaces/kube-system/secrets/${name}.node-password.k3s`
}

/**
 * Whether a Node is ready now. After a restart the database still says Ready from before: it counts once the node has
 * renewed its lease since its machine was started, or has registered since, when it has no lease yet
 * @param node
 * @param leases
 * @param since when its machine was started, undefined for a machine that is not ours
 */
export function isReadySince(node: KubeObject, leases: KubeObject[], since: Date | undefined): boolean {
    if (!isReady(node)) return false
    if (!since) return true
    const lease: KubeObject | undefined = leases.find(({metadata}: KubeObject): boolean => metadata.name === node.metadata.name)
    return [lease?.spec?.renewTime as string | undefined, node.metadata.creationTimestamp].some((time: string | undefined): boolean => new Date(time ?? 0) >= since)
}
