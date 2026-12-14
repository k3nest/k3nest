'use client'

import {useEffect, useState, type ReactNode} from 'react'
import {Link} from '../lib/Link'
import {Ellipsis, Pause, Power, Terminal, Trash2, Hammer, SquareTerminal} from 'lucide-react'
import type {NodeView, Operation} from 'shared'
import type {NodeLoad} from '../data/model'
import {orders, usePermission, useReachable} from '../data/store'
import {cx} from '../lib/cx'
import {useWords, type Words} from '../i18n'
import {Age} from '../parts/Age'
import {BuildTrack, Elapsed, segmentName} from '../parts/BuildTrack'
import {MenuPush, type Item} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {nodeHref} from '../shell/nav'
import {saying} from '../shell/notice'
import {Decide} from './Decide'
import {besideName, isAsking, isOver, segmentsOf, type NodeState, type Segment} from './state'
import s from './NodeCard.module.css'

export interface NodeProps {
    node: NodeView
    state: NodeState
    operation: Operation | undefined
    load: NodeLoad | undefined
    onRemove: (node: NodeView) => void
    onRebuild: (node: NodeView) => void
    leaving?: boolean
    /**
     * Just added by this person: it is shown where it is
     */
    fresh?: boolean
}

export function Bar({name, used, of, text}: { name: string, used: number | undefined, of: number, text: string }) {
    const share: number = used === undefined ? 0 : used / of
    return (
        <div className={s.bar}>
            <span>{name}</span>
            <i data-full={share > .9 || undefined}><i style={{width: `${Math.min(100, share * 100)}%`}}/></i>
            <span className="num">{text}</span>
        </div>
    )
}

/**
 * What can be done with a node. What its state forbids is there, off, with the reason
 */
export function useNodeItems({node, onRemove, onRebuild}: Pick<NodeProps, 'node' | 'onRemove' | 'onRebuild'>): Item[] {
    const words: Words = useWords()
    const {t, reasons} = words
    const reachable: boolean = useReachable('nodes')
    const [power, rebuild, remove]: boolean[] = [usePermission('nodes.power'), usePermission('nodes.rebuild'), usePermission('nodes.remove')]
    const why = (what: keyof NodeView['can']): string | undefined => {
        const {allowed, reason} = node.can[what]
        return allowed || !reason ? undefined : reasons.text(reason, words)
    }
    return [
        {id: 'console', text: t.nodes.console, icon: SquareTerminal, off: !node.can.console.allowed, note: why('console')},
        ...power ? [{id: 'power', text: t.operation['node.start'], icon: Power, off: !reachable || !node.can.power.allowed, note: why('power'), act: () => saying(orders().startNode(node.name))}] : [],
        {id: 'drain', text: t.nodes.drain, icon: Pause, off: !node.can.drain.allowed, note: why('drain')},
        ...rebuild ? [{id: 'rebuild', text: t.nodes.rebuild, icon: Hammer, bad: true, off: !reachable || !node.can.rebuild.allowed, note: why('rebuild'), act: () => onRebuild(node)}] : [],
        ...remove ? [{id: 'remove', text: t.nodes.remove, icon: Trash2, bad: true, off: !reachable || !node.can.remove.allowed, note: why('remove'), act: () => onRemove(node)}] : []
    ]
}

/**
 * What became of a failed node: the reason, where it stopped, the log, and what one can do. Looking comes first, destroying
 * last and apart
 */
export function Failure({node, operation, onRemove, onRebuild}: Pick<NodeProps, 'node' | 'operation' | 'onRemove' | 'onRebuild'>) {
    const [rebuild, remove]: boolean[] = [usePermission('nodes.rebuild'), usePermission('nodes.remove')]
    const words: Words = useWords()
    const {t, reasons, format} = words
    const at: Segment | undefined = operation && segmentsOf(operation.steps).find((segment: Segment) => segment.state === 'failed')
    const on: boolean = node.machine?.state === 'running'
    return (
        <div className={s.failure}>
            {operation ? <BuildTrack operation={operation}/> : null}
            <p className={s.why}>{node.failure ? reasons.text(node.failure, words) : t.node.failed}</p>
            <p className={s.where}>{[operation && t.nodes.started(format.moment(operation.createdAt)), at && t.nodes.stopped(segmentName(at, t)), on ? t.nodes.machineOn : t.nodes.machineOff].filter(Boolean).join(' · ')}</p>
            {node.failure?.raw ? <details><summary>{t.nodes.lastLines}</summary><pre>{node.failure.raw}</pre></details> : null}
            <p className={s.where}>{t.nodes.noRetry}</p>
            <div className={s.choices}>
                <Push icon={SquareTerminal} isDisabled>{t.nodes.console}</Push>
                {on ? <Push icon={Terminal} isDisabled>{t.nodes.terminal}</Push> : null}
                <span className={s.soon}>{t.later.short}</span>
                <span className={s.destroy}>
                    {rebuild ? <Push look="bad" isDisabled={!node.can.rebuild.allowed} onPress={() => onRebuild(node)}>{t.nodes.rebuild}</Push> : null}
                    {remove ? <Push look="bad" isDisabled={!node.can.remove.allowed} onPress={() => onRemove(node)}>{t.nodes.remove}</Push> : null}
                </span>
            </div>
        </div>
    )
}

