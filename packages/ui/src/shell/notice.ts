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
