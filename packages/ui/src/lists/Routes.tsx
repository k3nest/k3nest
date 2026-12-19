'use client'

import {useMemo, type ReactNode} from 'react'
import {Inbox} from 'lucide-react'
import {gatewayView, redirectsFor, ROUTE_KINDS, takesSecurely, type KubeObject, type ListenerView, type RouteKind} from 'shared/health'
import {useKindActs, useKindRight} from '../change/rights'
import {keyOfKind, KINDS, pathOfKind, ROUTES} from '../data/kinds'
import type {ListState} from '../data/list'
import {useList} from '../data/store'
import {useWords} from '../i18n'
import {redirectsTo} from '../edit/routes'
import {isOfTraefik, useDoors, useGatewayClasses, useGateways} from '../network/asking'
import {EmptyState} from '../overview/Empty'
import {objectHref} from '../shell/nav'
import {DataTable, type Column, type Row} from './DataTable'
import {judgedKey, NoneFits, NotYet, type Judged} from './KindList'
import {EntryActs} from './ObjectActs'
import {RemoveChosen} from './RemoveChosen'
import {Selectors} from './Selectors'
import {useSelecting} from './selecting'
import s from './Lists.module.css'

interface Parent {
    kind?: string
    name: string
    namespace?: string
    sectionName?: string
    port?: number
}

const isMissing = ({items, reason}: ListState): boolean => !items && reason?.code === 'K8S_NotFound'

const kindOfRow = ({key}: Row): RouteKind => key.split('/')[0] as RouteKind

/**
 * The routes of the Gateway API, of every kind in one list. Each kind is a list of its own in the API, so the selectors go to all five
 */
export function Routes({namespace, judged, tools}: { namespace: string, judged: Partial<Record<string, Judged>>, tools: ReactNode }) {
    const {t} = useWords()
    const selecting = useSelecting()
    //Always the same five, in the same order
    const lists: ListState[] = ROUTE_KINDS.map((kind: RouteKind) => useList({path: pathOfKind(ROUTES[kind], namespace), ...selecting})) // eslint-disable-line react-hooks/rules-of-hooks
    const gateways: readonly KubeObject[] | undefined = useGateways()
    const classes: readonly KubeObject[] | undefined = useGatewayClasses()
    const doors = {TCPRoute: useDoors('TCP'), UDPRoute: useDoors('UDP')}
    const acts: boolean = useKindActs(KINDS.routes, namespace)
    const removes: boolean = useKindRight(KINDS.routes, namespace, 'delete')
    const columns: Column[] = useMemo(() => [{name: t.object.kind}, {name: t.route.hostOrPort, code: true}, {name: 'HTTPS'}, {name: t.route.gateway}, {name: t.service.backends, code: true}], [t])
    const rows: Row[] = useMemo(() => ROUTE_KINDS.flatMap((kind: RouteKind, i: number) => {
        const all: KubeObject[] = lists[i].items ?? []
        //One that sends another one on to HTTPS is said with that one
        const sent: ReadonlySet<string> = new Set(all.map(redirectsFor).filter((name): name is string => !!name && all.some(({metadata}: KubeObject) => metadata.name === name)))
        return all.filter((one: KubeObject) => !sent.has(redirectsFor(one) ?? '')).map(({metadata, spec}: KubeObject): Row => {
        const said = judged[kind]?.get(judgedKey(metadata.namespace, metadata.name))
        const parents: Parent[] = ((spec?.parentRefs ?? []) as Parent[]).filter((one: Parent) => (one.kind ?? 'Gateway') === 'Gateway')
        const portsOf = (protocol: 'TCPRoute' | 'UDPRoute'): string[] => parents.map(({name, namespace: of = metadata.namespace, sectionName = ''}: Parent) => {
            const gateway: KubeObject | undefined = gateways?.find((one: KubeObject) => one.metadata.name === name && one.metadata.namespace === of)
            const port: number | undefined = gateway && gatewayView(gateway).listeners.find((one: ListenerView) => one.name === sectionName)?.port
            return port === undefined ? sectionName : String((isOfTraefik(gateway!, classes) ? doors[protocol].find(({inner}) => inner === port)?.outer : undefined) ?? port)
        }).filter(Boolean)
        const hosts: string[] = kind === 'TCPRoute' || kind === 'UDPRoute' ? portsOf(kind) : spec?.hostnames?.length ? spec.hostnames : [t.network.anyHost]
        const backends: string[] = ((spec?.rules ?? []) as { backendRefs?: { name: string, port?: number }[] }[]).flatMap(({backendRefs = []}) => backendRefs).map(({name, port}) => port === undefined ? name : `${name}:${port}`)
        const secure = (): boolean => !!parents[0] && (spec?.hostnames?.length ? spec.hostnames as string[] : ['']).every((host: string) => {
            const {name, namespace: of = metadata.namespace, sectionName, port} = parents[0]
            const gateway: KubeObject | undefined = gateways?.find((one: KubeObject) => one.metadata.name === name && one.metadata.namespace === of)
            return !!gateway && takesSecurely(gateway, host, sectionName, port)
        })
        const https: string = kind !== 'HTTPRoute' && kind !== 'GRPCRoute' ? '' : sent.has(metadata.name) ? t.route.httpsOf.redirect : secure() ? t.route.httpsOf.on : t.route.httpsOf.off
        return {
            key: `${kind}/${metadata.name}`, uid: metadata.uid, name: metadata.name, namespace: metadata.namespace, labels: metadata.labels, at: metadata.creationTimestamp, href: objectHref(keyOfKind(ROUTES[kind]), metadata.namespace, metadata.name),
            ...said ? {mark: said.mark, ...said.why ? {why: said.why} : {}} : {},
            cells: [t.route.short[kind], hosts.join(', '), https, [...new Set(parents.map(({name}: Parent) => name))].join(', '), [...new Set([...backends, ...kind === 'HTTPRoute' ? redirectsTo({spec}).map(t.route.sendsTo) : []])].join(', ')]
        }
    })}), [...lists.map(({items}: ListState) => items), judged, gateways, classes, doors.TCPRoute, doors.UDPRoute, t]) // eslint-disable-line react-hooks/exhaustive-deps
    const selectors: ReactNode = <Selectors example="metadata.name=example"/>
    const open: ListState | undefined = lists.find((list: ListState) => !list.items && !isMissing(list))
    if (open) return <>{selectors}<div className={s.tools}>{tools}</div><NotYet state={open}/></>
    return (
        <>
            {selectors}
            <DataTable label={t.sub.routes} columns={columns} rows={rows} labelled tools={tools} acts={acts ? (row: Row) => <EntryActs kind={kindOfRow(row)} line object={{metadata: {name: row.name, namespace: row.namespace, uid: row.uid}}}/> : undefined}
                choice={removes ? (chosen: Row[], clear: () => void) => <RemoveChosen rows={chosen} kind={(row: Row) => ROUTES[kindOfRow(row)]} clear={clear}/> : undefined}
                empty={selecting.labelSelector || selecting.fieldSelector ? <NoneFits/> : <EmptyState icon={Inbox} title={t.lists.none(t.sub.routes)}/>}/>
        </>
    )
}
