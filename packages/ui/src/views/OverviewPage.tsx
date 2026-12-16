'use client'

import {useEffect} from 'react'
import {ListFilter} from 'lucide-react'
import {useRouter} from 'next/navigation'
import {NamespaceMenu} from '../carry/NamespaceMenu'
import {NewWorkload} from '../create/NewWorkload'
import {lastNamespace} from '../lib/address'
import {roomy, useScreen} from '../lib/size'
import {filters} from '../overview/FilterSheet'
import {Overview} from '../overview/Overview'
import {useWords} from '../i18n'
import {IconPush} from '../parts/Push'
import {overviewHref} from '../shell/nav'
import {useNoCluster, useNodesKnown} from '../data/store'
import {SpacePage} from '../shell/SpacePage'

/**
 * Where one comes in: the namespace of the last time, at the first time the cluster with all there are
 */
export function Landing() {
    const router = useRouter()
    const known: boolean = useNodesKnown()
    const none: boolean = useNoCluster()
    useEffect(() => {
        const last: string | undefined = lastNamespace()
        //Where nobody says which nodes there are, it goes on all the same
        const timer = setTimeout(() => router.replace(none ? '/nodes/' : last ? overviewHref(last) : '/cluster/'), known ? 0 : 1500)
        return () => clearTimeout(timer)
    }, [router, known, none])
    return null
}

/**
 * The overview of a namespace
 */
export function OverviewPage() {
    const {t} = useWords()
    const screen = useScreen()
    const narrow: boolean = screen.size === 'compact' || screen.short
    return (
        <SpacePage name={t.place.overview} actions={(namespace: string) => <><NamespaceMenu namespace={namespace}/><NewWorkload namespace={namespace} small={!roomy(screen)}/>{narrow ? <IconPush icon={ListFilter} label={t.overview.view} size={20} onPress={() => filters.set(true)}/> : null}</>}>
            {(namespace: string) => <Overview key={namespace} namespace={namespace}/>}
        </SpacePage>
    )
}
