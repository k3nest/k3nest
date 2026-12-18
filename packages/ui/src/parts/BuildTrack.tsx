'use client'

import type {ReactNode} from 'react'
import type {Operation} from 'shared'
import {cx} from '../lib/cx'
import {useClock} from '../lib/clock'
import {roomy, useScreen} from '../lib/size'
import {useWords} from '../i18n'
import type {Messages} from '../i18n'
import {segmentsOf, type Segment} from '../nodes/state'
import {StatusMark} from './StatusMark'
import s from './BuildTrack.module.css'

export function segmentName(segment: Segment, t: Messages): string {
    return (t.segment as Record<string, string>)[segment.code] ?? segment.code
}

/**
 * A node is built along one line and taken apart along the same line, in the real steps of the supervisor. A part fills
 * only where the amount is known; otherwise it moves, and no percentage is made up. The bar marks the point of no return
 */
export function BuildTrack({operation, bare, closed}: { operation: Operation, bare?: boolean, closed?: boolean }) {
    const {t} = useWords()
    const segments: Segment[] = segmentsOf(operation.steps)
    const at: number = Math.max(0, segments.findIndex((segment: Segment) => segment.state === 'running' || segment.state === 'failed'))
    return (
        <ol className={s.track} data-bare={bare || undefined} data-closed={closed || undefined} data-state={operation.state}
            aria-label={t.track.label(segments[at] ? segmentName(segments[at], t) : '', at + 1, segments.length)}>
            {segments.map((segment: Segment, i: number) => (
                <li key={`${segment.code}${i}`} className={s.segment} data-state={segment.state} data-limit={segment.limit || undefined} title={segment.limit ? t.track.limit : undefined}>
                    <span className={s.line}><i style={segment.state === 'running' && segment.share !== undefined ? {width: `${segment.share * 100}%`} : undefined} data-counted={segment.share !== undefined || undefined}/></span>
                    {bare ? null : <span className={s.label}>{segmentName(segment, t)}</span>}
                </li>
            ))}
        </ol>
    )
}

/**
 * The same in one piece, for a card: how many of the steps are done, and the name of the one that runs. Within a step it fills
 * only where the amount is known
 * @param bare the bar alone
 * @param children what stands at the end of the line with the step
 */
export function BuildBar({operation, closed, bare, children}: { operation: Operation, closed?: boolean, bare?: boolean, children?: ReactNode }) {
    const {t} = useWords()
    const segments: Segment[] = segmentsOf(operation.steps)
    const done: number = segments.filter(({state}: Segment) => state === 'done' || state === 'skipped').length
    const now: Segment | undefined = segments.find(({state}: Segment) => state === 'running' || state === 'failed') ?? segments.find(({state}: Segment) => state === 'pending')
    const at: number = now ? segments.indexOf(now) : segments.length - 1
    const filled: number = closed ? 1 : (done + (now?.share ?? 0)) / Math.max(1, segments.length)
    return (
        <div className={s.whole} data-state={now?.state === 'failed' ? 'failed' : operation.state} data-closed={closed || undefined}>
            <span className={s.piece} role="progressbar" aria-valuemin={0} aria-valuemax={segments.length} aria-valuenow={done} aria-label={t.track.label(now ? segmentName(now, t) : '', at + 1, segments.length)}><i style={{width: `${Math.max(3, filled * 100)}%`}}/></span>
            {bare ? null : <p className={s.says}>{now && !closed ? <b className="num">{t.track.step(at + 1, segments.length, segmentName(now, t))}</b> : null}{children}</p>}
        </div>
    )
}

/**
 * The line with the names of its steps, or where there is no room for them the one piece with the name of the step that runs
 */
export function BuildSteps({operation}: { operation: Operation }) {
    return roomy(useScreen()) ? <BuildTrack operation={operation}/> : <BuildBar operation={operation}/>
}

/**
 * How long it has been running, or took
 */
export function Elapsed({operation}: { operation: Operation }) {
    const {format} = useWords()
    const text: string = useClock((now: number) => format.exact((operation.endedAt ? Date.parse(operation.endedAt) : now) - Date.parse(operation.createdAt)))
    return <span className="num">{text}</span>
}

/**
 * The same steps as a list, with the time of each: where the labels of the line do not fit, and where somebody wants to know
 */
export function StepList({operation}: { operation: Operation }) {
    const {t, format} = useWords()
    const segments: Segment[] = segmentsOf(operation.steps)
    return (
        <ol className={s.list}>
            {segments.map((segment: Segment, i: number) => {
                const started: string | undefined = segment.steps.find((step) => step.startedAt)?.startedAt
                const ended: string | undefined = segment.steps.every((step) => step.endedAt || step.state === 'skipped') ? segment.steps.findLast((step) => step.endedAt)?.endedAt : undefined
                return (
                    <li key={`${segment.code}${i}`} data-state={segment.state} data-limit={segment.limit || undefined}>
                        <StatusMark mark={segment.state === 'done' ? 'ok' : segment.state === 'failed' ? 'failed' : segment.state === 'running' ? 'progress' : 'idle'} size={14} silent/>
                        <span>{segmentName(segment, t)}{segment.limit ? <em>{t.track.limit}</em> : null}</span>
                        {started ? <Took from={started} to={ended} format={format.exact}/> : null}
                    </li>
                )
            })}
        </ol>
    )
}

function Took({from, to, format}: { from: string, to: string | undefined, format: (ms: number) => string }) {
    const text: string = useClock((now: number) => format((to ? Date.parse(to) : now) - Date.parse(from)))
    return <span className={cx(s.took, 'num')}>{text}</span>
}
