'use client'

import {useMemo, useState, type ReactNode} from 'react'
import {Link} from '../lib/Link'
import {ChevronDown, ChevronRight} from 'lucide-react'
import type {NodeView} from 'shared'
import {MARKS, type ClusterOverview, type KubeObject, type Mark, type NamespaceSummary, type Usage} from 'shared/health'
import {isDefaultClass} from '../create/claim'
import {KINDS, pathOfKind} from '../data/kinds'
import type {ListState} from '../data/list'
import {useList, useNodes, useNodeStates, useSnapshot, useWanted} from '../data/store'
import type {NodeLoad, Snapshot} from '../data/model'
import {cx} from '../lib/cx'
import {useClock} from '../lib/clock'
import {useScreen} from '../lib/size'
import {useWords, type Words} from '../i18n'
import {Bar} from '../nodes/NodeCard'
import {besideName, type NodeState} from '../nodes/state'
import {HealthLine} from '../parts/HealthLine'
import {StatusMark} from '../parts/StatusMark'
import {CLUSTER, hrefOf, nodeHref, overviewHref, type Place} from '../shell/nav'
import {usePlaces} from '../shell/places'
import {Band} from './Band'
import {Waiting} from './Empty'
import {Sentence, UsageLine} from './Header'
import s from './ClusterView.module.css'

const clusterOf = (snapshot: Snapshot): ClusterOverview | undefined => snapshot.cluster
const loadOf = (snapshot: Snapshot): Record<string, NodeLoad> => snapshot.load

function Changed({at}: { at: string }) {
    const {t, format} = useWords()
    const text: string = useClock((now: number) => now - Date.parse(at) < 86_400_000 ? t.namespaces.changed(format.ago(now - Date.parse(at))) : '')
    return <>{text}</>
}

/**
 * The workloads, and what runs beside them
 */
const runsIn = ({total, instances = 0}: NamespaceSummary): number => total + instances

function Line({one, name, onFold, open}: { one: NamespaceSummary, name?: ReactNode, onFold?: () => void, open?: boolean }) {
    const {t, format} = useWords()
    const body: ReactNode = (
        <>
            <StatusMark mark={one.mark} size={16} className={s.mark}/>
            <span className={s.name}>{name ?? one.name}</span>
            <span className={cx(s.total, 'num')}>{runsIn(one)}</span>
            <span className={s.health}>{runsIn(one) ? <HealthLine counts={one.counts} small/> : null}</span>
            <span className={s.state} data-needy={one.needy > 0 || undefined}>{one.needy ? t.overview.needyShort(one.needy) : !runsIn(one) ? t.namespaces.empty : one.counts.progress ? t.overview.moving(one.counts.progress) : t.mark.ok}</span>
            <span className={cx(s.usage, 'num')}>{one.usage ? format.cores(one.usage.cpu) : runsIn(one) ? '—' : ''}</span>
            <span className={cx(s.usage, 'num')}>{one.usage ? format.bytes(one.usage.memory) : runsIn(one) ? '—' : ''}</span>
            <span className={cx(s.changed, 'num')}>{one.changedAt ? <Changed at={one.changedAt}/> : null}</span>
            {onFold ? <ChevronDown className={s.chevron} data-open={open || undefined} size={16} aria-hidden/> : <ChevronRight className={s.chevron} size={16} aria-hidden/>}
        </>
    )
    return <li>{onFold ? <button type="button" className={s.line} aria-expanded={open} onClick={onFold}>{body}</button> : <Link className={s.line} href={overviewHref(one.name)}>{body}</Link>}</li>
}

/**
 * Several namespaces as if they were one, for the folded line of the system
 */
function together(all: NamespaceSummary[]): NamespaceSummary {
    const counts = Object.fromEntries(MARKS.map((mark: Mark) => [mark, all.reduce((sum: number, one: NamespaceSummary) => sum + one.counts[mark], 0)])) as Record<Mark, number>
    const usage: Usage | undefined = all.some((one: NamespaceSummary) => one.usage) ? {
        cpu: all.reduce((sum: number, one: NamespaceSummary) => sum + (one.usage?.cpu ?? 0), 0), memory: all.reduce((sum: number, one: NamespaceSummary) => sum + (one.usage?.memory ?? 0), 0)
    } : undefined
    return {
        name: '', system: true, total: all.reduce((sum: number, one: NamespaceSummary) => sum + runsIn(one), 0), counts, usage,
        mark: MARKS.find((mark: Mark) => all.some((one: NamespaceSummary) => one.mark === mark)) ?? 'ok', needy: all.reduce((sum: number, one: NamespaceSummary) => sum + one.needy, 0)
    }
}

/**
 * The machines, with what each one carries. They are known to k3nest itself, and stand here also while Kubernetes does not answer
 */
