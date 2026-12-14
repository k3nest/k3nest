import {byName} from './kube.js'
import {LAYERS} from './layers.js'
import {SERVING_KINDS, WORKLOAD_KINDS} from './lists.js'
import {MARKS, type Grouping, type Mark, type WorkloadGroup, type WorkloadView} from './types.js'

/**
 * The key of the group of those that belong to no application
 */
export const NO_APPLICATION: string = ''

/**
 * Count marks. All of them are there, also the ones that count nothing
 * @param things
 */
export function countMarks(things: readonly { mark: Mark }[]): Record<Mark, number> {
    const counts: Record<Mark, number> = {failed: 0, warning: 0, unknown: 0, progress: 0, ok: 0, idle: 0}
    for (const {mark} of things) counts[mark]++
    return counts
}

/**
 * The mark that needs a person most. ok when there is none at all
 * @param counts
 */
export function worstOf(counts: Record<Mark, number>): Mark {
    return MARKS.find((mark: Mark): boolean => counts[mark] > 0) ?? 'ok'
}

/**
 * The grouping that says most about these workloads: by layer when at least half have one, else by application when at least
 * half have one and there are several, else by kind. Jobs are not asked for a layer, as long as there is something else
 * @param workloads
 */
export function bestGrouping(workloads: readonly WorkloadView[]): Grouping {
    const serving: WorkloadView[] = workloads.filter((workload: WorkloadView): boolean => SERVING_KINDS.includes(workload.kind))
    const asked: readonly WorkloadView[] = serving.length ? serving : workloads
    const layered: number = asked.filter((workload: WorkloadView): boolean => !!workload.layer).length
    if (asked.length && layered * 2 >= asked.length) return 'layer'
    const applications: string[] = workloads.flatMap(({application}: WorkloadView): string[] => application ? [application] : [])
    return applications.length * 2 >= workloads.length && new Set(applications).size > 1 ? 'application' : 'kind'
}

/**
 * The group a workload belongs to
 */
function groupOf(workload: WorkloadView, grouping: Grouping): string {
    if (grouping === 'kind') return workload.kind
    if (grouping === 'application') return workload.application ?? NO_APPLICATION
    return workload.layer ?? (SERVING_KINDS.includes(workload.kind) ? 'other' : 'task')
}

/**
 * The order of the groups: as in LAYERS, with the layers someone invented after the known ones; by name; or as in WORKLOAD_KINDS
 */
function placeOf(key: string, grouping: Grouping): number {
    if (grouping === 'application') return key === NO_APPLICATION ? 1 : 0
    const order: readonly string[] = grouping === 'layer' ? LAYERS : WORKLOAD_KINDS
    const place: number = order.indexOf(key)
    return place >= 0 ? place : order.indexOf('task') - 0.5
}

/**
 * Put workloads into groups. Their order is by name and never depends on their state, so that everything stays where it is
 * @param workloads
 * @param grouping
 */
export function groupsOf(workloads: readonly WorkloadView[], grouping: Grouping): WorkloadGroup[] {
    const groups: Map<string, WorkloadView[]> = new Map()
    for (const workload of workloads) {
        const key: string = groupOf(workload, grouping)
        const known: WorkloadView[] | undefined = groups.get(key)
        if (known) known.push(workload)
        else groups.set(key, [workload])
    }
    return [...groups.entries()]
        .sort(([a]: [string, WorkloadView[]], [b]: [string, WorkloadView[]]): number => placeOf(a, grouping) - placeOf(b, grouping) || byName(a, b))
        .map(([key, some]: [string, WorkloadView[]]): WorkloadGroup => ({
            key: key,
            counts: countMarks(some),
            workloads: some.sort((a: WorkloadView, b: WorkloadView): number => byName(a.name, b.name) || byName(a.kind, b.kind))
        }))
}
