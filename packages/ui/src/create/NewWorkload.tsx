'use client'

import {Box, FileCode, FileSliders, FileUp, KeyRound, Plus} from 'lucide-react'
import type {WorkloadKind} from 'shared/health'
import {orders, useMay, useReachable} from '../data/store'
import {useWords} from '../i18n'
import {useGo} from '../lib/Link'
import type {Item} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {useKeepRight} from '../keep/KeepActions'
import {keeping} from '../keep/keeping'
import {createHref} from '../shell/nav'
import {creating} from './creating'

/**
 * Everything this person can make in a namespace, for the search. Nothing where nothing can be made
 * @param namespace where the person is; undefined: it is not known yet
 */
export function useCreations(namespace: string | undefined): Item[] {
    const {t} = useWords()
    const go = useGo()
    const may: boolean | undefined = useMay(namespace)(namespace)
    const maps: boolean = useKeepRight('ConfigMap', namespace, 'create')
    const secrets: boolean = useKeepRight('Secret', namespace, 'create')
    if (!orders().creator || !namespace || !may) return []
    return [
        ...orders().manager ? [{id: 'workload', text: t.creation.title, icon: Box, act: () => go(createHref(namespace))}] : [],
        ...maps ? [{id: 'configMap', text: t.keep.title.ConfigMap, icon: FileSliders, act: () => keeping.set({kind: 'ConfigMap', namespace})}] : [],
        ...secrets ? [{id: 'secret', text: t.keep.title.Secret, icon: KeyRound, act: () => keeping.set({kind: 'Secret', namespace})}] : [],
        {id: 'yaml', text: t.create.title.yaml, note: t.create.about.yaml, icon: FileCode, act: () => creating.set({what: 'yaml', namespace})},
        {id: 'import', text: t.create.title.import, note: t.create.about.import, icon: FileUp, act: () => creating.set({what: 'import', namespace})}
    ]
}

/**
 * Make a workload. What else there is to make has its button on the page where it is listed
 * @param kind the only one the list shows
 */
export function NewWorkload({namespace, kind, small}: { namespace: string, kind?: WorkloadKind, small: boolean }) {
    const {t} = useWords()
    const go = useGo()
    const reachable: boolean = useReachable('cluster')
    const may: boolean = useMay(namespace)(namespace) === true && !!orders().manager
    const title: string = kind ? t.creation.titleOf(t.kind[kind]) : t.creation.title
    const open = (): void => go(createHref(namespace, kind))
    if (!may) return null
    return small ? <IconPush icon={Plus} size={20} label={title} isDisabled={!reachable} onPress={open}/> : <Push look="main" icon={Plus} isDisabled={!reachable} onPress={open}>{title}</Push>
}
