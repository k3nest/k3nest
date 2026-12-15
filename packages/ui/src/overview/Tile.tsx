'use client'

import {memo, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type Ref} from 'react'
import {ViewTransition} from 'react'
import {Ellipsis, ScrollText} from 'lucide-react'
import type {WorkloadKind, WorkloadView} from 'shared/health'
import {cx} from '../lib/cx'
import {useClock} from '../lib/clock'
import {useWords, type Words} from '../i18n'
import {MiddleText} from '../parts/MiddleText'
import {PodCells} from '../parts/PodCells'
import {StatusMark} from '../parts/StatusMark'
import {workloadHref} from '../shell/nav'
import s from './Tile.module.css'

/**
 * The letter of a kind: small, as it is the same nearly everywhere
 */
export const LETTERS: Record<WorkloadKind, string> = {Deployment: 'D', StatefulSet: 'S', DaemonSet: 'DS', CronJob: 'CJ', Job: 'J'}

const DAY: number = 86_400_000

/**
 * tile: two lines in a box. line: one line. row: two lines over the whole width, for a finger. short: one line, for a finger
 */
export type Form = 'tile' | 'line' | 'row' | 'short'

/**
 * How many of it serve, in words: the mark does not say it. Nothing for what never serves, such as a job
 */
export function serving(one: WorkloadView, {t}: Words): string {
    if (one.kind === 'Job' || one.kind === 'CronJob' || !one.wanted) return ''
    return one.ready ? t.serving.some(one.ready, one.wanted) : t.serving.none
}

/**
 * Everything the tile shows, as one sentence
 */
export function describe(one: WorkloadView, words: Words): string {
    const {t, reasons} = words
    return [one.description, one.name, t.kind[one.kind], t.mark[one.mark], one.reason && reasons.text(one.reason, words), one.mark === 'ok' ? '' : serving(one, words), one.entry ? t.overview.hasEntry : one.service ? t.overview.hasService : ''].filter(Boolean).join(', ')
}

/**
 * The time of the last change, as long as it may be the cause of something: for a day
 */
function Changed({at}: { at: string }) {
    const {format} = useWords()
    const text: string = useClock((now: number) => now - Date.parse(at) < DAY ? format.ago(now - Date.parse(at)) : '')
    return text ? <span className={s.time}>{text}</span> : null
}

export interface TileProps {
    workload: WorkloadView
    form: Form
    tabIndex: 0 | -1
    /**
     * It does not fit the filter. In a map of tiles it stays, faintly, so that the map stays one
     */
    faint?: boolean
    selected?: boolean
    /**
     * Counts its changes: each one draws a ring around it, once
     */
    flash?: number
    gone?: boolean
    /**
     * Its mark and name are about to move to the header of its page
     */
    leaving?: boolean
    onOpen: (one: WorkloadView, how: 'look' | 'page') => void
    onActions: (one: WorkloadView, at: Element) => void
    onLogs: (one: WorkloadView) => void
    ref?: Ref<HTMLLIElement>
}

/**
 * A workload on the map of its namespace. Its height never changes with its state, so nothing around it moves
 */