/**
 * Whether a node has become ready while one looked: its track closes, once. Never again when the page is loaded anew
 */
function useArrived(node: NodeView, operation: Operation | undefined): Operation | undefined {
    const [last, setLast] = useState<Operation | undefined>(operation)
    const [arrived, setArrived] = useState<Operation>()
    if (operation && operation !== last) setLast(operation)
    if (!operation && last) {
        setLast(undefined)
        if (node.installation === 'installed' && node.kubernetes?.ready && last.kind !== 'node.remove') setArrived(last)
    }
    useEffect(() => {
        if (!arrived) return
        const timer = setTimeout(() => setArrived(undefined), 2200)
        return () => clearTimeout(timer)
    }, [arrived])
    return arrived && {...arrived, steps: arrived.steps.map((step) => ({...step, state: 'done'}))}
}

/**
 * One node: both halves of it, the machine of the container and the node of the cluster
 */
export function NodeCard(props: NodeProps): ReactNode {
    const {node, state, operation, load, leaving, fresh} = props
    const words: Words = useWords()
    const {t, format} = words
    const running: Operation | undefined = operation && isOver(operation) ? undefined : operation
    const arrived: Operation | undefined = useArrived(node, running)
    const items: Item[] = useNodeItems(props)
    const failed: boolean = state.word === 'failed' || state.word === 'unfinished' || state.word === 'failedButReady'
    const machine = node.machine
    return (
        <li className={s.card} data-state={state.mark} data-failed={failed || undefined} data-leaving={leaving || undefined} data-fresh={fresh || undefined} data-arrived={!!arrived || undefined} data-outside={node.kind === 'external' || undefined} id={node.name}>
            <header>
                <StatusMark mark={state.mark} size={17} silent/>
                <h3><Link href={nodeHref(node.name)}>{node.name}</Link></h3>
                <span className={s.word} data-state={state.mark}>{t.node[state.word]}</span>
                <span className={s.role}>{node.role}</span>
                <MenuPush label={t.action.moreOf(node.name)} placement="bottom end" trigger={<IconPush icon={Ellipsis} label={t.action.moreOf(node.name)} className={s.menu}/>}
                    sections={[false, true].map((bad: boolean) => ({items: items.filter((item: Item) => !!item.bad === bad)})).filter((section) => section.items.length)}/>
            </header>
            {failed ? <Failure {...props} operation={operation}/> : running || arrived ? (
                <div className={s.work}>
                    <BuildTrack operation={(running ?? arrived)!} closed={!running}/>
                    <p className={s.times}>{running ? <Elapsed operation={running}/> : <span>{t.operationDone[arrived!.kind]}</span>}
                        {running ? <Progress operation={running}/> : null}
                    </p>
                    {running ? <Decide operation={running}/> : null}
                    {running && !isAsking(running) && running.kind !== 'node.remove' && load?.lastLine ? <p className={s.line} title={t.nodes.lastLine}>{load.lastLine}</p> : <p className={s.line}/>}
                </div>
            ) : (
                <div className={s.facts}>
                    {state.reason ? <p className={s.said} data-state={state.mark}>{words.reasons.text(besideName(state.reason), words)}{state.since ? <Age at={state.since}/> : null}</p> : null}
                    {machine ? (
                        <>
                            <Bar name={t.overview.cpu} used={load?.cpu} of={machine.cpus} text={load?.cpu === undefined ? `— / ${machine.cpus}` : `${load.cpu.toFixed(1)} / ${format.cores(machine.cpus)}`}/>
                            <Bar name={t.overview.memory} used={load?.memory} of={machine.memory * 2 ** 20} text={`${load?.memory === undefined ? '—' : (load.memory / 2 ** 30).toFixed(1)} / ${format.bytes(machine.memory * 2 ** 20)}`}/>
                        </>
                    ) : null}
                    <p className={cx(s.small, 'num')}><span>{load?.pods === undefined ? '—' : t.nodes.pods(load.pods)}</span><span>{t.nodes.disk} {machine?.disk}</span><code>{node.address}</code></p>
                </div>
            )}
        </li>
    )
}

/**
 * How much of the running step is done, where that is known
 */
export function Progress({operation}: { operation: Operation }) {
    const {t, format} = useWords()
    const progress = operation.steps.find((step) => step.state === 'running')?.progress
    if (!progress?.total) return null
    return <span className={cx(s.progress, 'num')}>{progress.unit === 'bytes' ? `${format.bytes(progress.done)} / ${format.bytes(progress.total)}` : `${progress.done} / ${t.nodes.pods(progress.total)}`}</span>
}
