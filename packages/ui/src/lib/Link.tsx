'use client'

import {useCallback, type ComponentProps} from 'react'
import NextLink from 'next/link'
import {useRouter} from 'next/navigation'
import {reach} from '../api/http'
import {store, type Store} from './store'

/**
 * Whether somebody wanted to go to another page while k3nest could not be reached
 */
export const stuck: Store<boolean> = store<boolean>(false)

reach.subscribe(() => {
    if (reach.get().up) stuck.set(false)
})

/**
 * Another page comes from k3nest. Without it the browser would show an error of its own instead, and what is known here
 * would be lost
 */
function canLeave(): boolean {
    const {up} = reach.get()
    if (!up) stuck.set(true)
    return up
}

/**
 * A link inside of the UI. Next.js would fetch the page behind every link in sight, three small files for each: a list of a
 * hundred pods would ask the supervisor three hundred times for the same page, as only the query differs
 */
export function Link(props: ComponentProps<typeof NextLink>) {
    return <NextLink prefetch={false} onNavigate={(event) => canLeave() || event.preventDefault()} {...props}/>
}

/**
 * The same for what is not a link
 */
export function useGo(): (href: string) => void {
    const router = useRouter()
    return useCallback((href: string) => {
        if (canLeave()) router.push(href)
    }, [router])
}
