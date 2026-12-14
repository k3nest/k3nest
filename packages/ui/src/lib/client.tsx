'use client'

import {useSyncExternalStore, type ReactNode} from 'react'

const never = (): (() => void) => () => undefined

/**
 * False while the page is made at build time and while the browser takes it over, true afterwards
 */
export function useMounted(): boolean {
    return useSyncExternalStore(never, () => true, () => false)
}

/**
 * What is inside is drawn by the browser only. The prepared pages are the same for everybody, so they hold shapes and no
 * words: nobody sees a wrong language, and no data is in them
 */
export function Client({children, fallback}: { children: ReactNode, fallback?: ReactNode }): ReactNode {
    return useMounted() ? children : fallback
}
