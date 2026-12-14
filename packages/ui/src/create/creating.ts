import type {Beginning} from '../edit/CreatePage'
import {store, type Store} from '../lib/store'

/**
 * What somebody wants to make in a window. A workload is made on a page
 */
export interface Creating {
    what: 'yaml' | 'namespace'
    /**
     * Where the person is
     */
    namespace?: string
}

/**
 * What the window is open for
 */
export const creating: Store<Creating | undefined> = store<Creating | undefined>(undefined)

/**
 * What was typed and not made yet, for a window or a page that was left too early. In memory only: there may be passwords in it
 */
export const drafts: { workload?: Beginning, yaml?: string } = {}
