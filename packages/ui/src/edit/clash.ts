import {useMemo} from 'react'
import type {KubeObject} from 'shared/health'
import {KINDS, pathOfKind} from '../data/kinds'
import type {ListState} from '../data/list'
import {useList} from '../data/store'
import {useWords} from '../i18n'
import {clashesOf, type Clash} from './clashes'

const NONE: readonly KubeObject[] = []

/**
 * What to say of new Ingresses that claim an address another one has already, in any namespace. Kubernetes takes them without a
 * word, and then one of the two gets the requests
 */
export function useClashes(): (objects: readonly KubeObject[]) => string[] {
    const {t} = useWords()
    const all: ListState = useList({path: pathOfKind(KINDS.ingresses)})
    const known: readonly KubeObject[] = all.items ?? NONE
    return useMemo(() => (objects: readonly KubeObject[]) => clashesOf(objects, known).map(({address, by}: Clash) => t.entry.clash(address || t.entry.anyAddress, by)), [known, t])
}
