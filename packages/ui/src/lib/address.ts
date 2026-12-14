import {usePathname, useSearchParams} from 'next/navigation'
import {useEffect} from 'react'

const LAST: string = 'k3nest.namespace'

/**
 * Instead of a namespace in the address of a list: all of them, whatever was looked at before
 */
export const EVERY: string = '*'

/**
 * A part of the address, and how to change it. Filters and what is selected stand in the address, so that a link shows the
 * same; changing them makes no entry in the history
 */
export function setQuery(change: Record<string, string | undefined>): void {
    const query: URLSearchParams = new URLSearchParams(location.search)
    for (const [key, value] of Object.entries(change)) {
        if (value) query.set(key, value)
        else query.delete(key)
    }
    const text: string = query.toString()
    history.replaceState(null, '', `${location.pathname}${text ? `?${text}` : ''}${location.hash}`)
}

export function useQuery(key: string): string | undefined {
    return useSearchParams().get(key) ?? undefined
}

export function lastNamespace(): string | undefined {
    try {
        return localStorage.getItem(LAST) || undefined
    } catch {
        return undefined
    }
}

/**
 * The namespace the pages of the cluster are about. Pages that are not about one keep the last, for the way back.
 * undefined: all of them
 */
export function useNamespaceName(): string | undefined {
    const given: string | undefined = useQuery('ns')
    const path: string = usePathname()
    return path === '/overview/' ? given : given === EVERY ? undefined : given ?? lastNamespace()
}

export function useRemember(namespace: string | undefined): void {
    useEffect(() => {
        try {
            localStorage.setItem(LAST, namespace ?? '')
        } catch {
            //Then the next visit starts with all namespaces
        }
    }, [namespace])
}
