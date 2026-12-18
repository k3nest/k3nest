import type {PodView, WorkloadView} from 'shared/health'
import type {Reason} from 'shared'
import type {Asked} from './asked.ts'

export interface Outcome {
    state: 'going' | 'done' | 'warning' | 'failed'
    /**
     * Why it goes wrong
     */
    reason?: Reason
}

/**
 * Why no new pod comes, or not enough of them. These are said of the workload, not of a pod
 */
const OF_THE_CHANGE: ReadonlySet<string> = new Set(['rolloutStuck', 'quotaReached', 'podsForbidden', 'podsRefused'])

//The pods of a StatefulSet keep their names
const nameOf = ({name, created}: PodView): string => `${name} ${created}`

/**
 * The pods a workload has, to tell those that come later from them
 * @param workload
 */
export function podsOf(workload: WorkloadView | undefined): ReadonlySet<string> {
    return new Set(workload?.pods.map(nameOf))
}

/**
 * What became of a change. Only the pods made since count against it: the others had their trouble before, and the change is
 * often made to end it
 * @param what
 * @param before the pods there were when it was ordered
 * @param workload as it is now
 * @param waited whether there was time enough for Kubernetes to begin
 */
export function outcomeOf(what: Asked['what'], before: ReadonlySet<string>, workload: WorkloadView, waited: boolean): Outcome {
    const {mark, reason, pods, wanted, rolling, paused} = workload
    const fresh: PodView[] = pods.filter((pod: PodView) => !before.has(nameOf(pod)))
    const bad: PodView | undefined = fresh.find((pod: PodView) => pod.mark === 'failed') ?? fresh.find((pod: PodView) => pod.mark === 'warning')
    if (bad) return {state: bad.mark as 'failed' | 'warning', reason: bad.reason}
    //The mark of the workload is that of its worst pod: an old one with a warning covers a new one that is still starting
    if (!waited || mark === 'progress' || fresh.some((pod: PodView) => pod.mark === 'progress')) return {state: 'going'}
    if (reason && OF_THE_CHANGE.has(reason.code)) return {state: mark === 'failed' ? 'failed' : 'warning', reason}
    if (what === 'scale' || what === 'start') return {state: mark === 'idle' || pods.length === wanted ? 'done' : 'going'}
    //New pods are no sign of it: going back to a version whose pods still run makes none
    return {state: rolling || paused ? 'going' : 'done'}
}
