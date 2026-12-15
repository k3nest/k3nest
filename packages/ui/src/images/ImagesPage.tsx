'use client'

import {Fragment, useEffect, useMemo, useState, type ReactNode} from 'react'
import {ChevronLeft, Inbox, Lock, Search} from 'lucide-react'
import type {WorkloadKind} from 'shared/health'
import {KIND_OF} from '../change/removal'
import {pathOfKind} from '../data/kinds'
import type {ListState} from '../data/list'
import {orders, useList, useMay, useReachable} from '../data/store'
import {useWords} from '../i18n'
import {setQuery, useNamespaceName, useQuery, useRemember} from '../lib/address'
import {cx} from '../lib/cx'
import {Link} from '../lib/Link'
import {NotYet} from '../lists/KindList'
import {EmptyState} from '../overview/Empty'
import {Field} from '../parts/Field'
import {Push} from '../parts/Push'
import {TextCell} from '../parts/TextCell'
import {NamespacePicker} from '../shell/NamespacePicker'
import {listOfWorkloads, workloadHref} from '../shell/nav'
import {Page} from '../shell/Page'
import {ImagesWindow} from './ImagesWindow'
import {alike, changedTo, imageOrders, imageRows, type ImageOrder, type ImageRow} from './model'
import e from '../edit/EditPage.module.css'
import s from './ImagesPage.module.css'

const KINDS_HERE = ['Deployment', 'StatefulSet', 'DaemonSet', 'CronJob'] as const

/**
 * The containers of a namespace, whole: the lists that are kept for the overview leave out those that run first
 */
function useRows(namespace: string): { rows?: ImageRow[], state: ListState } {
    const list = (kind: WorkloadKind): { path: string } => ({path: pathOfKind(KIND_OF[kind], namespace)})
    const all: ListState[] = [useList(list('Deployment')), useList(list('StatefulSet')), useList(list('DaemonSet')), useList(list('CronJob'))]
    const rows: ImageRow[] | undefined = useMemo(() => all.every(({items}: ListState) => items) ? KINDS_HERE.flatMap((kind, i: number) => imageRows(kind, all[i].items!)).sort((one: ImageRow, other: ImageRow) => one.target.name.localeCompare(other.target.name, 'en', {numeric: true})) : undefined, all.map(({items}: ListState) => items)) // eslint-disable-line react-hooks/exhaustive-deps
    return {rows, state: all.find(({reason}: ListState) => reason) ?? all[0]}
}