export const Tile = memo(function Tile({workload: one, form, tabIndex, faint, selected, flash, gone, leaving, onOpen, onActions, onLogs, ref}: TileProps) {
    const words: Words = useWords()
    const {t, reasons} = words
    const press = useRef<{ timer?: ReturnType<typeof setTimeout>, x: number, y: number, long: boolean }>({x: 0, y: 0, long: false})
    const [down, setDown] = useState<boolean>(false)
    const well: boolean = one.mark === 'ok' || !one.reason
    const finger: boolean = form === 'row' || form === 'short'

    const start = (event: PointerEvent<HTMLElement>): void => {
        press.current.long = false
        if (event.pointerType === 'mouse') return
        const at: Element = event.currentTarget
        setDown(true)
        Object.assign(press.current, {x: event.clientX, y: event.clientY, timer: setTimeout(() => {
            press.current.long = true
            setDown(false)
            onActions(one, at)
        }, 450)})
    }
    const move = (event: PointerEvent<HTMLElement>): void => {
        if (Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) > 8) end()
    }
    const end = (): void => {
        clearTimeout(press.current.timer)
        setDown(false)
    }
    const click = (event: MouseEvent<HTMLElement>): void => {
        //A new tab, a new window, a copy of the address: the browser does that by itself
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.button) return
        event.preventDefault()
        if (press.current.long) return
        onOpen(one, event.detail > 1 ? 'page' : 'look')
    }
    const key = (event: KeyboardEvent<HTMLElement>): void => {
        if (event.key === 'Enter') onOpen(one, 'page')
        else if (event.key === ' ') onOpen(one, 'look')
        else if (event.key === 'ContextMenu' || event.key === 'F10' && event.shiftKey) onActions(one, event.currentTarget)
        else return
        event.preventDefault()
    }

    const name = <span className={s.name}><StatusMark mark={one.mark} size={finger ? 16 : 14} silent className={s.mark}/>{one.description ? <><span className={s.called} title={one.description}>{one.description}</span><small><MiddleText text={one.name}/></small></> : <MiddleText text={one.name}/>}</span>
    const reason = one.reason ? <span className={s.reason}>{reasons.text(one.reason, words)}</span> : null
    const count = one.kind === 'CronJob' ? null : <span className={cx(s.count, 'num')}>{one.ready}/{one.wanted}</span>
    return (
        <li ref={ref} className={s.tile} data-key={`${one.kind}/${one.name}`} data-form={form} data-state={one.mark} data-nodes={one.nodes.join(' ')} data-only={one.nodes.length === 1 ? one.nodes[0] : undefined}
            data-faint={faint || undefined} data-selected={selected || undefined} data-gone={gone || undefined} data-down={down || undefined}>
            {one.service && !finger ? <i className={s.edge} aria-hidden/> : null}
            {one.entry && !finger ? <i className={cx(s.edge, s.entry)} aria-hidden/> : null}
            <a className={s.body} href={workloadHref(one)} tabIndex={tabIndex} data-tile aria-label={describe(one, words)} aria-current={selected || undefined} draggable={false}
                onClick={click} onKeyDown={key} onPointerDown={start} onPointerMove={move} onPointerUp={end} onPointerCancel={end}
                onContextMenu={(event: MouseEvent<HTMLElement>) => {
                    event.preventDefault()
                    if (!press.current.long) onActions(one, event.currentTarget)
                }}>
                <span className={s.head}>
                    {leaving ? <ViewTransition name="workload" share="morph" default="none">{name}</ViewTransition> : name}
                    {form === 'row' ? well ? <span className={cx(s.tag, 'mono')}>{one.tag}</span> : count
                        : form === 'line' || form === 'short' ? <span className={s.side}>{well ? <PodCells workload={one}/> : reason}{count}</span>
                            : <span className={s.kind}>{LETTERS[one.kind]}</span>}
                </span>
                {form === 'tile' || form === 'row' ? (
                    <span className={s.foot}>
                        <PodCells workload={one}/>
                        {form === 'tile' || well ? count : null}
                        {!well ? reason : form === 'row' ? one.entry ? <span className={s.faintly}>{t.overview.hasEntry}</span> : null
                            : <><span className={cx(s.tag, 'mono')}>{one.tag}</span>{one.paused ? <span className={s.faintly}>{t.workload.paused}</span> : one.changedAt && !one.schedule ? <Changed at={one.changedAt}/> : null}</>}
                        {well && one.schedule?.next ? <span className={s.faintly}>{t.workload.nextRun(words.format.moment(one.schedule.next))}</span> : null}
                        {well && one.reason ? <span className={s.faintly}>{reasons.text(one.reason, words)}</span> : null}
                    </span>
                ) : null}
                {flash ? <i key={flash} className={s.ring} aria-hidden/> : null}
            </a>
            {finger ? null : (
                <span className={s.quick}>
                    <button type="button" tabIndex={-1} aria-label={t.action.logsOf(one.name)} title={t.action.logs} onClick={() => onLogs(one)}><ScrollText size={15} strokeWidth={1.75} aria-hidden/></button>
                    <button type="button" tabIndex={-1} aria-label={t.action.moreOf(one.name)} title={t.action.more} onClick={(event: MouseEvent<HTMLElement>) => onActions(one, event.currentTarget)}><Ellipsis size={15} strokeWidth={1.75} aria-hidden/></button>
                </span>
            )}
        </li>
    )
})
