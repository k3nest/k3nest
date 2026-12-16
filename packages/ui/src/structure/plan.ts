import {session} from '../api/session'
import {store, type Store} from '../lib/store'
import type {Draft} from './draft'

/**
 * What a person has planned for the structure of the cluster and not applied yet. It outlives the page, as one looks something up
 * elsewhere meanwhile, but not the tab: what enters a machine is in it
 */
export const plan: Store<readonly Draft[]> = store<readonly Draft[]>([])

let next: number = 1

/**
 * A name for a node that is not there yet
 */
export const newId = (): string => `new-${next++}`

const ask = (event: BeforeUnloadEvent): void => event.preventDefault()

plan.subscribe(() => plan.get().length ? addEventListener('beforeunload', ask) : removeEventListener('beforeunload', ask))

//The next person at this browser gets nothing of it
session.subscribe(() => session.get().state === 'out' && plan.set([]))
