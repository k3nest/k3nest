import {controllerOf} from './kube.js'
import type {ClusterData, KubeObject, WorkloadKind} from './types.js'
import {balancedServiceOf} from './workloads.js'

/**
 * The kinds that keep pods running, in the order of a page that is grouped by kind
 */
export const SERVING_KINDS: readonly WorkloadKind[] = ['Deployment', 'StatefulSet', 'DaemonSet']

export const WORKLOAD_KINDS: readonly WorkloadKind[] = [...SERVING_KINDS, 'CronJob', 'Job']

/**
 * The lists of the workloads, by kind
 */
export const WORKLOAD_LISTS: Readonly<Record<WorkloadKind, 'deployments' | 'statefulSets' | 'daemonSets' | 'cronJobs' | 'jobs'>> = {
    Deployment: 'deployments', StatefulSet: 'statefulSets', DaemonSet: 'daemonSets', CronJob: 'cronJobs', Job: 'jobs'
}

/**
 * An object, and its kind: the objects of a list do not tell it
 */
export interface Workload {
    kind: WorkloadKind
    object: KubeObject
}

/**
 * The workloads as a person sees them: without the runs of the CronJobs, and without the load balancers of k3s
 * @param data
 * @param namespace all of them without it
 */
export function workloadsIn(data: ClusterData, namespace?: string): Workload[] {
    const workloads: Workload[] = []
    for (const kind of WORKLOAD_KINDS) for (const object of data[WORKLOAD_LISTS[kind]] ?? []) {
        if (namespace !== undefined && object.metadata.namespace !== namespace) continue
        if (kind === 'Job' && controllerOf(object)?.kind === 'CronJob') continue
        if (kind === 'DaemonSet' && balancedServiceOf(object)) continue
        workloads.push({kind: kind, object: object})
    }
    return workloads
}
