import {useCallback, useEffect, useState} from 'react'
import type {Reason} from 'shared'
import {isPending, type HelmRelease, type HelmRun} from 'shared/helm'
import type {KubeObject, Mark} from 'shared/health'
import {reasonOf} from '../api/http'
import type {ListState} from '../data/list'
import {orders, useList} from '../data/store'
import type {HelmApi} from './model'

export interface Asked<T> {
    /**
     * What was said last: it stays while it is asked again
     */
    value?: T
    reason?: Reason
    busy: boolean
    again: () => void
}

/**
 * Ask for something when the page opens, and whenever the key is another one
 * @param key of the question; undefined: nothing is asked
 * @param every in milliseconds: again and again, while the page is in sight. Helm tells nobody when something has changed
 */
export function useAsked<T>(key: string | undefined, ask: () => Promise<T>, every?: number): Asked<T> {
    const [state, setState] = useState<{ key?: string, value?: T, reason?: Reason, busy: boolean }>({busy: false})
    const [turn, setTurn] = useState<number>(0)
    useEffect(() => {
        if (key === undefined) return
        let wanted: boolean = true
        let timer: ReturnType<typeof setTimeout> | undefined
        const once = (): void => {
            if (document.hidden) return later()
            setState((before) => before.key === key ? {...before, busy: true} : {key, busy: true})
            ask().then((value: T) => wanted && setState({key, value, busy: false}), (error: unknown) => wanted && setState((before) => ({...before, key, reason: reasonOf(error), busy: false}))).finally(later)
        }
        const later = (): void => {
            if (wanted && every) timer = setTimeout(once, every)
        }
        once()
        return () => {
            wanted = false
            clearTimeout(timer)
        }
        // What is asked is told by the key
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, turn, every])
    const again = useCallback(() => setTurn((before: number) => before + 1), [])
    const mine: boolean = state.key === key
    return {...mine ? {value: state.value, reason: state.reason} : {}, busy: key !== undefined && (!mine || state.busy), again}
}

/**
 * Helm is there only where the supervisor runs it
 */
export const helmOf = (): HelmApi => orders().helm!

/**
 * The changes helm makes now, and the last ones it made
 */
export function useRuns(): Asked<HelmRun[]> {
    const [busy, setBusy] = useState<boolean>(false)
    const runs: Asked<HelmRun[]> = useAsked('runs', () => helmOf().runs(), busy ? 1500 : 10_000)
    const now: boolean = !!runs.value?.some(({state}: HelmRun) => state === 'running')
    if (now !== busy) setBusy(now)
    return runs
}

export const runOf = (runs: readonly HelmRun[] | undefined, {name, namespace}: Pick<HelmRelease, 'name' | 'namespace'>): HelmRun | undefined => runs?.find((run: HelmRun) => run.release === name && run.namespace === namespace && run.state === 'running')

/**
 * The releases that k3s keeps by itself, as its HelmChart objects say. What somebody changes of them does not last
 */
export function useKeptByK3s(): ReadonlySet<string> {
    const charts: ListState = useList({path: '/apis/helm.cattle.io/v1/helmcharts'})
    return new Set((charts.items ?? []).map(({metadata, spec}: KubeObject) => `${spec?.targetNamespace || metadata.namespace}/${metadata.name}`))
}

/**
 * How a release stands. One whose change was broken off needs a person, though helm calls it under way
 */
export function markOf(release: Pick<HelmRelease, 'status'>, running: boolean): Mark {
    if (running) return 'progress'
    if (isPending(release)) return 'warning'
    return ({deployed: 'ok', failed: 'failed', unknown: 'unknown'} as Partial<Record<HelmRelease['status'], Mark>>)[release.status] ?? 'idle'
}
