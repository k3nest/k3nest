'use client'

import type {CSSProperties, ReactNode} from 'react'
import {Link} from '../lib/Link'
import {usePathname} from 'next/navigation'
import {PanelLeftClose} from 'lucide-react'
import type {NodeView, Operation} from 'shared'
import type {Brand} from 'shared/brand'
import {MARKS, type Mark, type NamespaceSummary} from 'shared/health'
import {useOutside} from '../api/session'
import {useNodes, useNodeStates, useOperations, useSnapshot} from '../data/store'
import type {Snapshot} from '../data/model'
import {useNamespaceName, useQuery} from '../lib/address'
import {cx} from '../lib/cx'
import {useWords} from '../i18n'
import {currentStep, isOver, segmentOf, type NodeState} from '../nodes/state'
import {IconPush} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {Account} from './Account'
import {brand} from '../lib/brand'
import {Logo} from './Brand'
import {NamespacePicker} from './NamespacePicker'
import {BASE, CLUSTER, FIVE, hrefOf, isSubHere, placeOf, PLACES, SPACE, subHref, type Place, type PlaceName, type SubPlace} from './nav'
import {usePlaces} from './places'
import s from './Shell.module.css'

const namespacesOf = (snapshot: Snapshot): NamespaceSummary[] | undefined => snapshot.cluster?.namespaces

function Entry({place, here, count, mark, namespace, asked}: { place: Place, here: boolean, count?: number, mark?: Mark, namespace: string | undefined, asked: Readonly<Record<string, string | undefined>> }) {
    const {t} = useWords()
    //The network of the external nodes is for a cluster of k3nest: elsewhere the nodes have one part only
    const outside: boolean = !!useOutside()
    return (
        <li>
            <Link href={hrefOf(place, namespace)} className={s.entry} aria-current={here ? 'page' : undefined}>
                <place.icon size={17} strokeWidth={here ? 2.1 : 1.75} aria-hidden/>
                <span>{t.place[place.name]}</span>
                {mark && mark !== 'ok' ? <StatusMark mark={mark} size={12}/> : null}
                {count ? <span className={cx(s.count, 'num')}>{count}</span> : null}
            </Link>
            {/*The parts of the place one is on: its page shows one of them*/}
            {here && place.children && !(outside && place.name === 'nodes') ? (
                <ul className={s.sub} aria-label={t.place[place.name]}>
                    {place.children.map((sub: SubPlace) => {
                        const on: boolean = isSubHere(place, sub, asked)
                        return <li key={sub.name}><Link href={subHref(place, sub, namespace)} className={s.subEntry} aria-current={on ? 'location' : undefined}>{t.sub[sub.name]}</Link></li>
                    })}
                </ul>
            ) : null}
        </li>
    )
}

/**
 * The navigation where there is room: flush with the window, three parts. The cluster as a whole, the namespace one works in,
 * and k3nest itself
 */
export function Sidebar({onHide}: { onHide: () => void }) {
    const {t} = useWords()
    const path: string = usePathname()
    const namespace: string | undefined = useNamespaceName()
    const res: string | undefined = useQuery('res')
    const asked = {res, part: useQuery('part')}
    const here: PlaceName | undefined = placeOf(path, PLACES, res, useQuery('ns') !== undefined)
    const worst: Mark = useWorstNode()
    const summaries: NamespaceSummary[] | undefined = useSnapshot(namespacesOf)
    const nodes: NodeView[] = useNodes()
    const running: number = useOperations().filter((each: Operation) => !isOver(each)).length
    const workloads: number | undefined = summaries?.find((one: NamespaceSummary) => one.name === namespace)?.total
    const cluster: readonly Place[] = usePlaces(CLUSTER)
    const base: readonly Place[] = usePlaces(BASE)
    const own: Brand = brand.use()
    const counts: Partial<Record<PlaceName, number>> = {workloads, nodes: nodes.length, activity: running}
    const part = (title: string, places: readonly Place[], beside?: ReactNode): ReactNode => (
        <>
            <div className={s.part}><h2>{title}</h2>{beside}</div>
            <ul aria-label={title}>{places.map((place: Place) => <Entry key={place.name} place={place} here={here === place.name} count={counts[place.name]} mark={place.name === 'nodes' ? worst : undefined} namespace={namespace} asked={asked}/>)}</ul>
        </>
    )
    return (
        <div className={s.sidebar}>
            <div className={s.brand}>
                <Link href="/cluster/" className={s.home}><Logo logo={own.logo}/><span title={own.name}>{own.name}</span></Link>
                <IconPush icon={PanelLeftClose} label={t.shell.hide} size={17} className={s.hide} onPress={onHide}/>
            </div>
            <nav className={s.nav} aria-label={t.shell.navigation}>
                {part(t.shell.cluster, cluster)}
                {part(t.namespaces.title, SPACE, <NamespacePicker form="side"/>)}
                {part(t.shell.base, base)}
            </nav>
            <Account form="side"/>
        </div>
    )
}

