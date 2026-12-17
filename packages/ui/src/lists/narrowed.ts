import {useMemo} from 'react'
import type {Reason} from 'shared'
import type {KubeObject, WorkloadKind} from 'shared/health'
import {KIND_OF} from '../change/removal'
import {pathOfKind} from '../data/kinds'
import type {ListState} from '../data/list'
import {useList} from '../data/store'
import {useSelecting} from './selecting'
import type {Selecting} from './terms'

/**
 * Which workloads the selectors leave, as the API says: the overview has its own lists, of everything
 */
export interface Narrowed {
    /**
     * By name. Not there as long as it is being asked
     */
    fits?: ReadonlySet<string>
    /**
     * The API does not take what was asked
     */
    reason?: Reason
}

/**
 * @returns nothing when there is no selector
 */
export function useNarrowed(namespace: string, kind: WorkloadKind): Narrowed | undefined {
    const selecting: Selecting = useSelecting()
    const on: boolean = !!(selecting.labelSelector || selecting.fieldSelector)
    const {items, reason}: ListState = useList(on ? {path: pathOfKind(KIND_OF[kind], namespace), table: true, ...selecting} : undefined)
    //Names hold no space. The same ones are the same set, whatever else has changed in the list
    const names: string | undefined = on ? items?.map(({metadata}: KubeObject) => metadata.name).join(' ') : undefined
    const fits: ReadonlySet<string> | undefined = useMemo(() => names === undefined ? undefined : new Set(names.split(' ')), [names])
    if (!on) return undefined
    return fits ? {fits} : {reason}
}
