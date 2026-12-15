'use client'

import {useMemo, type ReactNode} from 'react'
import {Inbox, SearchX} from 'lucide-react'
import type {Mark} from 'shared/health'
import {isKept} from '../change/removal'
import {isSecrets, KINDS, keyOfKind, pathOfKind, type Kind, type TableColumn, type TableRow} from '../data/kinds'
import type {ListState} from '../data/list'
import {useList} from '../data/store'
import {useWords} from '../i18n'
import {EmptyState, Refused} from '../overview/Empty'
import {objectHref} from '../shell/nav'
import {DataTable, type Column, type Row} from './DataTable'
import {useSelecting} from './selecting'
import {andField} from './terms'
import {Selectors} from './Selectors'
import s from './Lists.module.css'

/**
 * What is said of an object beside its columns, by namespace and name
 */
export type Judged = Map<string, { mark: Mark, why?: string }>

export const judgedKey = (namespace: string | undefined, name: string): string => `${namespace ?? ''}/${name}`

/**
 * Still reading, or why it could not be read
 */
export function NotYet({state}: { state: ListState }) {
    const {t} = useWords()
    if (state.reason) return <Refused reason={state.reason}/>
    return <p className={s.reading} role="status">{state.reading ? t.lists.readingMany(state.reading) : t.lists.reading}</p>
}

/**
 * There may be some, but none that the selectors ask for
 */
export function NoneFits() {
    const {t} = useWords()
    return <EmptyState icon={SearchX} title={t.lists.select.none}><p>{t.lists.select.noneText}</p></EmptyState>
}

/**
 * Fields by which a kind can be selected, beside its name
 */
const EXAMPLES: Record<string, string> = {
    'v1/secrets': 'type=kubernetes.io/tls', 'v1/services': 'spec.type=NodePort', 'v1/events': 'type=Warning', 'v1/pods': 'status.phase=Running', 'v1/nodes': 'spec.unschedulable=true', 'v1/namespaces': 'status.phase=Active', 'batch/v1/jobs': 'status.successful=1'
}

/**
 * The columns that say something. The name and the age stand in columns of their own
 */
const isShown = ({name, format, priority}: TableColumn): boolean => !priority && format !== 'name' && name !== 'Name' && name !== 'Age' && name !== 'Created At'

const SERVICES: string = keyOfKind(KINDS.services)

/**
 * A Service without an address of its own is of the type ClusterIP to the API, and something else to people
 */
export function kindsOfService(cells: readonly unknown[], columns: readonly TableColumn[]): unknown[] {
    const [type, address]: number[] = ['Type', 'Cluster-IP'].map((wanted: string) => columns.findIndex(({name}: TableColumn) => name === wanted))
    return cells[type] === 'ClusterIP' && cells[address] === 'None' ? cells.with(type, 'Headless') : [...cells]
}

/**
 * All objects of a kind, with the columns the API has for it, whatever kind it is
 * @param namespace nothing for a kind that belongs to none
 */
export function KindList({kind, namespace, judged, tools, acts, choice}: { kind: Kind, namespace: string | undefined, judged?: Judged, tools?: ReactNode, acts?: (row: Row) => ReactNode, choice?: (rows: Row[], clear: () => void) => ReactNode }) {
    const {t} = useWords()
    const {labelSelector, fieldSelector} = useSelecting()
    const secrets: boolean = isSecrets(kind)
    const state: ListState = useList({path: pathOfKind(kind, namespace), table: true, ...labelSelector ? {labelSelector} : {}, ...andField(secrets ? 'type!=helm.sh/release.v1' : undefined, fieldSelector)})
    //A column that nobody uses, such as the class of attributes of a claim, would only take room
    const unset: string = (state.columns ?? []).flatMap((_: TableColumn, i: number) => state.items?.length && state.items.every((item) => (item as TableRow).cells?.[i] === '<unset>') ? [i] : []).join()
    const chosen: number[] = useMemo(() => (state.columns ?? []).flatMap((column: TableColumn, i: number) => isShown(column) && !unset.split(',').includes(String(i)) ? [i] : []), [state.columns, unset])
    const columns: Column[] = useMemo(() => chosen.map((i: number) => ({name: state.columns![i].name, code: state.columns![i].type === 'string' && /IP|Port|Host|Image|Address/.test(state.columns![i].name)})), [chosen, state.columns])
    const rows: Row[] = useMemo(() => (state.items ?? []).map((item): Row => {
        const {name, namespace: place, creationTimestamp} = item.metadata
        const said = judged?.get(judgedKey(place, name))
        const cells: unknown[] = keyOfKind(kind) === SERVICES ? kindsOfService((item as TableRow).cells ?? [], state.columns ?? []) : (item as TableRow).cells ?? []
        return {
            key: judgedKey(place, name), uid: item.metadata.uid, labels: item.metadata.labels, ...isKept(kind, name) ? {fixed: true as const} : {}, name, namespace: place, href: objectHref(keyOfKind(kind), place, name), at: creationTimestamp, cells: chosen.map((i: number) => cells[i] === null || cells[i] === undefined ? '' : String(cells[i])),
            ...said ? {mark: said.mark, ...said.why ? {why: said.why} : {}} : {}
        }
    }), [state.items, chosen, judged, kind])
    const selectors: ReactNode = <Selectors example={EXAMPLES[keyOfKind(kind)] ?? 'metadata.name=example'}/>
    if (!state.items) return <>{selectors}<div className={s.tools}>{tools}</div><NotYet state={state}/></>
    const aged: boolean = rows.some((row: Row) => row.at)
    //The gateway gives nothing of a Secret but its columns: its annotations may hold the values
    return <>{selectors}<DataTable label={kind.kind} columns={columns} rows={rows} aged={aged} labelled={!secrets} tools={tools} acts={acts} choice={choice} empty={labelSelector || fieldSelector ? <NoneFits/> : <EmptyState icon={Inbox} title={t.lists.none(kind.kind)}><p>{kind.namespaced && namespace ? t.lists.noneText : t.lists.noneAll}</p></EmptyState>}/></>
}
