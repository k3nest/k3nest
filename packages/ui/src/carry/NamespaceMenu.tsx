'use client'

import {Ellipsis, FileDown, Image, Trash2} from 'lucide-react'
import {isKept} from '../change/removal'
import {removing} from '../change/removing'
import {useKindRight} from '../change/rights'
import {useCreations} from '../create/NewWorkload'
import {KINDS} from '../data/kinds'
import {orders, useMay, useReachable} from '../data/store'
import {useWords} from '../i18n'
import {useGo} from '../lib/Link'
import {MenuPush, type Item} from '../parts/Float'
import {IconPush} from '../parts/Push'
import {severalHref} from '../shell/nav'

/**
 * What can be done with the workloads of a namespace beside making a single one: from YAML or a file, and with many of them
 */
export function NamespaceMenu({namespace}: { namespace: string }) {
    const {t} = useWords()
    const go = useGo()
    const off: boolean = !useReachable('cluster')
    const may: boolean = useMay(namespace)(namespace) === true && !!orders().manager
    const removes: boolean = useKindRight(KINDS.namespaces, undefined, 'delete') && !isKept(KINDS.namespaces, namespace)
    const texts: Item[] = useCreations(namespace).filter(({id}: Item) => id === 'yaml' || id === 'import').map((item: Item) => ({...item, off}))
    return (
        <MenuPush label={t.action.more} placement="bottom end" trigger={<IconPush icon={Ellipsis} size={20} label={t.action.more}/>} sections={[...texts.length ? [{items: texts}] : [], {items: [
            ...may ? [{id: 'images', text: t.images.title, note: t.images.about, icon: Image, act: () => go(severalHref('images', namespace))}] : [],
            {id: 'export', text: t.carry.title, note: t.carry.about, icon: FileDown, act: () => go(severalHref('export', namespace))}
        ]}, ...removes ? [{items: [{id: 'remove', text: t.removal.title(t.removal.kinds.Namespace, namespace), icon: Trash2, bad: true, off, act: () => removing.set({all: [{kind: KINDS.namespaces, name: namespace}], onDone: () => go('/cluster/')})}]}] : []]}/>
    )
}
