'use client'

import {useMemo, useState, type ReactNode} from 'react'
import {Inbox} from 'lucide-react'
import {reasonOfWarning, type KubeObject} from 'shared/health'
import {ROUTES} from '../data/kinds'
import type {ListState} from '../data/list'
import {useList} from '../data/store'
import {useWords, type Words} from '../i18n'
import {EmptyState} from '../overview/Empty'
import {Choice} from '../parts/Choice'
import {objectHref, workloadHref} from '../shell/nav'
import {DataTable, type Column, type Row} from './DataTable'
import {NoneFits, NotYet} from './KindList'
import {useSelecting} from './selecting'
import {andField} from './terms'
import {Selectors} from './Selectors'

const seenAt = ({series, lastTimestamp, eventTime, metadata}: KubeObject): string | undefined => series?.lastObservedTime ?? lastTimestamp ?? eventTime ?? metadata.creationTimestamp

const PAGES: ReadonlySet<string> = new Set(['Deployment', 'StatefulSet', 'DaemonSet', 'CronJob', 'Job'])

/**
 * Where the object of an event has its page: its kind says the name in the path only for the common ones
 */
export function hrefOfObject({kind, namespace, name, apiVersion}: { kind?: string, namespace?: string, name?: string, apiVersion?: string }): string | undefined {
    if (!kind || !name) return undefined
    if (PAGES.has(kind)) return workloadHref({namespace: namespace ?? '', kind: kind as 'Deployment', name})
    const plain: string | undefined = {Pod: 'pods', Service: 'services', PersistentVolumeClaim: 'persistentvolumeclaims', ReplicaSet: 'replicasets', Ingress: 'ingresses', ...Object.fromEntries(Object.values(ROUTES).map(({kind: route, resource}) => [route, resource])), Node: 'nodes'}[kind]
    if (kind === 'Node') return `/node/?name=${encodeURIComponent(name)}`
    return plain && objectHref(`${apiVersion || 'v1'}/${plain}`, namespace, name)
}

type Which = 'all' | 'warnings'

/**
 * What Kubernetes noted down in the last hour, the latest first: of a namespace, of all, or about some objects
 */
export function Events({namespace, about, first = 'all'}: { namespace: string | undefined, about?: (kind: string, name: string) => boolean, first?: Which }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const [which, setWhich] = useState<Which>(first)
    //On the page of an object the address belongs to that page
    const asked: string | undefined = useSelecting().fieldSelector
    const fieldSelector: string | undefined = about ? undefined : asked
    const state: ListState = useList({path: namespace ? `/api/v1/namespaces/${encodeURIComponent(namespace)}/events` : '/api/v1/events', ...andField(which === 'warnings' ? 'type=Warning' : undefined, fieldSelector)})
    const columns: Column[] = useMemo(() => [{name: t.lists.events.what}, {name: t.lists.events.count}], [t])
    const rows: Row[] = useMemo(() => (state.items ?? []).filter(({involvedObject}: KubeObject) => !about || about(involvedObject?.kind ?? '', involvedObject?.name ?? '')).map((event: KubeObject): Row => {
        const {kind, name, namespace: place} = event.involvedObject ?? {}
        const warning: boolean = event.type === 'Warning'
        return {
            key: `${event.metadata.namespace}/${event.metadata.name}`, name: `${kind ?? ''} ${name ?? ''}`.trim(), namespace: place ?? event.metadata.namespace, href: hrefOfObject(event.involvedObject ?? {}), mark: warning ? 'warning' : 'ok',
            why: warning ? reasons.text(reasonOfWarning(event), words) : event.reason, at: seenAt(event), cells: [event.message ?? '', String(event.series?.count ?? event.count ?? 1)]
        }
    }), [state.items, about, reasons, words])
    const tools: ReactNode = <Choice<Which> label={t.place.events} value={which} onChange={setWhich} options={[{id: 'all', text: t.lists.events.all}, {id: 'warnings', text: t.lists.events.warnings}]}/>
    const selectors: ReactNode = about ? null : <Selectors labels={false} example="involvedObject.kind=Pod,reason=BackOff"/>
    if (!state.items) return <>{selectors}{tools}<NotYet state={state}/></>
    return <>{selectors}<DataTable label={t.place.events} columns={columns} rows={rows} latest title={t.lists.events.object} tools={tools} empty={fieldSelector ? <NoneFits/> : <EmptyState icon={Inbox} title={t.lists.events.none}><p>{t.lists.events.noneText}</p></EmptyState>}/></>
}
