'use client'

import {useCallback, useEffect, useRef, useState} from 'react'
import {Link} from '../lib/Link'
import {ChevronRight, Plus, Server} from 'lucide-react'
import type {NodeView, Operation} from 'shared'
import {MARKS, type Mark} from 'shared/health'
import {useCanAdd, useNodes, useNodeStates, useOperations, useReachable, useSnapshot, useWanted} from '../data/store'
import type {NodeLoad, Snapshot} from '../data/model'
import {setQuery, useQuery} from '../lib/address'
import {useScreen} from '../lib/size'
import {cx} from '../lib/cx'
import {useWords} from '../i18n'
import {BuildTrack, Elapsed, segmentName} from '../parts/BuildTrack'
import {EmptyState} from '../overview/Empty'
import {Choice} from '../parts/Choice'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {NestStrip} from '../shell/NestStrip'
import {nodeHref} from '../shell/nav'
import {OperationLine} from '../views/ActivityPage'
import {AddNodes} from './AddNodes'
import {NodeCard, type NodeProps} from './NodeCard'
import {TakeNode} from './TakeNode'
import {segmentsOf, stateOf, type NodeState, type Segment} from './state'
import s from './Nodes.module.css'

/**
 * So many operations stand beside the nodes
 */
const RECORD: number = 8

const loadOf = (snapshot: Snapshot): Record<string, NodeLoad> => snapshot.load

/**
 * The nodes, and for a moment the ones that have just gone, so that their card can close
 */
function useLingering(nodes: NodeView[]): { node: NodeView, leaving: boolean }[] {
    const [state, setState] = useState<{ nodes: NodeView[], gone: NodeView[] }>({nodes, gone: []})
    if (state.nodes !== nodes) {
        const gone: NodeView[] = state.nodes.filter((node: NodeView) => !nodes.some((each: NodeView) => each.name === node.name))
        setState({nodes, gone: gone.length ? [...state.gone, ...gone] : state.gone})
    }
    useEffect(() => {
        if (!state.gone.length) return
        const timer = setTimeout(() => setState((before) => ({...before, gone: []})), 320)
        return () => clearTimeout(timer)
    }, [state.gone])
    const all = [...nodes.map((node: NodeView) => ({node, leaving: false})), ...state.gone.filter((node: NodeView) => !nodes.some((each: NodeView) => each.name === node.name)).map((node: NodeView) => ({node, leaving: true}))]
    return all.toSorted((one, other) => one.node.name.localeCompare(other.node.name, undefined, {numeric: true}))
}

/**
 * A node as a line of a list, for a phone
 */
function NodeRow({node, state, operation, load}: NodeProps) {
    const {t, format} = useWords()
    const running: Operation | undefined = operation?.state === 'failed' ? undefined : operation
    const segments: Segment[] = running ? segmentsOf(running.steps) : []
    const at: number = segments.findIndex((segment: Segment) => segment.state === 'running')
    return (
        <li className={s.row}>
            <Link href={nodeHref(node.name)}>
                <StatusMark mark={state.mark} size={17} silent/>
                <span className={s.main}>
                    <span className={s.top}><b>{node.name}</b><span className={s.role}>{node.kind === 'external' ? t.machine.externalKind : node.role}</span></span>
                    {running ? (
                        <>
                            <span className={cx(s.sub, 'num')}>{at >= 0 ? t.track.step(at + 1, segments.length, segmentName(segments[at], t)) : t.operationState[running.state]}<Elapsed operation={{...running, steps: []}}/></span>
                            <BuildTrack operation={running} bare/>
                        </>
                    ) : state.mark === 'ok' ? (
                        <>
                            {node.machine ? <span className={s.thin}>{[['cpu', load?.cpu, node.machine.cpus], ['memory', load?.memory, node.machine.memory * 2 ** 20]].map(([name, used, of]) => <i key={name as string}><i style={{width: `${Math.min(100, 100 * Number(used ?? 0) / Number(of))}%`}}/></i>)}</span> : null}
                            <span className={cx(s.sub, 'num')}><span>{t.overview.cpu} {load?.cpu === undefined ? '—' : format.cores(load.cpu)}</span><span>{t.overview.memory} {load?.memory === undefined ? '—' : format.bytes(load.memory)}</span></span>
                        </>
                    ) : <span className={s.sub} data-state={state.mark}>{t.node[state.word]}</span>}
                </span>
                <ChevronRight size={16} aria-hidden/>
            </Link>
        </li>
    )
}

