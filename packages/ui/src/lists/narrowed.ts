import {useMemo} from 'react'
import type {Reason} from 'shared'
import type {KubeObject, WorkloadKind} from 'shared/health'
import {KINDS, pathOfKind, type Kind} from '../data/kinds'
import type {ListSpec, ListState} from '../data/list'
import {useList} from '../data/store'
import {useSelecting} from './selecting'
import type {Selecting} from './terms'

const WORKLOADS: readonly [WorkloadKind, Kind][] = [['Deployment', KINDS.deployments], ['StatefulSet', KINDS.statefulSets], ['DaemonSet', KINDS.daemonSets], ['CronJob', KINDS.cronJobs], ['Job', KINDS.jobs]]

/**
 * Which workloads the selectors leave, as the API says: the overview has its own lists, of everything
 */
export interface Narrowed {
    /**
     * Not there as long as it is being asked
     */
    fits?: ReadonlySet<string>
    /**
     * None of the kinds can be asked for this
     */
    reason?: Reason
    /**
     * These cannot, as a field is not one of theirs
     */
    without: WorkloadKind[]
}

/**
 * @param kind all, or the one that is shown
 * @returns nothing when there is no selector
 */
export function useNarrowed(namespace: string, kind: 'all' | WorkloadKind): Narrowed | undefined {
    const selecting: Selecting = useSelecting()
    const on: boolean = !!(selecting.labelSelector || selecting.fieldSelector)
    const spec = (which: WorkloadKind, of: Kind): ListSpec | undefined => on && (kind === 'all' || kind === which) ? {path: pathOfKind(of, namespace), table: true, ...selecting} : undefined
    //Always the same five, in the same order: they are hooks
    const states: ListState[] = [
        useList(spec(...WORKLOADS[0])), useList(spec(...WORKLOADS[1])), useList(spec(...WORKLOADS[2])), useList(spec(...WORKLOADS[3])), useList(spec(...WORKLOADS[4]))
    ]
    const asked = WORKLOADS.map(([which], i: number) => ({which, state: states[i]})).filter(({which}) => on && (kind === 'all' || kind === which))
    const refused = asked.filter(({state}) => state.reason && !state.items)
    const ready: boolean = asked.every(({state}) => state.items || state.reason)
    //Names hold no space. The same ones are the same set, whatever else has changed in the lists
    const names: string | undefined = on && ready ? asked.flatMap(({which, state}) => (state.items ?? []).map(({metadata}: KubeObject) => `${which}/${metadata.name}`)).join(' ') : undefined
    const fits: ReadonlySet<string> | undefined = useMemo(() => names === undefined ? undefined : new Set(names.split(' ')), [names])
    if (!on) return undefined
    if (refused.length === asked.length) return {reason: refused[0].state.reason, without: []}
    return {fits, without: ready ? refused.map(({which}) => which) : []}
}
