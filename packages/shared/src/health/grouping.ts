import {byName} from './kube.js'
import {DEFAULT_LAYER} from './layers.js'
import {WORKLOAD_KINDS} from './lists.js'
import {MARKS, type Grouping, type LayerSpec, type Mark, type WorkloadGroup, type WorkloadKind, type WorkloadView} from './types.js'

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
 * The group a workload belongs to
 */
function groupOf(workload: WorkloadView, grouping: Grouping): string {
    if (grouping === 'kind') return workload.kind
    if (grouping === 'application') return workload.application ?? NO_APPLICATION
    return workload.layer ?? DEFAULT_LAYER
}

/**
 * The order of the groups: as the layers are in the layout, then those that only a label knows; by
 * name; or as in WORKLOAD_KINDS
 */
function placeOf(key: string, grouping: Grouping, layers: readonly LayerSpec[]): number {
    if (grouping === 'application') return key === NO_APPLICATION ? 1 : 0
    if (grouping === 'kind') return WORKLOAD_KINDS.indexOf(key as WorkloadKind)
    const place: number = layers.findIndex(({id}: LayerSpec): boolean => id === key)
    //The default layer stays last, unless somebody has put it elsewhere
    return key === DEFAULT_LAYER && place === layers.length - 1 ? Infinity : place >= 0 ? place : layers.length
}

/**
 * Put workloads into groups. Their order is by name and never depends on their state, so that everything stays where it is
 * @param workloads
 * @param grouping
 * @param layers in their order
 */
export function groupsOf(workloads: readonly WorkloadView[], grouping: Grouping, layers: readonly LayerSpec[] = []): WorkloadGroup[] {
    const groups: Map<string, WorkloadView[]> = new Map()
    for (const workload of workloads) {
        const key: string = groupOf(workload, grouping)
        const known: WorkloadView[] | undefined = groups.get(key)
        if (known) known.push(workload)
        else groups.set(key, [workload])
    }
    return [...groups.entries()]
        .sort(([a]: [string, WorkloadView[]], [b]: [string, WorkloadView[]]): number => Math.sign(placeOf(a, grouping, layers) - placeOf(b, grouping, layers)) || byName(a, b))
        .map(([key, some]: [string, WorkloadView[]]): WorkloadGroup => ({
            key: key,
            counts: countMarks(some),
            workloads: some.sort((a: WorkloadView, b: WorkloadView): number => byName(a.name, b.name) || byName(a.kind, b.kind))
        }))
}