function Machines() {
    const words: Words = useWords()
    const {t, format} = words
    useWanted('nodes')
    const nodes: NodeView[] = useNodes()
    const states: Map<string, NodeState> = useNodeStates()
    const load: Record<string, NodeLoad> = useSnapshot(loadOf)
    const ready: number = nodes.filter((node: NodeView) => states.get(node.name)?.mark === 'ok').length
    return (
        <section className={s.part}>
            <h2><Link href="/nodes/">{t.place.nodes}</Link><span>{t.nodes.summary(ready, nodes.length)}</span></h2>
            <ul className={s.box}>
                {nodes.map((node: NodeView) => {
                    const state: NodeState = states.get(node.name)!
                    const {cpu, memory, pods} = load[node.name] ?? {}
                    const {machine} = node
                    return (
                        <li key={node.name}>
                            <Link href={nodeHref(node.name)} className={s.node}>
                                <span className={s.who}><StatusMark mark={state.mark} size={15} silent/><b>{node.name}</b><span>{node.kind === 'external' ? t.machine.externalKind : node.role}</span><em data-state={state.mark}>{state.reason ? words.reasons.text(besideName(state.reason), words) : t.node[state.word]}</em></span>
                                {machine ? (
                                    <>
                                        <Bar name={t.overview.cpu} used={cpu} of={machine.cpus} text={`${cpu === undefined ? '—' : cpu.toFixed(1)} / ${format.cores(machine.cpus)}`}/>
                                        <Bar name={t.overview.memory} used={memory} of={machine.memory * 2 ** 20} text={`${memory === undefined ? '—' : (memory / 2 ** 30).toFixed(1)} / ${format.bytes(machine.memory * 2 ** 20)}`}/>
                                    </>
                                ) : null}
                                <span className={cx(s.small, 'num')}>{[pods === undefined ? '' : t.nodes.pods(pods), node.kubernetes?.version, node.address].filter(Boolean).map((text) => <span key={text}>{text}</span>)}</span>
                            </Link>
                        </li>
                    )
                })}
            </ul>
        </section>
    )
}

/**
 * Where claims get their volumes from
 */
function Classes() {
    const {t} = useWords()
    const classes: ListState = useList({path: pathOfKind(KINDS.storageClasses)})
    const volumes: ListState = useList({path: pathOfKind(KINDS.volumes), table: true})
    if (!classes.items) return null
    return (
        <section className={s.part}>
            <h2><Link href="/volumes/">{t.place.volumes}</Link><span>{volumes.items ? t.cluster.volumes(volumes.items.length) : null}</span></h2>
            <ul className={s.box}>
                {classes.items.map((one: KubeObject) => <li key={one.metadata.name} className={s.storage}><b>{one.metadata.name}</b>{isDefaultClass(one) ? <span>{t.cluster.usual}</span> : null}<code>{one.provisioner}</code></li>)}
                {classes.items.length ? null : <li className={s.storage}>{t.claim.noClass}</li>}
            </ul>
        </section>
    )
}

/**
 * The cluster as a whole: whether anything is wrong at all, its machines, and the namespaces, each the way to its own overview.
 * What is in a namespace is shown there, and nowhere for all of them together
 */
export function ClusterView({newNamespace}: { newNamespace?: ReactNode }) {
    const {t} = useWords()
    useWanted('all')
    const cluster: ClusterOverview | undefined = useSnapshot(clusterOf)
    const {size, short} = useScreen()
    const narrow: boolean = size === 'compact' || short
    //Without a sidebar this page is also the way to what is behind it
    const alone: boolean = narrow || size === 'medium'
    const own: NamespaceSummary[] = useMemo(() => cluster?.namespaces.filter((one: NamespaceSummary) => !one.system) ?? [], [cluster])
    const system: NamespaceSummary[] = useMemo(() => cluster?.namespaces.filter((one: NamespaceSummary) => one.system) ?? [], [cluster])
    const whole: NamespaceSummary = together(system)
    const [wanted, setWanted] = useState<boolean>()
    const places: readonly Place[] = usePlaces(CLUSTER)
    //Folded, unless something is broken in there
    const open: boolean = wanted ?? whole.needy > 0
    const ways: ReactNode = alone ? <ul className={s.ways}>{places.slice(1).map((place: Place) => <li key={place.name}><Link href={hrefOf(place, undefined)}><place.icon size={18} strokeWidth={1.6} aria-hidden/><span>{t.place[place.name]}</span><ChevronRight size={16} aria-hidden/></Link></li>)}</ul> : null
    //Without the API there are still the machines
    if (!cluster) return <div className={s.page}>{ways}<div className={s.columns}><Waiting/><div className={s.side}><Machines/></div></div></div>
    //A sum of some of them would be no sum
    const usage: Usage | undefined = cluster.namespaces.every((one: NamespaceSummary) => one.usage || !runsIn(one)) ? together(cluster.namespaces).usage : undefined
    return (
        <div className={s.page}>
            <header className={s.top} data-narrow={narrow || undefined}>
                <div className={s.first}>
                    <Sentence total={cluster.total} needy={cluster.attention.length} counts={cluster.counts} short={narrow}/>
                    {usage && !narrow ? <UsageLine usage={usage}/> : null}
                </div>
                <HealthLine counts={cluster.counts}/>
            </header>
            <Band attention={cluster.attention} most={narrow ? 5 : 3}/>
            {ways}
            <div className={s.columns}>
                <div className={s.main}>
                    <section className={s.part}>
                        <h2>{t.namespaces.title}<span className="num">{cluster.namespaces.length}</span>{newNamespace}</h2>
                        <ul className={s.list} aria-label={t.namespaces.title}>
                            {own.map((one: NamespaceSummary) => <Line key={one.name} one={one}/>)}
                            {system.length ? <Line one={whole} name={t.namespaces.system(system.length)} open={open} onFold={() => setWanted(!open)}/> : null}
                            {open ? system.map((one: NamespaceSummary) => <Line key={one.name} one={one}/>) : null}
                        </ul>
                    </section>
                </div>
                <div className={s.side}><Machines/><Classes/></div>
            </div>
        </div>
    )
}
