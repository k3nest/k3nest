import type {Reason} from 'shared'
import {reasonOf} from '../api/http'
import {store, type Store} from '../lib/store'

/**
 * Why something that was asked for in a menu did not happen: it has no window of its own to say it in
 */
export const notice: Store<Reason | undefined> = store<Reason | undefined>(undefined)

export function saying(order: Promise<unknown>): void {
    notice.set(undefined)
    order.catch((error: unknown) => notice.set(reasonOf(error)))
}

/**
 * What has just been done where nothing on the page shows it, such as a copied name. It goes away by itself
 */
export const told: Store<string | undefined> = store<string | undefined>(undefined)

let timer: ReturnType<typeof setTimeout> | undefined

export function tell(text: string): void {
    told.set(text)
    clearTimeout(timer)
    //Long enough to be read after a wait
    timer = setTimeout(() => told.set(undefined), 5000)
}
