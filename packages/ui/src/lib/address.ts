import {useSearchParams} from 'next/navigation'
import {useEffect} from 'react'
import type {ClusterOverview, NamespaceSummary} from 'shared/health'
import type {Snapshot} from '../data/model'
import {useSnapshot} from '../data/store'
import {usualOf} from './usual'

const LAST: string = 'k3nest.namespace'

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

const namesOf = (snapshot: Snapshot): ClusterOverview['namespaces'] | undefined => snapshot.cluster?.namespaces

/**
 * The namespace one is in: the one in the address, otherwise the one of the last time, as long as it is there. Every page about
 * the things of a namespace is about one. undefined: it is not known yet which ones there are
 */
export function useNamespaceName(): string | undefined {
    const given: string | undefined = useQuery('ns')
    const all: NamespaceSummary[] | undefined = useSnapshot(namesOf)
    //An address from before may ask for all of them, which no page is about any more
    if (given && given !== '*') return given
    const last: string | undefined = lastNamespace()
    if (!all) return last
    return all.some(({name}: NamespaceSummary) => name === last) ? last : usualOf(all)
}

/**
 * For the pages of a namespace: it is there again the next time, and stands in the address, so that a link shows the same
 */
export function useRemember(namespace: string | undefined): void {
    const given: string | undefined = useQuery('ns')
    //Before that the one of the last time is only a guess: it may be gone
    const known: boolean = useSnapshot(namesOf) !== undefined
    useEffect(() => {
        if (!namespace || !known) return
        if (given !== namespace) setQuery({ns: namespace})
        try {
            localStorage.setItem(LAST, namespace)
        } catch {
            //Then the next visit begins where something runs
        }
    }, [namespace, given, known])
}
