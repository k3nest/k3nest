import type {KubeObject} from 'shared/health'
import {KINDS, pathOfKind} from '../data/kinds'
import type {ListState} from '../data/list'
import {useList} from '../data/store'

/**
 * The classes of ingress controllers there are. undefined as long as it is not known
 */
export function useIngressClasses(): readonly KubeObject[] | undefined {
    const classes: ListState = useList({path: pathOfKind(KINDS.ingressClasses)})
    return classes.items
}
