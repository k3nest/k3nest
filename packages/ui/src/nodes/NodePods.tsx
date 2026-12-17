'use client'

import {useMemo} from 'react'
import {Inbox} from 'lucide-react'
import {podView, surroundings, type KubeObject, type PodView} from 'shared/health'
import {KINDS, pathOfKind} from '../data/kinds'
import type {ListState} from '../data/list'
import {useList} from '../data/store'
import {now} from '../lib/clock'
import {useWords, type Words} from '../i18n'
import {DataTable, type Column, type Row} from '../lists/DataTable'
import {NotYet} from '../lists/KindList'
import {EmptyState} from '../overview/Empty'
import {podHref} from '../shell/nav'

/**
 * The pods on a node, of all namespaces. Those that have ended take nothing from it any more, and are left out
 */
export function NodePods({node}: { node: string }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const state: ListState = useList({path: pathOfKind(KINDS.pods, undefined), fieldSelector: `spec.nodeName=${node},status.phase!=Succeeded,status.phase!=Failed`})
    const columns: Column[] = useMemo(() => [{name: t.lists.readyContainers}, {name: t.lists.restarts}, {name: t.lists.address, code: true}], [t])
    const rows: Row[] = useMemo(() => {
        const around = surroundings({}, new Date(now()))
        return (state.items ?? []).map((object: KubeObject): Row => {
            const pod: PodView = podView(object, around)
            const {name, namespace = '', creationTimestamp} = object.metadata
            return {key: `${namespace}/${name}`, name, namespace, href: podHref(namespace, name), mark: pod.mark, ...pod.reason && pod.mark !== 'ok' ? {why: reasons.text(pod.reason, words)} : {}, at: creationTimestamp, cells: [`${pod.containers.ready}/${pod.containers.total}`, String(pod.restarts), pod.address ?? '']}
        })
    }, [state.items, reasons, words])
    if (!state.items) return <NotYet state={state}/>
    return <DataTable label={t.nodes.podsHere} columns={columns} rows={rows} bare spaced aged empty={<EmptyState icon={Inbox} title={t.nodes.noPods}><p/></EmptyState>}/>
}
