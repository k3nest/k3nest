'use client'

import {useEffect, useState} from 'react'
import {Link} from '../lib/Link'
import type {Operation} from 'shared'
import type {Mark} from 'shared/health'
import {useOperations} from '../data/store'
import {now, useClock} from '../lib/clock'
import {cx} from '../lib/cx'
import {useWords} from '../i18n'
import {isOver, segmentsOf, slow, type Segment} from '../nodes/state'
import {StatusMark} from '../parts/StatusMark'
import {useDoing} from './Navigation'
import s from './Capsule.module.css'

function Time({operation}: { operation: Operation }) {
    const {format} = useWords()
    const text: string = useClock((now: number) => format.exact((operation.endedAt ? Date.parse(operation.endedAt) : now) - Date.parse(operation.createdAt)))
    return <span className={cx(s.time, 'num')}>{text}</span>
}

const STAYS: number = 4000

/**
 * The running operation, always in sight and never in the way. Closing the page does not stop it. A result stays for four
 * seconds, a failure until somebody has looked at it
 */
export function Capsule({form, solid}: { form: 'corner' | 'middle' | 'bar', solid: boolean }) {
    const {t} = useWords()
    const doing: (operation: Operation) => string = useDoing()
    const all: Operation[] = useOperations()
    //What was over before the page was opened is not news
    const [opened] = useState<number>(() => now('k3nest'))
    const [seen, setSeen] = useState<ReadonlySet<string>>(new Set())
    const open: Operation[] = all.filter((each: Operation) => !seen.has(each.id) && !(isOver(each) && Date.parse(each.endedAt ?? each.createdAt) < opened))
    const first: Operation | undefined = open.find((each: Operation) => each.state === 'failed') ?? open.find((each: Operation) => each.state === 'succeeded' || each.state === 'cancelled') ?? open[0]
    const passing: string | undefined = first && (first.state === 'succeeded' || first.state === 'cancelled') ? first.id : undefined
    useEffect(() => {
        if (!passing) return
        const timer = setTimeout(() => setSeen((before: ReadonlySet<string>) => new Set([...before, passing])), STAYS)
        return () => clearTimeout(timer)
    }, [passing])
    const there: boolean = !!first
    useEffect(() => {
        if (!there) return
        //What reaches down to the edge of the window ends above it
        document.documentElement.dataset.capsule = form
        return () => void delete document.documentElement.dataset.capsule
    }, [there, form])
    const late: boolean = useClock((now: number) => !!first && slow(first, now))
    if (!first) return null
    const mark: Mark = first.state === 'failed' ? 'failed' : first.state === 'waiting' || first.state === 'interrupted' || late ? 'warning' : first.state === 'succeeded' ? 'ok' : first.state === 'cancelled' ? 'idle' : 'progress'
    return (
        <Link href="/activity/" className={cx('glass', s.capsule)} data-form={form} data-solid={solid || undefined} aria-label={t.shell.operation}
            onClick={() => first.state === 'failed' && setSeen((before: ReadonlySet<string>) => new Set([...before, first.id]))}>
            <StatusMark mark={mark} size={16}/>
            <span className={s.words}><b>{first.node ?? ''}</b><span>{first.state === 'succeeded' ? t.operationDone[first.kind] : first.state === 'failed' ? t.operationFailed[first.kind] : late ? t.track.slow : doing(first)}</span></span>
            <span className={s.steps} aria-hidden>{segmentsOf(first.steps).map((segment: Segment, i: number) => <i key={i} data-state={segment.state}/>)}</span>
            <Time operation={first}/>
            {open.length > 1 ? <span className={cx(s.more, 'num')}>+{open.length - 1}</span> : null}
        </Link>
    )
}
