'use client'

import {useState} from 'react'
import {Link} from '../lib/Link'
import {Activity} from 'lucide-react'
import type {Operation} from 'shared'
import type {Mark} from 'shared/health'
import {useOperations} from '../data/store'
import {cx} from '../lib/cx'
import {useWords, type Words} from '../i18n'
import {Decide} from '../nodes/Decide'
import {OperationLog} from '../nodes/OperationLog'
import {isAsking, isOver} from '../nodes/state'
import {Progress} from '../nodes/NodeCard'
import {EmptyState} from '../overview/Empty'
import {BuildTrack, Elapsed, StepList} from '../parts/BuildTrack'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {nodeHref} from '../shell/nav'
import {Page} from '../shell/Page'
import s from './ActivityPage.module.css'

const MARKS: Record<Operation['state'], Mark> = {queued: 'progress', running: 'progress', waiting: 'warning', interrupted: 'warning', cancelling: 'progress', succeeded: 'ok', failed: 'failed', cancelled: 'idle'}

/**
 * An operation as a line of a list, with its track while it runs and its steps on request
 */
export function OperationLine({operation}: { operation: Operation }) {
    const words: Words = useWords()
    const {t, format, reasons} = words
    const [open, setOpen] = useState<boolean>(false)
    const [log, setLog] = useState<boolean>(false)
    const {by} = operation
    const over: boolean = isOver(operation)
    return (
        <li className={s.line}>
            <div className={s.head}>
                <StatusMark mark={isAsking(operation) && operation.state !== 'failed' ? 'warning' : MARKS[operation.state]} size={16}/>
                <span className={s.what}><b>{t.operation[operation.kind]}</b>{operation.node ? <Link href={nodeHref(operation.node)}>{operation.node}</Link> : null}</span>
                <span className={cx(s.who, 'num')}>{t.activity.by(by.kind === 'user' ? by.name : by.kind === 'command' ? t.activity.command : t.activity.supervisor)} · {format.moment(operation.createdAt)}</span>
            </div>
            {operation.error && over ? <p className={s.error}>{reasons.text(operation.error, words)}</p> : null}
            {over ? null : <BuildTrack operation={operation}/>}
            <div className={s.foot}>
                <span className="num"><Elapsed operation={operation}/></span>
                <Progress operation={operation}/>
                <Push small look="quiet" aria-expanded={open} onPress={() => setOpen(!open)}>{t.activity.steps}</Push>
                <Push small look="quiet" aria-expanded={log} onPress={() => setLog(!log)}>{t.activity.log}</Push>
            </div>
            <Decide operation={operation}/>
            {open ? <StepList operation={operation}/> : null}
            {log ? <OperationLog id={operation.id} over={over}/> : null}
        </li>
    )
}

/**
 * What takes a while: what runs, and what has been done, as a record
 */
export function ActivityPage() {
    const {t} = useWords()
    const all: Operation[] = useOperations()
    const running: Operation[] = all.filter((each: Operation) => !isOver(each))
    const past: Operation[] = all.filter(isOver).toSorted((one: Operation, other: Operation) => other.createdAt.localeCompare(one.createdAt))
    return (
        <Page name={t.place.activity}>
            <div className={s.page}>
                {running.length ? <><h2>{t.activity.running}</h2><ul className={s.list}>{running.map((each: Operation) => <OperationLine key={each.id} operation={each}/>)}</ul></>
                    : <EmptyState icon={Activity} title={t.activity.none}><p>{t.activity.noneText}</p></EmptyState>}
                {past.length ? <><h2>{t.activity.past}</h2><ul className={s.list}>{past.map((each: Operation) => <OperationLine key={each.id} operation={each}/>)}</ul></> : null}
            </div>
        </Page>
    )
}
