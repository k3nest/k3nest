'use client'

import {useMemo, type ReactNode} from 'react'
import {Inbox, Lock} from 'lucide-react'
import type {Mark} from 'shared/health'
import {isSecrets, keyOfKind, pathOfKind, type Kind, type TableColumn, type TableRow} from '../data/kinds'
import type {ListState} from '../data/list'
import {useList} from '../data/store'
import {useWords} from '../i18n'
import {EmptyState, Refused} from '../overview/Empty'
import {objectHref} from '../shell/nav'
import {DataTable, type Column, type Row} from './DataTable'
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
 * The columns that say something. The name and the age stand in columns of their own
 */
const isShown = ({name, format, priority}: TableColumn): boolean => !priority && format !== 'name' && name !== 'Name' && name !== 'Age' && name !== 'Created At'

/**
 * All objects of a kind, with the columns the API has for it, whatever kind it is
 */
export function KindList({kind, namespace, judged, tools, acts, choice}: { kind: Kind, namespace: string | undefined, judged?: Judged, tools?: ReactNode, acts?: (row: Row) => ReactNode, choice?: (rows: Row[], clear: () => void) => ReactNode }) {
    const {t} = useWords()
    const apart: boolean = isSecrets(kind) && !namespace
    const state: ListState = useList(apart ? undefined : {path: pathOfKind(kind, namespace), table: true, ...isSecrets(kind) ? {fieldSelector: 'type!=helm.sh/release.v1'} : {}})
    //A column that nobody uses, such as the class of attributes of a claim, would only take room
    const unset: string = (state.columns ?? []).flatMap((_: TableColumn, i: number) => state.items?.length && state.items.every((item) => (item as TableRow).cells?.[i] === '<unset>') ? [i] : []).join()
    const chosen: number[] = useMemo(() => (state.columns ?? []).flatMap((column: TableColumn, i: number) => isShown(column) && !unset.split(',').includes(String(i)) ? [i] : []), [state.columns, unset])
    const columns: Column[] = useMemo(() => chosen.map((i: number) => ({name: state.columns![i].name, code: state.columns![i].type === 'string' && /IP|Port|Host|Image|Address/.test(state.columns![i].name)})), [chosen, state.columns])
    const rows: Row[] = useMemo(() => (state.items ?? []).map((item): Row => {
        const {name, namespace: place, creationTimestamp} = item.metadata
        const said = judged?.get(judgedKey(place, name))
        const cells: unknown[] = (item as TableRow).cells ?? []
        return {
            key: judgedKey(place, name), uid: item.metadata.uid, name, namespace: place, href: objectHref(keyOfKind(kind), place, name), at: creationTimestamp, cells: chosen.map((i: number) => cells[i] === null || cells[i] === undefined ? '' : String(cells[i])),
            ...said ? {mark: said.mark, ...said.why ? {why: said.why} : {}} : {}
        }
    }), [state.items, chosen, judged, kind])
    if (apart) return <><div className={s.tools}>{tools}</div><EmptyState icon={Lock} title={t.lists.secretsApart}><p>{t.lists.secretsApartText}</p></EmptyState></>
    if (!state.items) return <><div className={s.tools}>{tools}</div><NotYet state={state}/></>
    const aged: boolean = rows.some((row: Row) => row.at)
    return <DataTable label={kind.kind} columns={columns} rows={rows} spaced={kind.namespaced && !namespace} aged={aged} tools={tools} acts={acts} choice={choice} empty={<EmptyState icon={Inbox} title={t.lists.none(kind.kind)}><p>{kind.namespaced && namespace ? t.lists.noneText : t.lists.noneAll}</p></EmptyState>}/>
}
