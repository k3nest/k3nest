import {store, type Store} from '../lib/store'
import type {Removal} from './removal'

/**
 * What somebody wants to delete. The question stands apart from the list it was asked in: the lines go away one by one, and what
 * became of the others still has to be said
 */
export interface Removing {
    all: readonly Removal[]
    onDone?: () => void
}

export const removing: Store<Removing | undefined> = store<Removing | undefined>(undefined)
