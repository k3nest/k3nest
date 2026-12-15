import {byName} from './kube.js'
import {DEFAULT_LAYER} from './layers.js'
import {WORKLOAD_KINDS} from './lists.js'
import {MARKS, type Grouping, type LayerSpec, type InstanceView, type Mark, type WorkloadGroup, type WorkloadKind, type WorkloadView} from './types.js'

/**
 * The key of the group of those that belong to no application
 */
export const NO_APPLICATION: string = ''

/**
 * Whatever has a tile on the map of a namespace
 */
export type Running = WorkloadView | InstanceView

export const isInstance = (one: Running): one is InstanceView => 'apiVersion' in one

export const membersOf = ({workloads, instances = []}: WorkloadGroup): Running[] => [...workloads, ...instances]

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
function groupOf(workload: WorkloadView | InstanceView, grouping: Grouping): string {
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
    if (grouping === 'kind') {
        const known: number = WORKLOAD_KINDS.indexOf(key as WorkloadKind)
        return known < 0 ? WORKLOAD_KINDS.length : known
    }
    const place: number = layers.findIndex(({id}: LayerSpec): boolean => id === key)
    //The default layer stays last, unless somebody has put it elsewhere
    return key === DEFAULT_LAYER && place === layers.length - 1 ? Infinity : place >= 0 ? place : layers.length
}

/**
 * Put workloads into groups. Their order is by name and never depends on their state, so that everything stays where it is
 * @param workloads
 * @param grouping
 * @param layers in their order
 * @param instances what runs beside the workloads
 */
export function groupsOf(workloads: readonly WorkloadView[], grouping: Grouping, layers: readonly LayerSpec[] = [], instances: readonly InstanceView[] = []): WorkloadGroup[] {
    const groups: Map<string, { workloads: WorkloadView[], instances: InstanceView[] }> = new Map()
    const groupFor = (key: string): { workloads: WorkloadView[], instances: InstanceView[] } => {
        const group = groups.get(key) ?? {workloads: [], instances: []}
        groups.set(key, group)
        return group
    }
    for (const workload of workloads) groupFor(groupOf(workload, grouping)).workloads.push(workload)
    for (const instance of instances) groupFor(groupOf(instance, grouping)).instances.push(instance)
    return [...groups.entries()]
        .sort(([a]: [string, unknown], [b]: [string, unknown]): number => Math.sign(placeOf(a, grouping, layers) - placeOf(b, grouping, layers)) || byName(a, b))
        .map(([key, {workloads: some, instances: others}]): WorkloadGroup => ({
            key: key,
            counts: countMarks([...some, ...others]),
            workloads: some.sort((a: WorkloadView, b: WorkloadView): number => byName(a.name, b.name) || byName(a.kind, b.kind)),
            //They are sorted already
            ...(others.length ? {instances: others} : {})
        }))
}
