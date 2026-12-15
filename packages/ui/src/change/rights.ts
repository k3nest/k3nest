import {isAdministrator} from '../create/where'
import type {Kind} from '../data/kinds'
import type {Doing, Snapshot} from '../data/model'
import {orders, useRight, useSnapshot} from '../data/store'

type What = 'create' | 'update' | 'delete'

/**
 * Whether this person may do something with the objects of a kind in a namespace; in all of them, an administrator may
 */
export function useKindRight({group, resource}: Pick<Kind, 'group' | 'resource'>, namespace: string | undefined, what: What): boolean {
    const doing: Doing = `${what}:${group}/${resource}`
    const right: boolean = useRight(namespace ?? '', doing)
    const administrator: boolean = useSnapshot(isAdministrator)
    return !!orders().manager && (namespace ? right : administrator)
}

const onlyLooks = (snapshot: Snapshot): boolean => snapshot.person?.role === 'viewer'

/**
 * Whether anything can be done with those of a list. Of all namespaces each line knows it for itself
 */
export function useKindActs(kind: Pick<Kind, 'group' | 'resource'>, namespace: string | undefined): boolean {
    const changes: boolean = useKindRight(kind, namespace, 'update')
    const removes: boolean = useKindRight(kind, namespace, 'delete')
    const looks: boolean = useSnapshot(onlyLooks)
    return namespace ? changes || removes : !!orders().manager && !looks
}
