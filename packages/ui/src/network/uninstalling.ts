import type {HelmTarget} from '../helm/model'
import {store, type Store} from '../lib/store'

/**
 * The controller that is being uninstalled. This stands apart from the page of its class: that goes away while it is still being done
 */
export const uninstalling: Store<HelmTarget | undefined> = store<HelmTarget | undefined>(undefined)
