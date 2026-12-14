'use client'

import {useEffect} from 'react'
import {Box, FileCode, ListFilter, Plus, Ship} from 'lucide-react'
import {usePathname, useRouter} from 'next/navigation'
import {lastNamespace, useQuery, useRemember} from '../lib/address'
import {roomy, useScreen} from '../lib/size'
import {useMay, usePermission, useReachable} from '../data/store'
import {AllNamespaces} from '../overview/AllNamespaces'
import {filters} from '../overview/FilterSheet'
import {Overview} from '../overview/Overview'
import {useWords} from '../i18n'
import {MenuPush} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {NamespacePicker} from '../shell/NamespacePicker'
import {overviewHref} from '../shell/nav'
import {Page} from '../shell/Page'
import {ReadOnly} from './ReadOnly'

/**
 * Where one comes in: the namespace of the last time, at the first time all of them
 */
export function Landing() {
    const router = useRouter()
    useEffect(() => router.replace(overviewHref(lastNamespace())), [router])
    return null
}

/**
 * The ways to make something new. None of them is built yet, and each says so. Not drawn for who may not change anything here
 */
function Create({namespace, small}: { namespace: string | undefined, small: boolean }) {
    const {t} = useWords()
    const reachable: boolean = useReachable('cluster')
    const operates: boolean = usePermission('operations.decide')
    const may: boolean | undefined = useMay(namespace)(namespace)
    if (!operates || may === false) return null
    return <MenuPush label={t.action.create} placement="bottom end" trigger={small ? <IconPush icon={Plus} label={t.action.create} isDisabled={!reachable}/> : <Push look="main" icon={Plus} isDisabled={!reachable}>{t.action.create}</Push>} sections={[{title: t.later.actions, items: [
        {id: 'image', text: t.empty.image, note: t.empty.imageNote, icon: Box, off: true},
        {id: 'yaml', text: t.empty.yaml, note: t.empty.yamlNote, icon: FileCode, off: true},
        {id: 'chart', text: t.empty.chart, note: t.empty.chartNote, icon: Ship, off: true}
    ]}]}/>
}

/**
 * The overview: of the namespace in the address, or of all
 */
export function OverviewPage() {
    const namespace: string | undefined = useQuery('ns')
    useRemember(namespace)
    const {t} = useWords()
    const screen = useScreen()
    const narrow: boolean = screen.size === 'compact' || screen.short
    return <Page name={namespace ?? t.namespaces.all} title={<><NamespacePicker form="title"/><ReadOnly namespace={namespace}/></>} actions={narrow ? namespace ? <IconPush icon={ListFilter} label={t.overview.view} size={20} onPress={() => filters.set(true)}/> : null : <Create namespace={namespace} small={!roomy(screen)}/>}>{namespace ? <Overview key={namespace} namespace={namespace}/> : <AllNamespaces/>}</Page>
}
