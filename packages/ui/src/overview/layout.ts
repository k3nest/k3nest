import {useState} from 'react'
import type {NamespaceOverview, PodView, WorkloadGroup, WorkloadKind, WorkloadView} from 'shared/health'

export type Density = 'tiles' | 'compact' | 'folded'

/**
 * The density a page opens with: the more there is, the less each one gets
 */
export function densityFor(total: number): Density {
    return total <= 60 ? 'tiles' : total <= 150 ? 'compact' : 'folded'
}

export interface Placed {
    workload: WorkloadView
    /**
     * It is no longer there. Its place stays empty until the page is opened again, so that nothing moves under the pointer
     */
    gone: boolean
}

export interface Zone {
    key: string
    places: Placed[]
    /**
     * How many there were when the page was opened: that gives the group its width, which stays
     */
    size: number
    counts: WorkloadGroup['counts']
}

export function keyOf(one: { kind: string, name: string }): string {
    return `${one.kind}/${one.name}`
}

/**
 * Where everything stands, as it was when the page was opened: what is new comes to the end of its group, what is gone
 * leaves a gap. Opening the page again, or grouping it in another way, puts everything in order
 */
export function useZones(overview: NamespaceOverview): Zone[] {
    const [state, setState] = useState<{ overview: NamespaceOverview, zones: Zone[] }>(() => ({overview, zones: arrange(overview, [])}))
    if (state.overview === overview) return state.zones
    const before: Zone[] = state.overview.namespace === overview.namespace && state.overview.grouping === overview.grouping ? state.zones : []
    const zones: Zone[] = arrange(overview, before)
    setState({overview, zones})
    return zones
}

export function arrange(overview: NamespaceOverview, before: Zone[]): Zone[] {
    if (!before.length) {
        return overview.groups.map((group: WorkloadGroup) => ({key: group.key, counts: group.counts, size: group.workloads.length, places: group.workloads.map((workload: WorkloadView) => ({workload, gone: false}))}))
    }
    const groups: Map<string, WorkloadGroup> = new Map(overview.groups.map((group: WorkloadGroup) => [group.key, group]))
    const zones: Zone[] = before.map((zone: Zone) => {
        const group: WorkloadGroup | undefined = groups.get(zone.key)
        groups.delete(zone.key)
        const fresh: Map<string, WorkloadView> = new Map(group?.workloads.map((one: WorkloadView) => [keyOf(one), one]))
        const places: Placed[] = zone.places.map((place: Placed) => {
            const workload: WorkloadView | undefined = fresh.get(keyOf(place.workload))
            fresh.delete(keyOf(place.workload))
            if (!workload) return place.gone ? place : {workload: place.workload, gone: true}
            return workload === place.workload && !place.gone ? place : {workload, gone: false}
        })
        for (const workload of fresh.values()) places.push({workload, gone: false})
        return {key: zone.key, places, size: zone.size, counts: group?.counts ?? {failed: 0, warning: 0, unknown: 0, progress: 0, ok: 0, idle: 0}}
    })
    for (const group of groups.values()) zones.push({key: group.key, counts: group.counts, size: group.workloads.length, places: group.workloads.map((workload: WorkloadView) => ({workload, gone: false}))})
    return zones
}

const MOST_RINGS: number = 12

/**
 * How often each workload has changed since the page was opened, for the ring around it. When much changes at once, a
 * restart of everything for one, nobody can follow the rings, and there are none
 */
export function useChanges(overview: NamespaceOverview): Map<string, number> {
    const [state, setState] = useState<{ overview: NamespaceOverview, changes: Map<string, number> }>(() => ({overview, changes: new Map()}))
    if (state.overview === overview) return state.changes
    let changes: Map<string, number> = state.changes
    if (state.overview.namespace === overview.namespace) {
        const before: Map<string, WorkloadView> = new Map(state.overview.groups.flatMap((group: WorkloadGroup) => group.workloads.map((one: WorkloadView) => [keyOf(one), one])))
        const changed: string[] = []
        for (const group of overview.groups) {
            for (const one of group.workloads) {
                const old: WorkloadView | undefined = before.get(keyOf(one))
                if (old && old !== one && differs(old, one)) changed.push(keyOf(one))
            }
        }
        if (changed.length && changed.length <= MOST_RINGS) {
            changes = new Map(changes)
            for (const key of changed) changes.set(key, (changes.get(key) ?? 0) + 1)
        }
    }
    setState({overview, changes})
    return changes
}

function differs(old: WorkloadView, one: WorkloadView): boolean {
    const marks = (view: WorkloadView): string => view.pods.map((pod: PodView) => pod.mark).join()
    return old.mark !== one.mark || old.ready !== one.ready || old.wanted !== one.wanted || old.tag !== one.tag || marks(old) !== marks(one)
}

export interface Filter {
    text: string
    /**
     * needy: whatever needs a person
     */
    mark?: WorkloadView['mark'] | 'needy'
    kind?: 'jobs' | WorkloadKind
}

export function active(filter: Filter): boolean {
    return !!(filter.text || filter.mark || filter.kind)
}

export function fits(one: WorkloadView, filter: Filter): boolean {
    if (filter.mark === 'needy' ? one.mark !== 'failed' && one.mark !== 'warning' && one.mark !== 'unknown' : filter.mark && one.mark !== filter.mark) return false
    if (filter.kind === 'jobs' ? one.kind !== 'Job' && one.kind !== 'CronJob' : filter.kind && one.kind !== filter.kind) return false
    if (!filter.text) return true
    const text: string = filter.text.toLowerCase()
    return one.name.toLowerCase().includes(text) || one.images.some((image: string) => image.toLowerCase().includes(text)) || one.nodes.some((node: string) => node.toLowerCase() === text)
}

const RIGHT: ReadonlySet<string> = new Set(['middleware', 'monitoring', 'cloud', 'other'])

/**
 * Two columns of groups, for a very wide page: middleware and monitoring at the right, as on a drawing of the application.
 * When that leaves one side nearly empty, the groups go where there is room, in their order
 */
export function columns(zones: Zone[], height: (zone: Zone) => number): [Zone[], Zone[]] {
    const sum = (side: Zone[]): number => side.reduce((all: number, zone: Zone) => all + height(zone), 0)
    const left: Zone[] = zones.filter((zone: Zone) => !RIGHT.has(zone.key))
    const right: Zone[] = zones.filter((zone: Zone) => RIGHT.has(zone.key))
    if (left.length && right.length && Math.max(sum(left), sum(right)) < 1.9 * Math.min(sum(left), sum(right))) return [left, right]
    const sides: [Zone[], Zone[]] = [[], []]
    for (const zone of zones) sides[sum(sides[0]) <= sum(sides[1]) ? 0 : 1].push(zone)
    return sides
}
