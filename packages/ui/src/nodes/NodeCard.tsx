'use client'

import {useEffect, useState, type ReactNode} from 'react'
import {Link} from '../lib/Link'
import {CirclePause, CirclePlay, Ellipsis, Hammer, LifeBuoy, LogOut, Power, Tags, Trash2} from 'lucide-react'
import {LEFT_OUT, type NodeRole, type NodeView, type Operation} from 'shared'
import type {KubeObject} from 'shared/health'
import type {NodeLoad} from '../data/model'
import {orders, usePermission, useReachable} from '../data/store'
import {cx} from '../lib/cx'
import {useWords, type Words} from '../i18n'
import {Age} from '../parts/Age'
import {BuildBar, Elapsed, segmentName} from '../parts/BuildTrack'
import {MenuPush, type Item} from '../parts/Float'
import {Fold} from '../parts/Fold'
import {IconPush, Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {nodeHref} from '../shell/nav'
import {gibibytesOf} from '../structure/draft'
import {saying, tell} from '../shell/notice'
import {addressesOf, type NodeAddress} from './addresses'
import {Decide} from './Decide'
import {Duties} from './Duties'
import {dutiesIn, dutiesOfNode} from './duty'
import {nodePath, NODES, withScheduling} from './marks'
import {besideName, isAsking, isOver, segmentsOf, type NodeState, type Segment} from './state'
import s from './NodeCard.module.css'

export interface NodeProps {
    node: NodeView
    state: NodeState
    operation: Operation | undefined
    load: NodeLoad | undefined
    onRemove: (node: NodeView) => void
    onRebuild: (node: NodeView) => void
    /**
     * The cluster goes on with this server alone
     */
    onRecover: (node: NodeView) => void
    /**
     * Its pods go to the other nodes
     */
    onDrain: (node: NodeView) => void
    /**
     * Its labels and taints
     */
    onMarks: (node: NodeView) => void
    leaving?: boolean
    /**
     * Just added by this person: it is shown where it is
     */
    fresh?: boolean
}

/**
 * What the page of the structure adds to a card
 */
export interface NodeCardProps extends NodeProps {
    /**
     * By which it is dragged
     */
    grip?: ReactNode
    menu?: ReactNode
    /**
     * What is planned for it, as a mark and in words
     */
    change?: string
    tag?: ReactNode
    planned?: string
    /**
     * The role it will have
     */
    becoming?: NodeRole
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
 * What a node has, and how much of it is used: of a virtual machine as it was made, of any other as its kubelet found it.
 * Nothing until that is known
 */
export function UsageBars({node: {machine, kubernetes}, load}: { node: NodeView, load: Pick<NodeLoad, 'cpu' | 'memory'> | undefined }) {
    const {t, format} = useWords()
    const size: { cpus: number, memory: number } | undefined = machine ?? kubernetes?.capacity
    if (!size) return null
    return (
        <>
            <Bar name={t.overview.cpu} used={load?.cpu} of={size.cpus} text={`${load?.cpu === undefined ? '—' : load.cpu.toFixed(1)} / ${format.cores(size.cpus)}`}/>
            <Bar name={t.overview.memory} used={load?.memory} of={size.memory * 2 ** 20} text={format.share(load?.memory, size.memory * 2 ** 20)}/>
        </>
    )
}

/**
 * What can be done with a node. What its state forbids is there, off, with the reason
 */
export function useNodeItems({node, onRemove, onRebuild, onRecover, onDrain, onMarks}: Pick<NodeProps, 'node' | 'onRemove' | 'onRebuild' | 'onRecover' | 'onDrain' | 'onMarks'>): Item[] {
    const words: Words = useWords()
    const {t, reasons} = words
    const reachable: boolean = useReachable('nodes')
    const [mayPower, mayRebuild, remove, mayChange]: boolean[] = [usePermission('nodes.power'), usePermission('nodes.rebuild'), usePermission('nodes.remove'), usePermission('nodes.change')]
    //Only while the cluster does not answer: it is of no use otherwise
    const recover: boolean = mayChange && node.role === 'server' && node.installation === 'installed' && !node.kubernetes
    //An external machine is neither started nor rebuilt, in no state
    const [power, rebuild]: boolean[] = [mayPower && node.kind === 'vm', mayRebuild && node.kind === 'vm']
    const why = (what: keyof NodeView['can']): string | undefined => {
        const {allowed, reason} = node.can[what]
        return allowed || !reason ? undefined : reasons.text(reason, words)
    }
    //A machine of a cluster that k3nest did not make: there is nothing to do with it here
    if (node.can.remove.reason?.code === 'E_OUTSIDE') return []
    //What is said to Kubernetes about the node itself: only while it answers, and not in the middle of something else
    const {manager, planDrain} = orders()
    const marks: boolean = mayChange && !!manager && node.installation === 'installed' && !!node.kubernetes?.version
    const open: boolean = !!node.kubernetes?.schedulable
    const schedule = (): void => {
        const read: Promise<KubeObject> = orders().read(nodePath(node.name))
        saying(read.then((object: KubeObject) => manager!.alter(NODES, object, withScheduling(object, !open))).then(() => tell(open ? t.nodes.closed(node.name) : t.nodes.opened(node.name))))
    }
    return [
        ...marks ? [{id: 'schedule', text: open ? t.nodes.close : t.nodes.open, icon: open ? CirclePause : CirclePlay, off: !reachable || !!node.operation, act: schedule}] : [],
        ...mayChange && planDrain ? [{id: 'drain', text: t.nodes.drain, icon: LogOut, off: !reachable || !node.can.drain.allowed, note: why('drain'), act: () => onDrain(node)}] : [],
        ...marks ? [{id: 'marks', text: t.nodes.marks, icon: Tags, off: !reachable || !!node.operation, act: () => onMarks(node)}] : [],
        ...power ? [{id: 'power', text: t.operation['node.start'], icon: Power, off: !reachable || !node.can.power.allowed, note: why('power'), act: () => saying(orders().startNode(node.name))}] : [],
        ...recover ? [{id: 'recover', text: t.nodes.recover, icon: LifeBuoy, off: !reachable || !node.can.recover.allowed, note: why('recover'), act: () => onRecover(node)}] : [],
        ...rebuild ? [{id: 'rebuild', text: t.nodes.rebuild, icon: Hammer, bad: true, off: !reachable || !node.can.rebuild.allowed, note: why('rebuild'), act: () => onRebuild(node)}] : [],
        ...remove ? [{id: 'remove', text: t.nodes.remove, icon: Trash2, bad: true, off: !reachable || !node.can.remove.allowed, note: why('remove'), act: () => onRemove(node)}] : []
    ]
}

/**
 * What became of a failed node: the reason, where it stopped, the log, and what one can do. Looking comes first, destroying
 * last and apart
 */
export function Failure({node, operation, onRemove, onRebuild}: Pick<NodeProps, 'node' | 'operation' | 'onRemove' | 'onRebuild'>) {
    const [mayRebuild, remove]: boolean[] = [usePermission('nodes.rebuild'), usePermission('nodes.remove')]
    const rebuild: boolean = mayRebuild && node.kind === 'vm'
    const words: Words = useWords()
    const {t, reasons, format} = words
    const at: Segment | undefined = operation && segmentsOf(operation.steps).find((segment: Segment) => segment.state === 'failed')
    const on: boolean = node.machine?.state === 'running'
    //Its installation has not failed: it belonged to the cluster once
    const out: boolean = node.failure?.code === LEFT_OUT
    const where: string[] = [
        ...out ? [] : [operation && t.nodes.started(format.moment(operation.createdAt)), at && t.nodes.stopped(segmentName(at, t))],
        node.kind === 'vm' && (on ? t.nodes.machineOn : out ? t.node.off : t.nodes.machineOff)
    ].filter((text): text is string => !!text)
    return (
        <div className={s.failure}>
            {operation && !out ? <BuildBar operation={operation}/> : null}
            <p className={s.why}>{node.failure ? reasons.text(node.failure, words) : t.node.failed}</p>
            {where.length ? <p className={s.where}>{where.join(' · ')}</p> : null}
            {node.failure?.raw && !out ? <Fold title={t.nodes.lastLines} quiet><pre>{node.failure.raw}</pre></Fold> : null}
            {out ? null : <p className={s.where}>{t.nodes.noRetry}</p>}
            <div className={s.choices}>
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
export function NodeCard(props: NodeCardProps): ReactNode {
    const {node, state, operation, load, leaving, fresh, grip, menu, change, tag, planned, becoming} = props
    const words: Words = useWords()
    const {t, format} = words
    const running: Operation | undefined = operation && isOver(operation) ? undefined : operation
    const arrived: Operation | undefined = useArrived(node, running)
    const failed: boolean = state.word === 'leftOut' || state.word === 'failed' || state.word === 'unfinished' || state.word === 'failedButReady'
    const machine = node.machine
    return (
        <div className={s.card} data-change={change} data-state={state.mark} data-failed={failed || undefined} data-leaving={leaving || undefined} data-fresh={fresh || undefined} data-arrived={!!arrived || undefined} data-outside={node.kind === 'external' || undefined} id={node.name}>
            <header>
                {grip}
                <StatusMark mark={state.mark} size={17} silent/>
                <h3><Link href={nodeHref(node.name)} draggable={false}>{node.name}</Link></h3>
                {tag}
                {tag && state.mark === 'ok' ? null : <span className={s.word} data-state={state.mark}>{t.node[state.word]}</span>}
                <span className={s.role}>{node.kind === 'external' ? t.machine.externalKind : t.machine.vm}</span>
                {menu}
            </header>
            {failed ? <Failure {...props} operation={operation}/> : running || arrived ? (
                <div className={s.work}>
                    <BuildBar operation={(running ?? arrived)!} closed={!running}>
                        {running ? <><Progress operation={running}/><Elapsed operation={running}/></> : <span>{t.operationDone[arrived!.kind]}</span>}
                    </BuildBar>
                    {running ? <Decide operation={running}/> : null}
                    {running && !isAsking(running) && running.kind !== 'node.remove' && load?.lastLine ? <p className={s.line} title={t.nodes.lastLine}>{load.lastLine}</p> : <p className={s.line}/>}
                </div>
            ) : (
                <div className={s.facts}>
                    {state.reason ? <p className={s.said} data-state={state.mark}>{words.reasons.text(besideName(state.reason), words)}{state.since ? <Age at={state.since}/> : null}</p> : null}
                    <Duties duties={becoming ? dutiesIn(node, becoming) : dutiesOfNode(node)}/>
                    <UsageBars node={node} load={load}/>
                    {planned ? <p className={cx(s.planned, 'num')}>{t.structure.becomes(planned)}</p> : null}
                    <p className={cx(s.small, 'num')}><span>{load?.pods === undefined ? '—' : t.nodes.pods(load.pods)}</span>{machine ? <span>{t.nodes.disk} {gibibytesOf(machine.disk)} GiB</span> : node.external ? <span>{node.external.os}</span> : null}</p>
                    <p className={cx(s.small, s.addresses)}>{addressesOf(node).map(({kind, value}: NodeAddress) => <span key={kind} title={value}>{t.nodes.addresses[kind]} <code>{value}</code></span>)}</p>
                </div>
            )}
        </div>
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
