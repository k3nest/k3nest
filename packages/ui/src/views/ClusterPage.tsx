'use client'

import {FolderPlus} from 'lucide-react'
import {creating} from '../create/creating'
import {isAdministrator} from '../create/where'
import {orders, useReachable, useSnapshot} from '../data/store'
import {useWords} from '../i18n'
import {ClusterView} from '../overview/ClusterView'
import {Push} from '../parts/Push'
import {Page} from '../shell/Page'

/**
 * The cluster, above all namespaces
 */
export function ClusterPage() {
    const {t} = useWords()
    const may: boolean = useSnapshot(isAdministrator) && !!orders().creator
    const reachable: boolean = useReachable('cluster')
    return <Page name={t.place.cluster}><ClusterView newNamespace={may ? <Push small look="quiet" icon={FolderPlus} isDisabled={!reachable} onPress={() => creating.set({what: 'namespace'})}>{t.create.title.namespace}</Push> : undefined}/></Page>
}
