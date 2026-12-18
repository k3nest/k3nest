'use client'

import {Fragment, lazy, Suspense, useState, type ReactNode} from 'react'
import {useOutside} from '../api/session'
import {Link, useGo} from '../lib/Link'
import {ChevronLeft, Ellipsis, Plus, SearchX} from 'lucide-react'
import type {NodeView, Operation} from 'shared'
import {membersOf, type NamespaceOverview, type Running, type WorkloadGroup} from 'shared/health'
import {orders, useCanAdd, useKnown, useNodes, useNodeStates, useOperations, usePermission, useSnapshot, useWanted} from '../data/store'
import type {NodeLoad, Snapshot} from '../data/model'
import {setQuery, useNamespaceName, useQuery} from '../lib/address'
import {cx} from '../lib/cx'
import {useScreen} from '../lib/size'
import {useWords, type Words} from '../i18n'
import {addressesOf, type NodeAddress} from '../nodes/addresses'
import {useLanNetworks} from '../nodes/lan'
import {LanAddress} from '../nodes/LanAddress'
import {Duties} from '../nodes/Duties'
import {dutiesOfNode} from '../nodes/duty'
import {Failure, Progress, UsageBars, useNodeItems, type NodeProps} from '../nodes/NodeCard'
import {NodeMarksWindow} from '../nodes/NodeMarksWindow'
import {NodePods} from '../nodes/NodePods'
import {without} from '../structure/draft'
import {plan} from '../structure/plan'
import {Structure} from '../structure/Structure'
import {Decide} from '../nodes/Decide'
import {NodeOrder, type OneOrder} from '../nodes/NodeOrder'
import {isOver, stateOf, type NodeState} from '../nodes/state'
import {EmptyState} from '../overview/Empty'
import {Age} from '../parts/Age'
import {BuildTrack, Elapsed, StepList} from '../parts/BuildTrack'
import {Choice} from '../parts/Choice'
import {MenuPush, type Item} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {Tabs} from '../parts/Tabs'
import {Page} from '../shell/Page'
import {runningHref} from '../shell/nav'
import {TailnetPart} from '../tailnet/TailnetPart'
import {OperationLine} from './ActivityPage'
import {NodeHistory} from '../pod/PodHistory'
import s from './NodePages.module.css'

const NodeShell = lazy(() => import('../terminal/NodeTerminal').then(({NodeShell: view}) => ({default: view})))
const SerialLog = lazy(() => import('../terminal/NodeTerminal').then(({SerialLog: view}) => ({default: view})))

type NodesPart = 'list' | 'tailnet'

const NODE_PARTS: Record<NodesPart, 'nodeList' | 'tailnet'> = {list: 'nodeList', tailnet: 'tailnet'}

export function NodesPage() {
    const {t} = useWords()
    const {size, short} = useScreen()
    const addable: boolean = useCanAdd()
    //One part at a time: the sidebar names them, or the switch where there is no sidebar
    const outside: boolean = !!useOutside()
    const part: NodesPart = useQuery('part') === 'tailnet' && !outside ? 'tailnet' : 'list'
    return (
        <Page name={part === 'tailnet' ? t.sub.tailnet : t.sub.nodeList} actions={part === 'list' && size === 'compact' && !short && addable && !outside ? <IconPush icon={Plus} label={t.nodes.add} size={22} onPress={() => setQuery({add: '1'})}/> : null}>
            {outside ? null : <div data-in-menu className={s.parts}><Choice<NodesPart> label={t.place.nodes} value={part} onChange={(next: NodesPart) => setQuery({part: next === 'list' ? undefined : next})} options={(Object.keys(NODE_PARTS) as NodesPart[]).map((id: NodesPart) => ({id, text: t.sub[NODE_PARTS[id]]}))}/></div>}
            {part === 'tailnet' ? <TailnetPart/> : <Structure/>}
        </Page>
    )
}

const loadOf = (snapshot: Snapshot): Record<string, NodeLoad> => snapshot.load

