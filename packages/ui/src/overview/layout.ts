import {useState} from 'react'
import {isInstance, membersOf, type NamespaceOverview, type PodView, type Running, type WorkloadGroup, type WorkloadKind} from 'shared/health'

export type Density = 'tiles' | 'compact' | 'folded'

/**
 * The density a page opens with: the more there is, the less each one gets
 */
export function densityFor(total: number): Density {
    return total <= 60 ? 'tiles' : total <= 150 ? 'compact' : 'folded'
}

export interface Placed {
    workload: Running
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

const place = (order: string[], key: string): number => order.indexOf(key) < 0 ? order.length : order.indexOf(key)

export function arrange(overview: NamespaceOverview, before: Zone[]): Zone[] {
    if (!before.length) {
        return overview.groups.map((group: WorkloadGroup) => ({key: group.key, counts: group.counts, size: membersOf(group).length, places: membersOf(group).map((workload: Running) => ({workload, gone: false}))}))
    }
    const groups: Map<string, WorkloadGroup> = new Map(overview.groups.map((group: WorkloadGroup) => [group.key, group]))
    //What stands in another group now has moved, and leaves no gap: a person has sent it there, or more is known of it
    const there: ReadonlySet<string> = new Set(overview.groups.flatMap((group: WorkloadGroup) => membersOf(group).map(keyOf)))
    const zones: Zone[] = before.map((zone: Zone) => {
        const group: WorkloadGroup | undefined = groups.get(zone.key)
        groups.delete(zone.key)
        const fresh: Map<string, Running> = new Map((group ? membersOf(group) : []).map((one: Running) => [keyOf(one), one]))
        const places: Placed[] = zone.places.flatMap((place: Placed) => {
            const workload: Running | undefined = fresh.get(keyOf(place.workload))
            fresh.delete(keyOf(place.workload))
            if (!workload) return there.has(keyOf(place.workload)) ? [] : [place.gone ? place : {workload: place.workload, gone: true}]
            return [workload === place.workload && !place.gone ? place : {workload, gone: false}]
        })
        for (const workload of fresh.values()) places.push({workload, gone: false})
        return {key: zone.key, places, size: zone.size, counts: group?.counts ?? {failed: 0, warning: 0, unknown: 0, progress: 0, ok: 0, idle: 0}}
    })
    for (const group of groups.values()) zones.push({key: group.key, counts: group.counts, size: membersOf(group).length, places: membersOf(group).map((workload: Running) => ({workload, gone: false}))})
    //A layer that was empty until now has its place between the others
    const order: string[] = overview.groups.map(({key}: WorkloadGroup) => key)
    return overview.grouping === 'layer' ? zones.filter((zone: Zone) => zone.places.length).sort((one: Zone, other: Zone) => place(order, one.key) - place(order, other.key)) : zones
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
        const before: Map<string, Running> = new Map(state.overview.groups.flatMap((group: WorkloadGroup) => membersOf(group).map((one: Running) => [keyOf(one), one])))
        const changed: string[] = []
        for (const group of overview.groups) {
            for (const one of membersOf(group)) {
                const old: Running | undefined = before.get(keyOf(one))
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

function differs(old: Running, one: Running): boolean {
    const marks = (view: Running): string => view.pods.map((pod: PodView) => pod.mark).join()
    return old.mark !== one.mark || old.ready !== one.ready || old.wanted !== one.wanted || old.tag !== one.tag || old.description !== one.description || marks(old) !== marks(one)
}

export interface Filter {
    text: string
    /**
     * needy: whatever needs a person
     */
    mark?: Running['mark'] | 'needy'
    kind?: 'jobs' | 'instances' | WorkloadKind
}

export function active(filter: Filter): boolean {
    return !!(filter.text || filter.mark || filter.kind)
}

export function fits(one: Running, filter: Filter): boolean {
    if (filter.mark === 'needy' ? one.mark !== 'failed' && one.mark !== 'warning' && one.mark !== 'unknown' : filter.mark && one.mark !== filter.mark) return false
    if (filter.kind === 'instances' ? !isInstance(one) : filter.kind === 'jobs' ? one.kind !== 'Job' && one.kind !== 'CronJob' : filter.kind && one.kind !== filter.kind) return false
    if (!filter.text) return true
    const text: string = filter.text.toLowerCase()
    return one.name.toLowerCase().includes(text) || !!one.description?.toLowerCase().includes(text) || one.images.some((image: string) => image.toLowerCase().includes(text)) || one.nodes.some((node: string) => node.toLowerCase() === text)
}
