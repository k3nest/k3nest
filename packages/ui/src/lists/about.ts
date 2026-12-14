import type {WorkloadKind} from 'shared/health'

/**
 * What the controllers put behind the name of a workload, for the things they make of it: ReplicaSets, Jobs, pods
 */
const BEHIND: Record<WorkloadKind, string> = {
    Deployment: '[a-z0-9]{5,11}(-[a-z0-9]{5})?',
    StatefulSet: '\\d+',
    DaemonSet: '[a-z0-9]{5}',
    CronJob: '\\d{6,11}(-[a-z0-9]{5})?',
    Job: '[a-z0-9]{5}'
}

/**
 * Whether an event is about a workload, or about something that was made of it. Names are all an event has of what is gone
 * already
 */
export function aboutWorkload(kind: WorkloadKind, name: string): (kind: string, name: string) => boolean {
    const made: RegExp = new RegExp(`^${name.replace(/[.\\]/g, '\\$&')}-${BEHIND[kind]}$`)
    return (other: string, its: string) => other === kind && its === name || (other === 'Pod' || other === 'ReplicaSet' || other === 'Job') && made.test(its)
}