/**
 * The worst state of any node, for the entry they are behind where there is no strip
 */
export function useWorstNode(): Mark {
    const marks: Mark[] = [...useNodeStates().values()].map((state: NodeState) => state.mark)
    return MARKS.find((mark: Mark) => marks.includes(mark)) ?? 'ok'
}

/**
 * The same navigation as a rail, for a tablet upright and a phone sideways: pictures with words under them
 */
export function SideRail({short}: { short: boolean }) {
    const {t} = useWords()
    const path: string = usePathname()
    const namespace: string | undefined = useNamespaceName()
    const here: PlaceName | undefined = placeOf(path, FIVE, useQuery('res'), useQuery('ns') !== undefined)
    const running: Operation | undefined = useOperations().find((each: Operation) => !isOver(each))
    return (
        <div className={s.rail} data-short={short || undefined}>
            <nav className={s.five} aria-label={t.shell.navigation}>
                <ul>
                    {FIVE.map((place: Place) => (
                        <li key={place.name}>
                            <Link href={hrefOf(place, namespace)} aria-current={here === place.name ? 'page' : undefined}>
                                <span className={s.plate}>
                                    <place.icon size={20} strokeWidth={here === place.name ? 2.1 : 1.75} aria-hidden/>
                                    {place.name === 'activity' && running ? <StatusMark mark="progress" size={12} className={s.badge}/> : null}
                                </span>
                                <span>{place.name === 'cluster' ? t.shell.cluster : t.place[place.name]}</span>
                            </Link>
                        </li>
                    ))}
                </ul>
            </nav>
            <Account form="rail"/>
        </div>
    )
}

/**
 * The same navigation at the thumb. It does not shrink while the page scrolls. The plate slides to the entry one goes to
 */
export function TabBar({solid}: { solid: boolean }) {
    const {t} = useWords()
    const path: string = usePathname()
    const namespace: string | undefined = useNamespaceName()
    const here: PlaceName | undefined = placeOf(path, FIVE, useQuery('res'), useQuery('ns') !== undefined)
    const worst: Mark = useWorstNode()
    const at: number = FIVE.findIndex((place: Place) => place.name === here)
    return (
        <nav className={cx('glass', s.tabs)} data-solid={solid || undefined} aria-label={t.shell.navigation} style={{'--at': Math.max(0, at)} as CSSProperties}>
            <ul>
                {at < 0 ? null : <i className={s.slide} aria-hidden/>}
                {FIVE.map((place: Place) => (
                    <li key={place.name}>
                        <Link href={hrefOf(place, namespace)} aria-current={here === place.name ? 'page' : undefined}>
                            <span className={s.plate}>
                                <place.icon size={22} strokeWidth={here === place.name ? 2.1 : 1.75} aria-hidden/>
                                {place.name === 'cluster' && worst !== 'ok' ? <StatusMark mark={worst} size={12} className={s.badge}/> : null}
                            </span>
                            <span>{place.name === 'cluster' ? t.shell.cluster : t.place[place.name]}</span>
                        </Link>
                    </li>
                ))}
            </ul>
        </nav>
    )
}

/**
 * What an operation is doing just now, in two words
 */
export function useDoing(): (operation: Operation) => string {
    const {t} = useWords()
    return (operation: Operation) => {
        if (operation.state !== 'running') return t.operationState[operation.state]
        const step = currentStep(operation)
        return step ? (t.segment as Record<string, string>)[segmentOf(step.code)] ?? step.code : ''
    }
}
