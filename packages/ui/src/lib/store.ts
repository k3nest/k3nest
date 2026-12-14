import {useSyncExternalStore} from 'react'

/**
 * A value that the pages follow
 */
export interface Store<T> {
    get(): T
    set(value: T): void
    subscribe(listener: () => void): () => void
    /**
     * In a component: the value, or a part of it. read has to give the same object as long as nothing changed in it
     */
    use(): T
    use<P>(read: (value: T) => P): P
}

export function store<T>(initial: T): Store<T> {
    let value: T = initial
    const listeners: Set<() => void> = new Set()
    const get = (): T => value
    const subscribe = (listener: () => void): (() => void) => {
        listeners.add(listener)
        return () => listeners.delete(listener)
    }
    return {
        get,
        subscribe,
        set: (next: T) => {
            if (Object.is(next, value)) return
            value = next
            for (const listener of [...listeners]) listener()
        },
        use: <P>(read?: (value: T) => P) => useSyncExternalStore(subscribe, () => read ? read(value) : value, () => read ? read(initial) : initial) as T & P
    }
}
