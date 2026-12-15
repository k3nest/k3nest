'use client'

import {Box, FileCode, FileSliders, FileUp, FolderPlus, KeyRound, Plus} from 'lucide-react'
import {orders, useMay, useReachable, useSnapshot} from '../data/store'
import {useWords} from '../i18n'
import {useGo} from '../lib/Link'
import {MenuPush, type Item} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {useKeepRight} from '../keep/KeepActions'
import {keeping} from '../keep/keeping'
import {createHref} from '../shell/nav'
import {creating} from './creating'
import {isAdministrator} from './where'

/**
 * What this person can make from here. Nothing where nothing can be made: then there is no button either
 * @param namespace where the person is; undefined: in all of them
 */
export function useCreations(namespace: string | undefined): Item[] {
    const {t} = useWords()
    const go = useGo()
    const administrator: boolean = useSnapshot(isAdministrator)
    const may: boolean | undefined = useMay(namespace)(namespace)
    const maps: boolean = useKeepRight('ConfigMap', namespace, 'create')
    const secrets: boolean = useKeepRight('Secret', namespace, 'create')
    if (!orders().creator || !(namespace ? may : administrator)) return []
    return [
        ...orders().manager ? [{id: 'workload', text: t.creation.title, note: t.creation.about, icon: Box, act: () => go(createHref(namespace))}] : [],
        ...maps ? [{id: 'configMap', text: t.keep.title.ConfigMap, note: t.keep.about.ConfigMap, icon: FileSliders, act: () => keeping.set({kind: 'ConfigMap', namespace})}] : [],
        ...secrets ? [{id: 'secret', text: t.keep.title.Secret, note: t.keep.about.Secret, icon: KeyRound, act: () => keeping.set({kind: 'Secret', namespace})}] : [],
        {id: 'yaml', text: t.create.title.yaml, note: t.create.about.yaml, icon: FileCode, act: () => creating.set({what: 'yaml', namespace})},
        {id: 'import', text: t.create.title.import, note: t.create.about.import, icon: FileUp, act: () => creating.set({what: 'import', namespace})},
        ...administrator ? [{id: 'namespace', text: t.create.title.namespace, note: t.create.about.namespace, icon: FolderPlus, act: () => creating.set({what: 'namespace'})}] : []
    ]
}

export function CreateMenu({namespace, small}: { namespace: string | undefined, small: boolean }) {
    const {t} = useWords()
    const reachable: boolean = useReachable('cluster')
    const items: Item[] = useCreations(namespace)
    if (!items.length) return null
    return <MenuPush label={t.create.menu} placement="bottom end" sections={[{items}]} trigger={small ? <IconPush icon={Plus} size={20} label={t.create.menu} isDisabled={!reachable}/> : <Push look="main" icon={Plus} isDisabled={!reachable}>{t.create.menu}</Push>}/>
}