function NodeTable({all}: { all: NodeProps[] }) {
    const {t, format} = useWords()
    return (
        <div className={s.frame}>
            <table className={s.table}>
                <thead><tr><th>{t.nodes.name}</th><th>{t.nodes.state}</th><th>{t.nodes.role}</th><th className={s.right}>{t.overview.cpu}</th><th className={s.right}>{t.overview.memory}</th><th className={s.right}>{t.place.pods}</th><th className={s.right}>{t.nodes.disk}</th><th>{t.nodes.address}</th><th>{t.nodes.version}</th></tr></thead>
                <tbody className="num">
                    {all.map(({node, state, operation, load}: NodeProps) => {
                        const running: Operation | undefined = operation?.state === 'failed' ? undefined : operation
                        return (
                            <tr key={node.name}>
                                <th scope="row"><StatusMark mark={state.mark} size={14}/><Link href={nodeHref(node.name)}>{node.name}</Link></th>
                                <td data-state={state.mark}>{running ? <span className={s.inline}><BuildTrack operation={running} bare/><Elapsed operation={{...running, steps: []}}/></span> : t.node[state.word]}</td>
                                <td>{node.kind === 'external' ? t.machine.externalKind : node.role}</td>
                                <td className={s.right}>{load?.cpu === undefined ? '—' : load.cpu.toFixed(1)}{node.machine ? ` / ${node.machine.cpus}` : ''}</td>
                                <td className={s.right}>{load?.memory === undefined ? '—' : format.bytes(load.memory)}{node.machine ? ` / ${format.bytes(node.machine.memory * 2 ** 20)}` : ''}</td>
                                <td className={s.right}>{load?.pods ?? '—'}</td>
                                <td className={s.right}>{node.machine?.disk ?? '—'}</td>
                                <td className="mono">{node.address}</td>
                                <td className="mono">{node.kubernetes?.version || '—'}</td>
                            </tr>
                        )
                    })}
                </tbody>
            </table>
        </div>
    )
}

/**
 * The machines this container runs, and later those it only looks after. Adding and removing starts here
 */
export function Nodes() {
    const {t} = useWords()
    const {size, short} = useScreen()
    const reachable: boolean = useReachable('nodes')
    const nodes: NodeView[] = useNodes()
    const operations: Operation[] = useOperations()
    const states: Map<string, NodeState> = useNodeStates()
    useWanted('nodes')
    const load: Record<string, NodeLoad> = useSnapshot(loadOf)
    const addable: boolean = useCanAdd()
    const adding: boolean = useQuery('add') === '1'
    const [form, setForm] = useState<'cards' | 'rows'>('cards')
    const [removing, setRemoving] = useState<NodeView>()
    const [rebuilding, setRebuilding] = useState<NodeView>()
    const all = useLingering(nodes)
    const narrow: boolean = size === 'compact' && !short
    const large: boolean = size === 'ultra' && !short
    const before = useRef<Set<string>>(undefined)
    if (nodes.length) before.current ??= new Set(nodes.map((node: NodeView) => node.name))
    const open = useCallback((next: boolean) => setQuery({add: next ? '1' : undefined}), [])
    const ready: number = nodes.filter((node: NodeView) => node.installation === 'installed' && node.kubernetes?.ready).length
    const props: NodeProps[] = all.map(({node, leaving}) => ({
        node, leaving, state: states.get(node.name) ?? stateOf(node, undefined), load: load[node.name], onRemove: setRemoving, onRebuild: setRebuilding, fresh: !!before.current && !before.current.has(node.name),
        operation: operations.find((each: Operation) => each.id === node.operation) ?? (node.installation === 'failed' ? operations.find((each: Operation) => each.node === node.name && each.state === 'failed') : undefined)
    }))
    const marks: Mark[] = [...states.values()].map((state: NodeState) => state.mark)
    const worst: Mark = MARKS.find((mark: Mark) => marks.includes(mark)) ?? 'ok'
    if (!nodes.length) return <EmptyState icon={Server} title={t.nodes.unknown}><p>{t.nodes.unknownText}</p></EmptyState>
    return (
        <div className={s.page}>
            <header className={s.header}>
                <p className={s.sentence} role="status"><StatusMark mark={worst} size={16} silent/>{t.nodes.summary(ready, nodes.length)}</p>
                {narrow ? null : <Choice label={t.nodes.state} value={form} onChange={setForm} options={[{id: 'cards', text: t.nodes.cards}, {id: 'rows', text: t.nodes.rows}]}/>}
                {narrow || !addable ? null : <Push look="main" icon={Plus} isDisabled={!reachable} onPress={() => open(true)}>{t.nodes.add}</Push>}
            </header>
            {narrow ? <NestStrip form="page"/> : null}
            {narrow ? <ul className={s.rows}>{props.map((each: NodeProps) => <NodeRow key={each.node.name} {...each}/>)}</ul>
                : form === 'cards' ? <ul className={s.cards}>{props.map((each: NodeProps) => <NodeCard key={each.node.name} {...each}/>)}</ul>
                    : <NodeTable all={props}/>}
            {large && operations.length ? (
                <section className={s.record}>
                    <h2>{t.place.activity}<Link href="/activity/">{t.nodes.allHistory}</Link></h2>
                    <ul>{operations.toSorted((one: Operation, other: Operation) => other.createdAt.localeCompare(one.createdAt)).slice(0, RECORD).map((each: Operation) => <OperationLine key={each.id} operation={each}/>)}</ul>
                </section>
            ) : null}
            <AddNodes open={adding && addable} onClose={(added: boolean) => {
                open(false)
                //The sheet closes into the new card
                if (added) setTimeout(() => document.querySelector('[data-fresh]')?.scrollIntoView({block: 'nearest', behavior: 'smooth'}), 60)
            }}/>
            <TakeNode kind="node.remove" node={removing} onClose={() => setRemoving(undefined)}/>
            <TakeNode kind="node.rebuild" node={rebuilding} onClose={() => setRebuilding(undefined)}/>
        </div>
    )
}
