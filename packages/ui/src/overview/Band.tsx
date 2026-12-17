'use client'

import {useCallback, useEffect, useRef, useState, type FocusEvent, type PointerEvent, type ReactNode, type RefCallback} from 'react'
import {Link, useGo} from '../lib/Link'
import {ArrowUp, ChevronRight, Cpu, HardDrive, ListTree, RotateCcw, RotateCw, ScrollText, type LucideIcon} from 'lucide-react'
import type {Reason} from 'shared'
import type {Attention, WorkloadKind} from 'shared/health'
import {askFor} from '../change/asked'
import {useMay, useReachable} from '../data/store'
import {isRouteKind} from '../edit/routes'
import {cx} from '../lib/cx'
import {useScreen} from '../lib/size'
import {useWords, type Words} from '../i18n'
import {Age} from '../parts/Age'
import {MiddleText} from '../parts/MiddleText'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {besideName} from '../nodes/state'
import {instanceHref, nodeHref, overviewHref, workloadHref} from '../shell/nav'
import s from './Band.module.css'

interface Row {
    attention: Attention
    /**
     * When it got well, in milliseconds of this page
     */
    solved?: number
}

const STAYS: number = 10_000

/**
 * The rows as they are shown. While somebody is at the band nothing in it changes place, or a click hits another row than
 * the one that was meant. What has got well says so for ten seconds, then goes
 */
function useRows(attention: Attention[], held: boolean): { rows: Row[], waiting: number, take: () => void } {
    const [rows, setRows] = useState<Row[]>(() => attention.map((each: Attention) => ({attention: each})))
    const [taken, setTaken] = useState<number>(0)
    const [tick, setTick] = useState<number>(0)
    const fresh: Map<string, Attention> = new Map(attention.map((each: Attention) => [each.id, each]))
    const known: Set<string> = new Set(rows.map((row: Row) => row.attention.id))
    const waiting: number = attention.filter((each: Attention) => !known.has(each.id)).length

    useEffect(() => {
        const at: number = performance.now()
        setRows((before: Row[]) => {
            const here: Map<string, Attention> = new Map(attention.map((each: Attention) => [each.id, each]))
            const still: Row[] = before.map((row: Row) => {
                const now: Attention | undefined = here.get(row.attention.id)
                if (now) return now === row.attention && !row.solved ? row : {attention: now}
                return row.solved ? row : {...row, solved: at}
            })
            if (held) return still.every((row: Row, i: number) => row === before[i]) ? before : still
            const solved: Row[] = still.filter((row: Row) => row.solved && at - row.solved < STAYS)
            const next: Row[] = attention.map((each: Attention) => still.find((row: Row) => row.attention === each) ?? {attention: each})
            //What has just got well stays where it was, as far as that still exists
            for (const row of solved) next.splice(Math.min(still.indexOf(row), next.length), 0, row)
            return next.length === before.length && next.every((row: Row, i: number) => row === before[i]) ? before : next
        })
    }, [attention, held, taken, tick])

    const solving: boolean = rows.some((row: Row) => row.solved)
    useEffect(() => {
        if (!solving) return
        const timer = setInterval(() => setTick((value: number) => value + 1), 1000)
        return () => clearInterval(timer)
    }, [solving])

    return {
        rows: rows.map((row: Row) => row.solved ? row : {attention: fresh.get(row.attention.id) ?? row.attention}),
        waiting,
        take: () => {
            setRows(attention.map((each: Attention) => ({attention: each})))
            setTaken((value: number) => value + 1)
        }
    }
}

/**
 * Whether a pointer, a finger or the focus is at something
 */
