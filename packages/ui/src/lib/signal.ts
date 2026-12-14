import {useSyncExternalStore} from 'react'

/**
 * Something that is open or not, opened from one place and drawn in another
 */
export interface Signal {
    set(open: boolean): void
    use(): boolean
    get(): boolean
}

export function signal(): Signal {
    let open: boolean = false
    const listeners: Set<() => void> = new Set()
    const get = (): boolean => open
    const subscribe = (listener: () => void): (() => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
    }
    return {
        get,
        set: (next: boolean) => {
            open = next
            for (const listener of listeners) listener()
        },
        use: () => useSyncExternalStore(subscribe, get, () => false)
    }
}
