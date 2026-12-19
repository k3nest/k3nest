'use client'

import {useCallback, useEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {Ellipsis, Inbox} from 'lucide-react'
import type {Reason} from 'shared'
import {DEFAULT_LAYER, type InstanceView, type KubeObject, type NamespaceOverview} from 'shared/health'
import {reasonOf} from '../api/http'
import {pathOfKind, type Kind} from '../data/kinds'
import type {Followed} from '../data/list'
import {orders} from '../data/store'
import {useWords, type Words} from '../i18n'
import {Actions} from '../overview/Actions'
import {EmptyState, Refused} from '../overview/Empty'
import {kindNamed} from '../overview/layering'
import {nameOfLayer} from '../overview/layers'
import {IconPush} from '../parts/Push'
import {instanceHref} from '../shell/nav'
import {DataTable, type Column, type Row} from './DataTable'
import {NoneFits, NotYet} from './KindList'
import type {Narrowed} from './narrowed'
import {useSelecting} from './selecting'
import {Selectors} from './Selectors'
import type {Selecting} from './terms'

const kindOf = ({apiVersion, kind}: InstanceView): string => `${apiVersion}/${kind}`

const keyOf = (one: InstanceView): string => `${kindOf(one)}/${one.name}`

/**
 * Which of them the selectors leave, as the API says. Each kind has a list of its own
 * @returns nothing when there is no selector
 */
function useFitting(namespace: string, instances: readonly InstanceView[]): Narrowed | undefined {
    const {labelSelector, fieldSelector}: Selecting = useSelecting()
    const on: boolean = !!(labelSelector || fieldSelector)
    const kinds: string = on ? [...new Set(instances.map(kindOf))].sort().join(' ') : ''
    const asked: string = JSON.stringify([namespace, kinds, labelSelector, fieldSelector])
    const [found, setFound] = useState<{ asked: string, narrowed: Narrowed }>()
    useEffect(() => {
        if (!on) return
        let over: boolean = false
        const ends: (() => void)[] = []
        const answer = (narrowed: Narrowed): void => {
            if (!over) setFound({asked, narrowed})
        }
        const follow = async (): Promise<void> => {
            const lists: [kind: string, list: Followed][] = []
            for (const kind of kinds.split(' ').filter(Boolean)) {
                const at: number = kind.lastIndexOf('/')
                const where: Kind | undefined = await kindNamed(kind.slice(0, at), kind.slice(at + 1))
                if (over) return
                if (where) lists.push([kind, orders().list({path: pathOfKind(where, namespace), table: true, labelSelector, fieldSelector})])
            }
            const show = (): void => {
                const reason: Reason | undefined = lists.map(([, {state}]) => state.reason).find(Boolean)
                if (lists.every(([, {state}]) => state.items)) answer({fits: new Set(lists.flatMap(([kind, {state}]) => state.items!.map(({metadata}: KubeObject) => `${kind}/${metadata.name}`)))})
                else if (reason) answer({reason})
            }
            for (const [, list] of lists) ends.push(list.subscribe(show), list.hold())
            show()
        }
        follow().catch((error: unknown) => answer({reason: reasonOf(error)}))
        return () => {
            over = true
            for (const end of ends) end()
        }
        // What is asked for says everything
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [asked])
    if (!on) return undefined
    return found?.asked === asked ? found.narrowed : {}
}

/**
 * What runs beside the workloads of Kubernetes: the resources whose operator looks after pods by itself, such as a database of
 * CloudNativePG, and pods made by hand (user's wish, 2026-12-20)
 */
export function Others({overview, tools}: { overview: NamespaceOverview, tools: ReactNode }) {
    const [acting, setActing] = useState<{ workload: InstanceView, at: Element }>()
    const words: Words = useWords()
    const {t, reasons} = words
    const all: InstanceView[] = useMemo(() => overview.instances ?? [], [overview.instances])
    const described: boolean = all.some((one: InstanceView) => one.description)
    const columns: Column[] = useMemo(() => [{name: t.object.kind}, {name: t.lists.columns.Ready}, {name: t.lists.image, code: true}, ...described ? [{name: t.lists.description}] : [], {name: t.lists.layer, wide: true}, {name: t.lists.node, wide: true}], [t, described])
    const narrowed: Narrowed | undefined = useFitting(overview.namespace, all)
    const fits: ReadonlySet<string> | undefined = narrowed?.fits
    const rows: Row[] = useMemo(() => all.filter((one: InstanceView) => !narrowed || fits?.has(keyOf(one))).map((one: InstanceView): Row => ({
        key: keyOf(one), name: one.name, uid: one.uid, labels: one.labels, namespace: one.namespace, href: instanceHref(one), mark: one.mark, ...one.reason && one.mark !== 'ok' ? {why: reasons.text(one.reason, words)} : {}, at: one.changedAt,
        cells: [one.kind, `${one.ready}/${one.wanted}`, one.tag, ...described ? [one.description ?? ''] : [], nameOfLayer(one.layer ?? DEFAULT_LAYER, overview.layout.layers, t), one.nodes.join(', ')]
    })), [all, described, reasons, words, t, overview.layout, !narrowed, fits]) // eslint-disable-line react-hooks/exhaustive-deps
    const known = useRef<InstanceView[]>(all)
    known.current = all
    const acts = useCallback((row: Row): ReactNode => <IconPush icon={Ellipsis} size={16} label={t.action.moreOf(row.name)} onPress={({target}) => {
        const workload: InstanceView | undefined = known.current.find((one: InstanceView) => keyOf(one) === row.key)
        if (workload) setActing({workload, at: target})
    }}/>, [t])
    const none: ReactNode = !narrowed ? <EmptyState icon={Inbox} title={t.lists.noOthers}><p>{t.lists.noOthersText}</p></EmptyState> : narrowed.reason ? <Refused reason={narrowed.reason}/> : fits ? <NoneFits/> : <NotYet state={{}}/>
    return <><Actions target={acting} entries={overview.entries ?? []} onClose={() => setActing(undefined)}/><Selectors example="metadata.name=example"/>
        <DataTable label={t.sub.Other} columns={columns} rows={rows} labelled acts={acts} empty={none} tools={tools}/></>
}
