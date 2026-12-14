'use client'

import {Box, FileCode, FolderPlus, Plus} from 'lucide-react'
import type {Snapshot} from '../data/model'
import {orders, useMay, useReachable, useSnapshot} from '../data/store'
import {useWords} from '../i18n'
import {MenuPush, type Item} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {creating} from './creating'

const isAdministrator = (snapshot: Snapshot): boolean => snapshot.person?.role === 'administrator'

/**
 * What this person can make from here. Nothing where nothing can be made: then there is no button either
 * @param namespace where the person is; undefined: in all of them
 */
export function useCreations(namespace: string | undefined): Item[] {
    const {t} = useWords()
    const administrator: boolean = useSnapshot(isAdministrator)
    const may: boolean | undefined = useMay(namespace)(namespace)
    if (!orders().creator || !(namespace ? may : administrator)) return []
    return [
        {id: 'app', text: t.create.title.app, note: t.create.about.app, icon: Box, act: () => creating.set({what: 'app', namespace})},
        {id: 'yaml', text: t.create.title.yaml, note: t.create.about.yaml, icon: FileCode, act: () => creating.set({what: 'yaml', namespace})},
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
