import {useCallback, useSyncExternalStore} from 'react'
import {joined, sumOf, type UsageHistory, type UsageSeries} from 'shared/usage'
import type {WorkloadKind} from 'shared/health'
import {orders} from './store'

/**
 * What pods and nodes have used over the last hours, as the supervisor keeps it
 */
export interface UsageApi {
    pods(namespace: string, since: number | undefined, signal: AbortSignal): Promise<UsageHistory>
    nodes(since: number | undefined, signal: AbortSignal): Promise<UsageHistory>
}

/**
 * As long as the supervisor keeps it
 */
export const KEPT: number = 6 * 3600_000

interface Followed {
    history?: UsageHistory
    listeners: Set<() => void>
    timer?: ReturnType<typeof setTimeout>
    stop: AbortController
}

/**
 * One history for each namespace, and one of the nodes, for all that show it: after the first answer only what is new is asked for
 */
const followed: Map<string, Followed> = new Map()

function follow(key: string, ask: (since: number | undefined, signal: AbortSignal) => Promise<UsageHistory>): Followed {
    const known: Followed | undefined = followed.get(key)
    if (known) return known
    const one: Followed = {listeners: new Set(), stop: new AbortController()}
    const again = (after: number): void => {
        one.timer = setTimeout(() => void take(), after)
    }
    const take = async (): Promise<void> => {
        //A page that is not seen asks nothing
        if (!document.hidden) {
            try {
                const next: UsageHistory = await ask(one.history?.at.at(-1), one.stop.signal)
                const history: UsageHistory = joined(one.history, next, KEPT)
                if (history !== one.history) {
                    one.history = history
                    for (const listener of one.listeners) listener()
                }
            } catch {
                //Nothing is drawn of what is not known, and it is asked again
            }
        }
        if (!one.stop.signal.aborted) again(one.history?.every ?? 30_000)
    }
    followed.set(key, one)
    void take()
    return one
}

function release(key: string, listener: () => void): void {
    const one: Followed | undefined = followed.get(key)
    if (!one) return
    one.listeners.delete(listener)
    if (one.listeners.size) return
    one.stop.abort()
    clearTimeout(one.timer)
    followed.delete(key)
}

/**
 * The history of the pods of a namespace, or of the nodes. undefined while it is not known, and where nobody keeps one
 */
export function useHistory(namespace: string | undefined, nodes: boolean = false): UsageHistory | undefined {
    const api: UsageApi | undefined = orders().usage
    const key: string | undefined = !api ? undefined : nodes ? 'nodes' : namespace ? `pods/${namespace}` : undefined
    //The same as long as it is about the same: another one would ask for all of it again
    const subscribe = useCallback((listener: () => void): (() => void) => {
        if (!key || !api) return () => undefined
        follow(key, nodes ? (since, signal) => api.nodes(since, signal) : (since, signal) => api.pods(namespace!, since, signal)).listeners.add(listener)
        return () => release(key, listener)
    }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
    return useSyncExternalStore(subscribe, () => key ? followed.get(key)?.history : undefined, () => undefined)
}

const escaped = (name: string): string => name.replace(/[.]/g, '\\.')

/**
 * The names its controller gives the pods of a workload. Those that are gone are part of its history too
 */
export function isPodOf(kind: WorkloadKind, workload: string, pod: string): boolean {
    const name: string = escaped(workload)
    const pattern: string = {Deployment: `${name}-[a-z0-9]{1,10}-[a-z0-9]{5}`, StatefulSet: `${name}-\\d+`, DaemonSet: `${name}-[a-z0-9]{5}`, CronJob: `${name}-\\d+-[a-z0-9]{5}`, Job: `${name}-[a-z0-9]{5}`}[kind]
    return new RegExp(`^${pattern}$`).test(pod)
}

/**
 * What all pods of a workload used together, at each time
 */
export const workloadUsage = (history: UsageHistory, kind: WorkloadKind, workload: string): UsageSeries => sumOf(history, Object.keys(history.series).filter((pod: string) => isPodOf(kind, workload, pod)))
