import type {WorkloadKind} from 'shared/health'
import {KINDS, type Kind} from '../data/kinds.ts'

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
 * Whether more is lost than the object itself, so that a click is not enough
 */
export const isGrave = (all: readonly Removal[]): boolean => all.some(({kind}: Removal) => isWorkload(kind) || kind.kind === 'PersistentVolumeClaim')

/**
 * What has to be typed before it is done: the name of one, the number of many. Whoever counts has looked at the list
 */
export const proofOf = (all: readonly Removal[]): string | undefined => isGrave(all) ? all.length === 1 ? all[0].name : String(all.length) : undefined
