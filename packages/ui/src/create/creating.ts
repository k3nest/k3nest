import {store, type Store} from '../lib/store'
import type {AppDraft} from './app'

/**
 * What somebody wants to make
 */
export interface Creating {
    what: 'app' | 'yaml' | 'namespace'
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
 * What was typed and not made yet, for a window that was closed too early. In memory only: there may be passwords in it
 */
export const drafts: { app?: AppDraft, yaml?: string } = {}
