'use client'

import {useEffect} from 'react'
import {ListFilter} from 'lucide-react'
import {usePathname, useRouter} from 'next/navigation'
import {NamespaceMenu} from '../carry/NamespaceMenu'
import {CreateMenu} from '../create/CreateMenu'
import {lastNamespace, useQuery, useRemember} from '../lib/address'
import {roomy, useScreen} from '../lib/size'
import {AllNamespaces} from '../overview/AllNamespaces'
import {filters} from '../overview/FilterSheet'
import {Overview} from '../overview/Overview'
import {useWords} from '../i18n'
import {IconPush} from '../parts/Push'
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
 * The overview: of the namespace in the address, or of all
 */
export function OverviewPage() {
    const namespace: string | undefined = useQuery('ns')
    useRemember(namespace)
    const {t} = useWords()
    const screen = useScreen()
    const narrow: boolean = screen.size === 'compact' || screen.short
    return <Page name={namespace ?? t.namespaces.all} title={<><NamespacePicker form="title"/><ReadOnly namespace={namespace}/></>} actions={<><NamespaceMenu namespace={namespace}/><CreateMenu namespace={namespace} small={!roomy(screen)}/>{narrow && namespace ? <IconPush icon={ListFilter} label={t.overview.view} size={20} onPress={() => filters.set(true)}/> : null}</>}>{namespace ? <Overview key={namespace} namespace={namespace}/> : <AllNamespaces/>}</Page>
}