function Table({namespace}: { namespace: string }) {
    const {t} = useWords()
    const {rows: all, state} = useRows(namespace)
    const picked: string | undefined = useQuery('pick')
    const [typed, setTyped] = useState<Record<string, string>>({})
    const [text, setText] = useState<string>('')
    const [asking, setAsking] = useState<ImageOrder[]>()
    const reachable: boolean = useReachable('cluster')
    const rows: ImageRow[] = useMemo(() => {
        const wanted: ReadonlySet<string> | undefined = picked ? new Set(picked.split(',')) : undefined
        return (all ?? []).filter(({target: {kind, name}}: ImageRow) => !wanted || wanted.has(`${kind}/${name}`))
    }, [all, picked])
    const words: string[] = text.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const changed: ImageOrder[] = useMemo(() => imageOrders(rows, typed), [rows, typed])
    //What was changed stays in sight whatever is looked for
    const shown: ImageRow[] = rows.filter((row: ImageRow) => changedTo(row, typed) || words.every((word: string) => `${row.target.name} ${row.container} ${row.image}`.toLowerCase().includes(word)))
    useEffect(() => {
        if (!changed.length) return
        const ask = (event: BeforeUnloadEvent): void => event.preventDefault()
        addEventListener('beforeunload', ask)
        return () => removeEventListener('beforeunload', ask)
    }, [changed.length > 0]) // eslint-disable-line react-hooks/exhaustive-deps
    if (!all) return <NotYet state={state}/>
    if (!all.length) return <EmptyState icon={Inbox} title={t.images.none}/>
    const count: number = changed.reduce((sum: number, {rows: mine}: ImageOrder) => sum + mine.length, 0)
    const row = (one: ImageRow, i: number): ReactNode => {
        const {key, target, container, init, image} = one
        const first: boolean = shown[i - 1]?.target.name !== target.name || shown[i - 1]?.target.kind !== target.kind
        const to: string | undefined = changedTo(one, typed)
        const others: ImageRow[] = alike(one, rows, typed)
        return (
            <div key={key} className={s.row} data-first={first || undefined} data-changed={!!to || undefined}>
                <span className={s.name}>{first ? <><Link href={workloadHref(target)}>{target.name}</Link><small>{t.kind[target.kind]}</small></> : null}</span>
                <span className={s.container}>{container}{init ? <small>{t.change.init}</small> : null}</span>
                <span className={s.image}>
                    <TextCell label={t.change.imageOf(`${target.name} / ${container}`)} value={typed[key] ?? image} onChange={(next: string) => setTyped((before: Record<string, string>) => ({...before, [key]: next}))}/>
                    {to ? <span className={s.before}><span>{t.change.present}: <code>{image}</code></span>{others.length ? <Push small look="quiet" onPress={() => setTyped((before: Record<string, string>) => ({...before, ...Object.fromEntries(others.map((other: ImageRow) => [other.key, to]))}))}>{t.images.same(others.length)}</Push> : null}<Push small look="quiet" onPress={() => setTyped(({[key]: gone, ...rest}: Record<string, string>) => {
                        void gone
                        return rest
                    })}>{t.images.undo}</Push></span> : null}
                </span>
            </div>
        )
    }
    return (
        <>
            <div className={s.tools}>
                <Field className={s.find} label={t.images.find} value={text} onChange={setText} placeholder={t.images.findHint}/>
                {picked ? <p>{t.images.picked} <Push small look="quiet" onPress={() => setQuery({pick: undefined})}>{t.images.all}</Push></p> : null}
            </div>
            {shown.length ? <div className={s.table}><div className={cx(s.row, s.head)} aria-hidden><span>{t.place.workloads}</span><span>{t.editor.container}</span><span>{t.edit.image}</span></div>{shown.map((one: ImageRow, i: number) => <Fragment key={one.key}>{row(one, i)}</Fragment>)}</div> : <p className={s.none}>{t.overview.nothingFits}</p>}
            <div className={cx('glass-over', s.bar)} role="group" aria-label={t.images.title}><span role="status">{count ? t.images.changed(count, changed.length) : t.editor.unchanged}</span><Push look="quiet" isDisabled={!count} onPress={() => setTyped({})}>{t.images.reset}</Push><Push look="main" isDisabled={!count || !reachable} onPress={() => setAsking(changed)}>{t.images.go}</Push></div>
            {asking ? <ImagesWindow namespace={namespace} all={asking} onClose={(done: string[]) => {
                setAsking(undefined)
                //What was written is the image of now, and no longer a change
                setTyped((before: Record<string, string>) => Object.fromEntries(Object.entries(before).filter(([key]) => !done.includes(key))))
            }}/> : null}
        </>
    )
}

/**
 * The images of many workloads at once, for a release that changes several of them
 */
export function ImagesPage() {
    const {t} = useWords()
    const namespace: string | undefined = useNamespaceName()
    useRemember(namespace)
    const may: boolean | undefined = useMay(namespace)(namespace)
    return (
        <Page name={t.images.title} title={<NamespacePicker form="title"/>} back={<Link href={listOfWorkloads(namespace)} className={cx('ctl', e.back)}><ChevronLeft size={18} aria-hidden/>{t.place.workloads}</Link>}>
            <div className={e.page}>
                <header className={e.title}><h1>{t.images.title}</h1><p>{t.images.text}</p></header>
                {!namespace ? <EmptyState icon={Search} title={t.images.where}/> : may === false || !orders().manager ? <EmptyState icon={Lock} title={t.change.readOnly}><p>{t.change.readOnlyText}</p></EmptyState> : <Table key={namespace} namespace={namespace}/>}
            </div>
        </Page>
    )
}