export function useHeld(): [boolean, { onPointerEnter: (event: PointerEvent) => void, onPointerLeave: (event: PointerEvent) => void, onPointerDown: (event: PointerEvent) => void, onFocus: () => void, onBlur: (event: FocusEvent) => void }] {
    const [held, setHeld] = useState<boolean>(false)
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
    useEffect(() => () => clearTimeout(timer.current), [])
    return [held, {
        onPointerEnter: (event: PointerEvent) => {
            if (event.pointerType === 'mouse') setHeld(true)
        },
        onPointerLeave: (event: PointerEvent) => {
            if (event.pointerType === 'mouse' && !event.currentTarget.contains(document.activeElement)) setHeld(false)
        },
        onPointerDown: (event: PointerEvent) => {
            if (event.pointerType === 'mouse') return
            setHeld(true)
            clearTimeout(timer.current)
            timer.current = setTimeout(() => setHeld(false), 4000)
        },
        onFocus: () => setHeld(true),
        onBlur: (event: FocusEvent) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setHeld(false)
        }
    }]
}

export function subjectHref({subject}: Attention, namespace?: string): string {
    if (subject.apiVersion !== undefined) return instanceHref(subject)
    if (subject.kind === 'Node') return nodeHref(subject.name)
    if (subject.kind === 'PersistentVolumeClaim' || subject.kind === 'Service' || subject.kind === 'Ingress' || isRouteKind(subject.kind)) return overviewHref(subject.namespace ?? namespace ?? '')
    return workloadHref({namespace: subject.namespace ?? namespace ?? '', kind: subject.kind, name: subject.name})
}

function toAction(attention: Attention, action: Attention['actions'][number], namespace?: string): string {
    const href: string = subjectHref(attention, namespace)
    const node: string | number | undefined = attention.reason.params?.node
    if (action === 'node') return node ? nodeHref(String(node)) : '/nodes/'
    if (action === 'storage') return `/storage/?ns=${encodeURIComponent(attention.subject.namespace ?? namespace ?? '')}`
    return (href.startsWith('/workload/') || href.startsWith('/object/')) && (action === 'logs' || action === 'events') ? `${href}&tab=${action}` : href
}

/**
 * The reason in words, whether it still serves, what came just before
 */
function facts(attention: Attention, words: Words): string[] {
    const {t, reasons} = words
    const {ready, wanted} = attention.reason.params ?? {}
    const node: boolean = attention.subject.kind === 'Node'
    const serve: string = node || ready === undefined || wanted === undefined || attention.reason.code === 'noneRunning' ? '' : Number(ready) > 0 ? t.serving.some(Number(ready), Number(wanted)) : t.serving.none
    //The name stands before it already
    const reason: Reason = node ? besideName(attention.reason) : attention.reason
    return [reasons.text(reason, words), attention.affected ? t.attention.affects(attention.affected) : '', serve].filter(Boolean)
}

const ACTIONS: Record<Attention['actions'][number], LucideIcon> = {logs: ScrollText, rollback: RotateCcw, restart: RotateCw, events: ListTree, node: Cpu, storage: HardDrive}

/**
 * The band gets higher and lower while one looks at the map below it. Whoever has scrolled past it stays where he is, also
 * in a browser that does not see to that by itself; for everybody else the map slides instead of jumping
 */
function useSmooth(): RefCallback<HTMLElement> {
    return useCallback((place: HTMLElement | null) => {
        if (!place) return
        let height: number = place.offsetHeight
        const anchored: boolean = CSS.supports('overflow-anchor', 'auto')
        const observer: ResizeObserver = new ResizeObserver(() => {
            const by: number = place.offsetHeight - height
            height = place.offsetHeight
            if (!by) return
            if (place.getBoundingClientRect().bottom < 0) {
                if (!anchored) scrollBy({top: by, behavior: 'instant'})
                return
            }
            if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
            const easing: string = getComputedStyle(place).getPropertyValue('--ease-spring').trim() || 'ease-out'
            place.nextElementSibling?.animate([{transform: `translateY(${-by}px)`}, {transform: 'none'}], {duration: 353, easing})
        })
        observer.observe(place)
        return () => observer.disconnect()
    }, [])
}

