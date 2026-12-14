import {useSyncExternalStore} from 'react'

/**
 * compact: a phone upright. medium: a tablet upright, a phone sideways. regular: a tablet sideways, a laptop
 */
export type Size = 'compact' | 'medium' | 'regular' | 'wide' | 'ultra'

export interface Screen {
    size: Size
    /**
     * Lower than 500 px, a phone sideways: the bars at the top and the bottom have no room
     */
    short: boolean
    /**
     * The main pointer is a finger
     */
    touch: boolean
}

const QUERIES: readonly [Size, string][] = [
    ['ultra', '(min-width: 1920px)'],
    ['wide', '(min-width: 1440px)'],
    ['regular', '(min-width: 1024px)'],
    ['medium', '(min-width: 640px)']
]
const SHORT: string = '(max-height: 499.98px)'
const TOUCH: string = '(pointer: coarse)'
const SERVER: Screen = {size: 'wide', short: false, touch: false}

let current: Screen | undefined

function read(): Screen {
    const size: Size = QUERIES.find(([, query]: [Size, string]) => matchMedia(query).matches)?.[0] ?? 'compact'
    const short: boolean = matchMedia(SHORT).matches
    const touch: boolean = matchMedia(TOUCH).matches
    if (current?.size === size && current.short === short && current.touch === touch) return current
    return current = {size, short, touch}
}

function subscribe(listener: () => void): () => void {
    const lists: MediaQueryList[] = [...QUERIES.map(([, query]: [Size, string]) => query), SHORT, TOUCH].map((query: string) => matchMedia(query))
    for (const list of lists) list.addEventListener('change', listener)
    return () => {
        for (const list of lists) list.removeEventListener('change', listener)
    }
}

/**
 * The size class of the window. What is inside the page goes by the width it is given instead, with container queries
 */
export function useScreen(): Screen {
    return useSyncExternalStore(subscribe, read, () => SERVER)
}

/**
 * Whether there is room for the inspector: below, a workload opens on a page of its own
 */
export function roomy(screen: Screen): boolean {
    return !screen.short && (screen.size === 'regular' || screen.size === 'wide' || screen.size === 'ultra')
}
