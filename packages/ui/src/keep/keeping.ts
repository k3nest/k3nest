import {KINDS, type Kind} from '../data/kinds'
import {store, type Store} from '../lib/store'
import type {Form, Keeping} from './model'

/**
 * A ConfigMap or a Secret that somebody wants to make or to change
 */
export interface Keep {
    kind: Keeping
    /**
     * Where it is. Without one it is chosen in the window
     */
    namespace?: string
    /**
     * The one that is changed. Without a name a new one is made
     */
    name?: string
    /**
     * When only one form is of use: credentials for a registry beside an image
     */
    form?: Form
    /**
     * What goes on with a new one, such as choosing it where it was needed
     */
    onMade?: (name: string) => void
}

/**
 * What the window is open for
 */
export const keeping: Store<Keep | undefined> = store<Keep | undefined>(undefined)

export const KEPT: Record<Keeping, Kind> = {ConfigMap: KINDS.configMaps, Secret: KINDS.secrets}
