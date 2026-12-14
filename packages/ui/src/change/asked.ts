import {store, type Store} from '../lib/store'
import type {Target} from './orders'

/**
 * A change that somebody wants to make, before it is decided
 */
export interface Asked {
    target: Target
    what: 'restart' | 'scale' | 'start' | 'image' | 'rollBack' | 'layer' | 'pause' | 'resume' | 'autoscale' | 'remove'
    /**
     * The version to go back to, when it was chosen already
     */
    version?: number
}

/**
 * What the window of changes is open for
 */
export const asked: Store<Asked | undefined> = store<Asked | undefined>(undefined)

/**
 * Open the window, which says what will happen before anything does
 */
export function askFor(what: Asked['what'], {namespace, kind, name}: Target, version?: number): void {
    asked.set({what, target: {namespace, kind, name}, ...version === undefined ? {} : {version}})
}
