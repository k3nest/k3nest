'use client'

import {useState, type ReactNode} from 'react'
import {Link} from '../lib/Link'
import {Activity} from 'lucide-react'
import type {Operation} from 'shared'
import type {Mark} from 'shared/health'
import {useOperations} from '../data/store'
import {cx} from '../lib/cx'
import {useScreen} from '../lib/size'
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

export const MARK_OF_OPERATION: Record<Operation['state'], Mark> = {queued: 'progress', running: 'progress', waiting: 'warning', interrupted: 'warning', cancelling: 'progress', succeeded: 'ok', failed: 'failed', cancelled: 'idle'}

/**
 * An operation as a line of a list, with its track while it runs and its steps on request. With onChoose they stand beside the
 * list instead, for the one that is chosen
 */
export function OperationLine({operation, chosen, onChoose}: { operation: Operation, chosen?: boolean, onChoose?: () => void }) {
    const words: Words = useWords()
    const {t, format, reasons} = words
    const [open, setOpen] = useState<boolean>(false)
    const [log, setLog] = useState<boolean>(false)
    const {by} = operation
    const over: boolean = isOver(operation)
    return (
        <li className={s.line} data-chosen={chosen || undefined} data-choice={!!onChoose || undefined}>
            <div className={s.head}>
                <StatusMark mark={isAsking(operation) && operation.state !== 'failed' ? 'warning' : MARK_OF_OPERATION[operation.state]} size={16}/>
                <span className={s.what}>{onChoose ? <button type="button" className={s.choose} aria-pressed={!!chosen} onClick={onChoose}>{t.operation[operation.kind]}</button> : <b>{t.operation[operation.kind]}</b>}{operation.node ? <Link href={nodeHref(operation.node)}>{operation.node}</Link> : null}</span>
                <span className={cx(s.who, 'num')}>{t.activity.by(by.kind === 'user' ? by.name : by.kind === 'command' ? t.activity.command : t.activity.supervisor)} · {format.moment(operation.createdAt)}</span>
            </div>
            {operation.error && over ? <p className={s.error}>{reasons.text(operation.error, words)}</p> : null}
            {over ? null : <BuildTrack operation={operation}/>}
            <div className={s.foot}>
                <span className="num"><Elapsed operation={operation}/></span>
                <Progress operation={operation}/>
                {onChoose ? null : <><Push small look="quiet" aria-expanded={open} onPress={() => setOpen(!open)}>{t.activity.steps}</Push><Push small look="quiet" aria-expanded={log} onPress={() => setLog(!log)}>{t.activity.log}</Push></>}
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
    const {size, short} = useScreen()
    //There is room for the steps and the log beside the list
    const two: boolean = (size === 'wide' || size === 'ultra') && !short && all.length > 0
    const [wanted, setWanted] = useState<string>()
    const chosen: Operation | undefined = two ? all.find(({id}: Operation) => id === wanted) ?? running[0] ?? past[0] : undefined
    const line = (each: Operation): ReactNode => <OperationLine key={each.id} operation={each} {...two ? {chosen: each.id === chosen?.id, onChoose: () => setWanted(each.id)} : {}}/>
    return (
        <Page name={t.place.activity}>
            <div className={s.page} data-two={two || undefined}>
                <div className={s.all}>
                    {running.length ? <><h2>{t.activity.running}</h2><ul className={s.list}>{running.map(line)}</ul></>
                        : two ? null : <EmptyState icon={Activity} title={t.activity.none}><p>{t.activity.noneText}</p></EmptyState>}
                    {past.length ? <><h2>{t.activity.past}</h2><ul className={s.list}>{past.map(line)}</ul></> : null}
                </div>
                {chosen ? (
                    <section className={s.detail} key={chosen.id} aria-label={t.operation[chosen.kind]}>
                        <h2>{t.operation[chosen.kind]}{chosen.node ? <Link href={nodeHref(chosen.node)}>{chosen.node}</Link> : null}</h2>
                        <div className={s.parts}>
                            <div><h3>{t.activity.steps}</h3><StepList operation={chosen}/></div>
                            <div><h3>{t.activity.log}</h3><OperationLog id={chosen.id} over={isOver(chosen)}/></div>
                        </div>
                    </section>
                ) : null}
            </div>
        </Page>
    )
}
