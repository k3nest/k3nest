import type {WorkloadKind} from 'shared/health'
import {isCustom, KINDS, type Kind} from '../data/kinds.ts'

/**
 * One object that shall be deleted
 */
export interface Removal {
    kind: Kind
    name: string
    namespace?: string
    /**
     * Where it is known, one of the same name that came in the meantime is left alone
     */
    uid?: string
}

export const KIND_OF: Record<WorkloadKind, Kind> = {Deployment: KINDS.deployments, StatefulSet: KINDS.statefulSets, DaemonSet: KINDS.daemonSets, CronJob: KINDS.cronJobs, Job: KINDS.jobs}

const WORKLOADS: ReadonlySet<string> = new Set(Object.keys(KIND_OF))

export const isWorkload = ({kind}: Pick<Kind, 'kind'>): boolean => WORKLOADS.has(kind)

/**
 * Whether more is lost than the object itself, so that a click is not enough. What belongs to no namespace is used by all of them, and
 * with the resource of an operator may go a whole database
 */
export const isGrave = (all: readonly Removal[]): boolean => all.some(({kind}: Removal) => isWorkload(kind) || kind.kind === 'PersistentVolumeClaim' || !kind.namespaced || isCustom(kind))

/**
 * What is not deleted here. A node is taken out of the cluster by k3nest, which also looks after its machine and its pods. Without
 * the roles of k3nest nobody gets to Kubernetes through these pages any more, and without its own namespaces and roles there is no
 * cluster
 */
export const isKept = ({group, resource}: Pick<Kind, 'group' | 'resource'>, name: string): boolean => {
    const of: string = `${group}/${resource}`
    if (of === '/nodes') return true
    if (of === '/namespaces') return ['default', 'kube-system', 'kube-public', 'kube-node-lease'].includes(name)
    if (of === '/serviceaccounts') return name === 'k3nest-gateway'
    return group === 'rbac.authorization.k8s.io' && (name.startsWith('k3nest:') || name.startsWith('system:') || name === 'cluster-admin' || name === 'view' || name === 'edit')
}

/**
 * What has to be typed before it is done: the name of one, the number of many. Whoever counts has looked at the list
 */
export const proofOf = (all: readonly Removal[]): string | undefined => isGrave(all) ? all.length === 1 ? all[0].name : String(all.length) : undefined
