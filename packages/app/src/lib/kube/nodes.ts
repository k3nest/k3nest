import type {KubeObject} from './watch.js'

/**
 * A node as Kubernetes sees it: what the supervisor keeps of it
 */
export interface KubeNode {
    name: string
    uid: string
    ready: boolean
    schedulable: boolean
    /**
     * The version of its kubelet, which is the one of k3s
     */
    version: string
    /**
     * The addresses of its pods. Not there until Kubernetes has given it some
     */
    podCIDR?: string
    addresses: string[]
    labels: Record<string, string>
    taints: { key: string, value?: string, effect: string }[]
}

interface NodeObject extends KubeObject {
    spec?: { podCIDR?: string, unschedulable?: boolean, taints?: { key: string, value?: string, effect: string }[] }
    status?: {
        conditions?: { type: string, status: string }[]
        addresses?: { type: string, address: string }[]
        nodeInfo?: { kubeletVersion?: string }
    }
}

/**
 * Keep of a node what others ask for. The rest changes every few minutes, and holds the names of all its images
 * @param object
 */
export function kubeNode(object: KubeObject): KubeNode {
    const {metadata, spec = {}, status = {}} = object as NodeObject
    return {
        name: metadata.name,
        uid: metadata.uid ?? '',
        ready: status.conditions?.some((condition): boolean => condition.type === 'Ready' && condition.status === 'True') ?? false,
        schedulable: !spec.unschedulable,
        version: status.nodeInfo?.kubeletVersion ?? '',
        podCIDR: spec.podCIDR,
        addresses: (status.addresses ?? []).filter(({type}): boolean => type.endsWith('IP')).map(({address}): string => address),
        labels: metadata.labels ?? {},
        taints: spec.taints ?? []
    }
}
