'use client'

import {Ellipsis, FileDown, Image} from 'lucide-react'
import {orders, useMay} from '../data/store'
import {useWords} from '../i18n'
import {useGo} from '../lib/Link'
import {MenuPush} from '../parts/Float'
import {IconPush} from '../parts/Push'
import {severalHref} from '../shell/nav'

/**
 * What can be done with the workloads of a namespace together
 */
export function NamespaceMenu({namespace}: { namespace: string | undefined }) {
    const {t} = useWords()
    const go = useGo()
    const may: boolean = useMay(namespace)(namespace) === true && !!orders().manager
    if (!namespace) return null
    return (
        <MenuPush label={t.action.more} placement="bottom end" trigger={<IconPush icon={Ellipsis} size={20} label={t.action.more}/>} sections={[{items: [
            ...may ? [{id: 'images', text: t.images.title, note: t.images.about, icon: Image, act: () => go(severalHref('images', namespace))}] : [],
            {id: 'export', text: t.carry.title, note: t.carry.about, icon: FileDown, act: () => go(severalHref('export', namespace))}
        ]}]}/>
    )
}
