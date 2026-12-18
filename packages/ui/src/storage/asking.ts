import {useMemo} from 'react'
import type {KubeObject} from 'shared/health'
import {SNAPSHOT_DEFINITION} from '../addons/catalogue'
import {KINDS, pathOfKind} from '../data/kinds'
import type {ListState} from '../data/list'
import {OF_NONE} from '../data/model'
import {useAnswer, useList} from '../data/store'
import type {Grounds} from './snapshots'

const NONE: readonly KubeObject[] = []

const REFUSED: ReadonlySet<string | undefined> = new Set(['K8S_NotFound', 'K8S_Forbidden', 'E_FORBIDDEN'])

/**
 * The items of a list, and none where the cluster has no such kind or this person may not see it. undefined as long as it is not known,
 * also because the cluster did not answer: that says nothing of what there is
 */
const orNone = ({items, reason}: ListState): readonly KubeObject[] | undefined => items ?? (REFUSED.has(reason?.code) ? NONE : undefined)

/**
 * What the cluster has for the claims: its storage classes, and the classes for snapshots where that add-on is there. Nothing while that
 * is not known
 */
export function useGrounds(): Grounds | undefined {
    const storageClasses: readonly KubeObject[] | undefined = orNone(useList({path: pathOfKind(KINDS.storageClasses)}))
    const definitions: readonly KubeObject[] | undefined = orNone(useList({path: pathOfKind(KINDS.definitions), fieldSelector: `metadata.name=${SNAPSHOT_DEFINITION}`}))
    const there: boolean = !!definitions?.length
    const snapshotClasses: readonly KubeObject[] | undefined = orNone(useList(there ? {path: pathOfKind(KINDS.volumeSnapshotClasses)} : undefined))
    const mayMakeClass: boolean | undefined = useAnswer(OF_NONE, `create:${KINDS.volumeSnapshotClasses.group}/${KINDS.volumeSnapshotClasses.resource}`)
    return useMemo(() => storageClasses && definitions && mayMakeClass !== undefined && (!there || snapshotClasses) ? {storageClasses, mayMakeClass, ...there ? {snapshotClasses} : {}} : undefined,
        [storageClasses, definitions, there, snapshotClasses, mayMakeClass])
}

/**
 * The snapshots of a namespace, where there can be any
 */
export const useSnapshots = (namespace: string, grounds: Grounds | undefined): ListState => useList(grounds?.snapshotClasses && namespace ? {path: pathOfKind(KINDS.volumeSnapshots, namespace)} : undefined)