/**
 * What needs a person, the worst first, one row for each cause. Not there when nothing does
 */
export function Band(props: BandProps): ReactNode {
    return <div ref={useSmooth()} className={s.place}><Rows {...props}/></div>
}

interface BandProps {
    attention: Attention[]
    namespace?: string
    most: number
}

const changes = (action: Attention['actions'][number]): boolean => action === 'rollback' || action === 'restart'

function Rows({attention, namespace, most}: BandProps): ReactNode {
    const may = useMay(...attention.map((each: Attention) => each.subject.namespace))
    const words: Words = useWords()
    const {t} = words
    const {size} = useScreen()
    const go = useGo()
    const reachable: boolean = useReachable('cluster')
    const [held, hold] = useHeld()
    const {rows, waiting, take} = useRows(attention, held)
    const [all, setAll] = useState<boolean>(false)
    const narrow: boolean = size === 'compact'
    if (!rows.length && !waiting) return null
    const shown: Row[] = all ? rows : rows.slice(0, most)
    return (
        <section className={s.band} aria-label={t.attention.title} {...hold}>
            <header className={s.title}>
                <h2>{t.attention.title}</h2><span className="num">{attention.length}</span>
                {waiting && held ? <button type="button" className={cx('ctl', s.fresh)} onClick={take}><ArrowUp size={14} aria-hidden/>{t.attention.fresh(waiting)}</button> : null}
            </header>
            <ul className={s.rows}>
                {shown.map(({attention: each, solved}: Row) => {
                    const [first, ...rest]: string[] = facts(each, words)
                    const href: string = subjectHref(each, namespace)
                    return (
                        <li key={each.id} className={s.row} data-state={solved ? 'ok' : each.mark} data-solved={!!solved || undefined}>
                            <StatusMark mark={solved ? 'ok' : each.mark} size={narrow ? 17 : 15} className={s.mark}/>
                            <Link href={href} className={s.name}>
                                {!namespace && each.subject.namespace ? <span className={s.where}>{each.subject.namespace} / </span> : null}
                                <MiddleText text={each.subject.name}/>
                            </Link>
                            <span className={s.facts}>
                                {solved ? <span>{t.attention.solved}</span> : <><b>{first}</b>{rest.map((fact: string) => <span key={fact}>{fact}</span>)}
                                    {each.changedBefore ? <span className={s.change}>{t.attention.changed(words.format.moment(each.changedBefore))}</span> : null}</>}
                            </span>
                            {each.since ? <Age at={each.since} className={s.since}/> : <span className={s.since}/>}
                            {narrow ? <ChevronRight className={s.chevron} size={16} aria-hidden/> : (
                                <span className={s.actions}>
                                    {solved ? null : each.actions.filter((action: Attention['actions'][number]) => !changes(action) || may(each.subject.namespace)).slice(0, 2)
                                        .toSorted((one, other) => Number(changes(one)) - Number(changes(other))).map((action: Attention['actions'][number], i: number) => (
                                        <Push key={action} className={changes(action) || i ? s.second : undefined} isDisabled={changes(action) && !reachable} small look="quiet" icon={ACTIONS[action]} aria-label={`${t.action[action]}: ${each.subject.name}`}
                                            onPress={() => changes(action) ? askFor(action === 'restart' ? 'restart' : 'rollBack', {namespace: each.subject.namespace ?? '', kind: each.subject.kind as WorkloadKind, name: each.subject.name}) : go(toAction(each, action, namespace))}>{t.action[action]}</Push>
                                    ))}
                                </span>
                            )}
                        </li>
                    )
                })}
            </ul>
            {rows.length > most ? <button type="button" className={s.all} aria-expanded={all} onClick={() => setAll(!all)}>{all ? t.action.less : t.attention.rest(rows.length - most)}</button> : null}
        </section>
    )
}
