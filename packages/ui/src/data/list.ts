import type {Reason} from 'shared'
import type {KubeObject} from 'shared/health'
import type {TableColumn} from './kinds'

/**
 * A list of Kubernetes, and what is kept of its objects
 */
export interface ListSpec {
    /**
     * Without a query
     */
    path: string
    labelSelector?: string
    fieldSelector?: string
    /**
     * Only for lists whose objects are all kept in the same way: the first one who asks says how
     */
    project?: (object: KubeObject) => KubeObject
    /**
     * The columns the API has for a kind, beside the metadata, instead of whole objects
     */
    table?: true
    /**
     * How urgent it is; a smaller one goes first
     */
    rank?: number
    /**
     * It cannot be followed, as the metrics: it is read again after so many milliseconds
     */
    every?: number
}

export interface ListState {
    /**
     * undefined: not loaded, or not for this person. Half a list is never shown
     */
    items?: KubeObject[]
    /**
     * Why there are no items, or why they are not those of now
     */
    reason?: Reason
    /**
     * How many have been read so far
     */
    reading?: number
    /**
     * The columns, when it is a table: the cells are in the items
     */
    columns?: TableColumn[]
}

/**
 * A list that is followed while somebody holds it
 */
export interface Followed {
    readonly state: ListState
    subscribe(listener: () => void): () => void
    hold(): () => void
}
