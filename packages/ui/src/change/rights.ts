import type {Kind} from '../data/kinds'
import {OF_NONE, type Doing} from '../data/model'
import {orders, useRight} from '../data/store'

type What = 'create' | 'update' | 'delete'

/**
 * Whether this person may do something with the objects of a kind in a namespace, or with those that belong to none. Nothing, until
 * it is known which namespace it is
 */
export function useKindRight({group, resource, namespaced}: Pick<Kind, 'group' | 'resource' | 'namespaced'>, namespace: string | undefined, what: What): boolean {
    const doing: Doing = `${what}:${group}/${resource}`
    const right: boolean = useRight(namespaced ? namespace ?? '' : OF_NONE, doing)
    return !!orders().manager && right
}

/**
 * Whether anything can be done with those of a list
 */
export function useKindActs(kind: Pick<Kind, 'group' | 'resource' | 'namespaced'>, namespace: string | undefined): boolean {
    const changes: boolean = useKindRight(kind, namespace, 'update')
    const removes: boolean = useKindRight(kind, namespace, 'delete')
    return changes || removes
}
