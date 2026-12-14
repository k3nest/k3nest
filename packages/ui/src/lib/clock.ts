import {useSyncExternalStore} from 'react'

/*
 * One timer for every age on the page. It beats each second, and whoever shows minutes is drawn again only when its text
 * changes
 */
const listeners: Set<() => void> = new Set()
let timer: ReturnType<typeof setInterval> | undefined

/**
 * Whose time something was written down in: Kubernetes runs in a virtual machine, with a clock of its own
 */
export type Clock = 'cluster' | 'k3nest'

const offsets: Record<Clock, number> = {cluster: 0, k3nest: 0}

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    timer ??= setInterval(() => {
        for (const each of listeners) each()
    }, 1000)
    return () => {
        listeners.delete(listener)
        if (listeners.size) return
        clearInterval(timer)
        timer = undefined
    }
}

/**
 * The time there, as the clock of a browser may be wrong, and ages come from the data
 */
export function now(clock: Clock = 'cluster'): number {
    return Date.now() + offsets[clock]
}

/**
 * Learn the time of a clock from an answer. Answers take a moment, and tell whole seconds: what is less than two is nothing
 */
export function setTime(clock: Clock, time: number): void {
    if (!Number.isFinite(time)) return
    const offset: number = time - Date.now()
    offsets[clock] = Math.abs(offset) < 2000 ? 0 : offset
}

/**
 * What read makes of the time of now. It is drawn again only when the result differs, so read should give a text
 */
export function useClock<T extends string | number | boolean>(read: (now: number) => T, clock: Clock = 'cluster'): T {
    return useSyncExternalStore(subscribe, () => read(now(clock)), () => read(0))
}
