'use client'

import {useMemo, type ReactNode} from 'react'
import {ChevronRight} from 'lucide-react'
import type {NodeView} from 'shared'
import type {Attention, ClusterOverview} from 'shared/health'
import {useNodes, useNodeStates, useSnapshot, useWanted} from '../data/store'
import type {NodeLoad, Snapshot} from '../data/model'
import {cx} from '../lib/cx'
import {Link} from '../lib/Link'
import {useScreen} from '../lib/size'
import {useWords, type Words} from '../i18n'
import {addressesOf, type NodeAddress} from '../nodes/addresses'
import {Duties} from '../nodes/Duties'
import {dutiesOfNode} from '../nodes/duty'
import {UsageBars} from '../nodes/NodeCard'
import {besideName, type NodeState} from '../nodes/state'
import {HealthLine} from '../parts/HealthLine'
import {StatusMark} from '../parts/StatusMark'
import {CLUSTER, hrefOf, nodeHref, type Place} from '../shell/nav'
import {usePlaces} from '../shell/places'
import {Band} from './Band'
import {brokenNodes, isReady, versionsOf} from './cluster'
import {ClusterInfo, LatestOperations, LatestWarnings} from './ClusterInfo'
import {Waiting} from './Empty'
import {Figures} from './Figures'
import {Sentence} from './Header'
import {NamespaceCards} from './NamespaceCards'
import s from './ClusterView.module.css'

const clusterOf = (snapshot: Snapshot): ClusterOverview | undefined => snapshot.cluster
const loadOf = (snapshot: Snapshot): Record<string, NodeLoad> => snapshot.load

/**
 * The machines, with what each one carries. They are known to k3nest itself, and stand here also while Kubernetes does not answer
 */
function Machines() {
    const words: Words = useWords()
    const {t, reasons} = words
    useWanted('nodes')
    const nodes: NodeView[] = useNodes()
    const states: Map<string, NodeState> = useNodeStates()
    const load: Record<string, NodeLoad> = useSnapshot(loadOf)
    //The version is said once for all of them, unless they differ
    const mixed: boolean = versionsOf(nodes).length > 1
    return (
        <section className={s.part}>
            <h2><Link href="/nodes/">{t.place.nodes}</Link></h2>
            <ul className={s.box}>
                {nodes.map((node: NodeView) => {
                    const state: NodeState = states.get(node.name)!
                    const {pods, cpu} = load[node.name] ?? {}
                    const why: string | undefined = state.reason ? reasons.text(besideName(state.reason), words) : state.mark === 'failed' && node.failure ? reasons.text(node.failure, words) : undefined
                    return (
                        <li key={node.name}>
                            <Link href={nodeHref(node.name)} className={s.node}>
                                <span className={s.who}><StatusMark mark={state.mark} size={15} silent/><b>{node.name}</b>{node.kind === 'external' ? <span>{t.machine.externalKind}</span> : null}<em data-state={state.mark}>{t.node[state.word]}</em></span>
                                <Duties duties={dutiesOfNode(node)}/>
                                {why ? <span className={s.why}>{why}</span> : null}
                                {/* Empty bars would look like a node with nothing to do */}
                                {isReady(node) || cpu !== undefined ? <UsageBars node={node} load={load[node.name]}/> : null}
                                <span className={cx(s.small, 'num')}>{[pods === undefined ? '' : t.nodes.pods(pods), mixed ? node.kubernetes?.version : '', ...addressesOf(node).map(({kind, value}: NodeAddress) => `${t.nodes.addresses[kind]} ${value}`)].filter(Boolean).map((text) => <span key={text}>{text}</span>)}</span>
                            </Link>
                        </li>
                    )
                })}
            </ul>
        </section>
    )
}

/**
 * The cluster as a whole: whether anything is wrong at all, what is used of it, the namespaces, each the way to its own overview,
 * its machines, and what happened lately. What is in a namespace is shown there, and nowhere for all of them together
 */
export function ClusterView({newNamespace}: { newNamespace?: ReactNode }) {
    const words: Words = useWords()
    const {t, format, reasons} = words
    useWanted('all')
    const cluster: ClusterOverview | undefined = useSnapshot(clusterOf)
    const load: Record<string, NodeLoad> = useSnapshot(loadOf)
    const nodes: NodeView[] = useNodes()
    const states: Map<string, NodeState> = useNodeStates()
    const {size, short} = useScreen()
    const narrow: boolean = size === 'compact' || short
    //Without a sidebar this page is also the way to what is behind it
    const alone: boolean = narrow || size === 'medium'
    //Three panels stand below the cards on a large screen, two beside the machines elsewhere
    const large: boolean = size === 'ultra' && !short
    const places: readonly Place[] = usePlaces(CLUSTER)
    const attention: Attention[] = useMemo(() => {
        const all: Attention[] = cluster?.attention ?? []
        const broken: Attention[] = brokenNodes(nodes, states, all, (node: NodeView, {word}: NodeState) => `${t.node[word]}${node.failure ? `${format.colon}${reasons.text(node.failure, words)}` : ''}`)
        return broken.length ? [...broken, ...all].sort((one: Attention, other: Attention) => Number(other.mark === 'failed') - Number(one.mark === 'failed')) : all
    }, [cluster, nodes, states, words]) // eslint-disable-line react-hooks/exhaustive-deps
    const ways: ReactNode = alone ? <ul className={s.ways}>{places.slice(1).map((place: Place) => <li key={place.name}><Link href={hrefOf(place, undefined)}><place.icon size={18} strokeWidth={1.6} aria-hidden/><span>{t.place[place.name]}</span><ChevronRight size={16} aria-hidden/></Link></li>)}</ul> : null
    const band: ReactNode = <Band attention={attention} most={narrow ? 5 : 3}/>
    //Without the API there are still the machines
    if (!cluster) return <div className={s.page}>{band}<Figures load={load}/><div className={s.columns}><Waiting/><div className={s.side}><Machines/></div></div>{ways}</div>
    const spaces: ReactNode = (
        <section className={s.part}>
            <h2>{t.namespaces.title}<span className="num">{cluster.namespaces.length}</span>{newNamespace}</h2>
            <NamespaceCards cluster={cluster}/>
        </section>
    )
    return (
        <div className={s.page}>
            <header className={s.top} data-narrow={narrow || undefined}>
                <Sentence total={cluster.total} needy={attention.length} counts={{...cluster.counts, failed: attention.filter(({mark}: Attention) => mark === 'failed').length}} short={narrow}/>
                <HealthLine counts={cluster.counts}/>
            </header>
            {band}
            <Figures load={load}/>
            {alone ? <>{spaces}<Machines/>{ways}<LatestWarnings told={attention}/><LatestOperations/><ClusterInfo/></> : (
                <div className={s.columns}>
                    <div className={s.main}>{spaces}<div className={s.latest}>{large ? <ClusterInfo/> : null}<LatestWarnings told={attention}/><LatestOperations/></div></div>
                    <div className={s.side}><Machines/>{large ? null : <ClusterInfo/>}</div>
                </div>
            )}
        </div>
    )
}