function Carries({node}: { node: string }) {
    const {t} = useWords()
    const namespace: string | undefined = useNamespaceName()
    const overview: NamespaceOverview | undefined | null = useKnown(namespace ?? '')
    const here: Running[] = overview?.groups.flatMap((group: WorkloadGroup) => membersOf(group)).filter((one: Running) => one.nodes.includes(node)) ?? []
    if (!namespace || !here.length) return null
    return (
        <section className={s.box}>
            <h2>{t.nodes.carries}<span className="num">{namespace} · {here.length}</span></h2>
            <ul className={s.here}>{here.map((one: Running) => <li key={`${one.kind}/${one.name}`}><Link href={runningHref(one)}><StatusMark mark={one.mark} size={12}/>{one.name}{one.nodes.length === 1 && one.kind !== 'DaemonSet' ? <i title={t.lens.only(1)}/> : null}</Link></li>)}</ul>
        </section>
    )
}

/**
 * A node on a page of its own. Another node is another page, though the address is the same: no terminal of the first may stay
 */
export function NodePage() {
    const name: string = useQuery('name') ?? ''
    return <One key={name} name={name}/>
}

function One({name}: { name: string }) {
    const words: Words = useWords()
    const {t, format} = words
    const go = useGo()
    const node: NodeView | undefined = useNodes().find((each: NodeView) => each.name === name)
    const operations: Operation[] = useOperations().filter((each: Operation) => each.node === name)
    const states: Map<string, NodeState> = useNodeStates()
    useWanted('nodes')
    const load: NodeLoad | undefined = useSnapshot(loadOf)[name]
    //There is one way to remove a node: with whatever else changes in the cluster
    const remove = (one: NodeView): void => {
        plan.set(without(plan.get(), one.name))
        go('/nodes/')
    }
    const [ordering, setOrdering] = useState<OneOrder>()
    const [marking, setMarking] = useState<boolean>(false)
    const rebuild = (one: NodeView): void => setOrdering({what: 'rebuild', node: one})
    const [tab, setTab] = useState<string>('run')
    const {networks} = useLanNetworks()
    const there: boolean = !!orders().terminals
    const shells: boolean = usePermission('nodes.console') && there && node?.can.console.reason?.code !== 'E_OUTSIDE'
    //A machine of somebody has no serial line here
    const logs: boolean = usePermission('nodes.logs') && there && node?.kind !== 'external'
    const {size, short} = useScreen()
    const large: boolean = size === 'ultra' && !short
    const back: ReactNode = <Link href="/nodes/" className={cx('ctl', s.back)}><ChevronLeft size={18} aria-hidden/>{t.place.nodes}</Link>
    if (!node) return <Page back={back} name={name} title={null}><EmptyState icon={SearchX} title={t.nodes.gone}><p>{t.nodes.goneText}</p><Push onPress={() => go('/nodes/')}>{t.nodes.back}</Push></EmptyState></Page>
    const running: Operation | undefined = operations.find((each: Operation) => !isOver(each))
    const failed: Operation | undefined = node.installation === 'failed' && !running ? operations.find((each: Operation) => each.state === 'failed') : undefined
    const state: NodeState = states.get(node.name) ?? stateOf(node, running)
    const broken: boolean = node.installation === 'failed' && !running
    const history: ReactNode = operations.length ? <ul className={s.history}>{operations.map((each: Operation) => <OperationLine key={each.id} operation={each}/>)}</ul> : <p className={s.none}>{t.nodes.noHistory}</p>
    return (
        <Page back={back} name={name} title={null} actions={<Menu node={node} onRemove={remove} onRebuild={rebuild} onRecover={(one: NodeView) => setOrdering({what: 'recover', node: one})} onDrain={(one: NodeView) => setOrdering({what: 'drain', node: one})} onMarks={() => setMarking(true)}/>}>
            <div className={s.page}>
                <header className={s.head}>
                    <span className={s.name}><StatusMark mark={state.mark} size={22} silent/><h1>{node.name}</h1></span>
                    <span className={s.word} data-state={state.mark}>{t.node[state.word]}</span>
                    <Duties duties={dutiesOfNode(node)}/>
                    <span className={s.role}>{[t.nodes.roles[node.role], ...node.kind === 'external' ? [t.machine.externalKind] : []].join(' · ')}</span>
                </header>
                {state.reason ? <p className={s.said} data-state={state.mark}>{words.reasons.text(state.reason, words)}{state.since ? <> · <Age at={state.since}/></> : null}</p> : null}
                {broken ? <section className={s.box} data-state="failed"><Failure node={node} operation={failed} onRemove={remove} onRebuild={rebuild}/></section> : null}
                {running ? (
                    <section className={s.box}>
                        <h2>{t.operation[running.kind]}<span><Elapsed operation={running}/></span></h2>
                        <BuildTrack operation={running} bare/>
                        <StepList operation={running}/>
                        <p className={s.foot}><Progress operation={running}/></p>
                        <Decide operation={running}/>
                        {load?.lastLine && running.kind !== 'node.remove' ? <pre className={s.last}>{load.lastLine}</pre> : null}
                    </section>
                ) : null}
                <Tabs label={node.name} open={tab} onOpen={setTab} tabs={[
                    {id: 'run', text: t.workload.tab.run, body: (
                        <div className={s.now} data-three={large && operations.length > 0 || undefined}>
                            <div className={s.beside}>
                                <section className={s.box}>
                                    <h2>{t.nodes.machine}</h2>
                                    {node.machine ?? node.kubernetes?.capacity ? <div className={s.bars}><UsageBars node={node} load={load}/></div> : null}
                                    {node.kubernetes ? <NodeHistory node={node}/> : null}
                                    <dl className={s.facts}>
                                        {node.kind === 'vm' && (node.lan || networks) ? <><dt>{t.nodes.addresses.lan}</dt><dd><LanAddress node={node} networks={networks}/></dd></> : null}
                                        {addressesOf(node.kind === 'vm' ? {address: node.address} : node).map(({kind, value}: NodeAddress) => <Fragment key={kind}><dt>{t.nodes.addresses[kind]}</dt><dd><code>{value}</code></dd></Fragment>)}
                                        {node.external ? <>
                                            <dt>{t.machine.port}</dt><dd className="num">{node.external.port}</dd>
                                            <dt>{t.machine.system}</dt><dd>{node.external.os || '—'}</dd>
                                        </> : null}
                                        {node.machine ? <><dt>{t.nodes.disk}</dt><dd className="num">{node.machine.disk}</dd></> : null}
                                        <dt>{t.nodes.version}</dt><dd><code>{node.kubernetes?.version || '—'}</code></dd>
                                        <dt>{t.place.pods}</dt><dd className="num">{load?.pods ?? '—'}</dd>
                                    </dl>
                                </section>
                                <Carries node={node.name}/>
                            </div>
                            <section className={s.box} aria-label={t.nodes.podsHere}><h2>{t.nodes.podsHere}</h2><NodePods node={node.name}/></section>
                            {large && operations.length ? <section className={s.box}><h2>{t.place.activity}</h2>{history}</section> : null}
                        </div>
                    )},
                    ...shells ? [{id: 'terminal', text: t.workload.tab.terminal, stays: true as const, body: <Suspense fallback={null}><NodeShell node={node}/></Suspense>}] : [],
                    ...logs ? [{id: 'serial', text: t.terminal.serial, stays: true as const, body: <Suspense fallback={null}><SerialLog node={node.name}/></Suspense>}] : [],
                    {id: 'history', text: t.place.activity, body: history}
                ]}/>
            </div>
            <NodeOrder order={ordering} onClose={() => setOrdering(undefined)}/>
            {marking ? <NodeMarksWindow node={node} onClose={() => setMarking(false)}/> : null}
        </Page>
    )
}

function Menu(props: Pick<NodeProps, 'node' | 'onRemove' | 'onRebuild' | 'onRecover' | 'onDrain' | 'onMarks'>) {
    const {t} = useWords()
    const items: Item[] = useNodeItems(props)
    const label: string = t.action.moreOf(props.node.name)
    if (!items.length) return null
    return <MenuPush label={label} placement="bottom end" trigger={<IconPush icon={Ellipsis} label={label}/>} sections={[false, true].map((bad: boolean) => ({items: items.filter((item: Item) => !!item.bad === bad)})).filter((section) => section.items.length)}/>
}
