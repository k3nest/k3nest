'use client'

import type {ComponentProps, CSSProperties, ReactNode} from 'react'
import {Focusable, TooltipTrigger} from 'react-aria-components/Tooltip'
import {Link} from '../lib/Link'
import {usePathname} from 'next/navigation'
import {PanelLeftClose, PanelLeftOpen} from 'lucide-react'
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
import {IconPush, Tip} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {Account} from './Account'
import {brand} from '../lib/brand'
import {Logo} from './Brand'
import {NamespacePicker} from './NamespacePicker'
import {BASE, CLUSTER, FIVE, hrefOf, isSubHere, placeOf, PLACES, SPACE, subHref, type Place, type PlaceName, type SubPlace} from './nav'
import {usePlaces} from './places'
import s from './Shell.module.css'

const namespacesOf = (snapshot: Snapshot): NamespaceSummary[] | undefined => snapshot.cluster?.namespaces

/**
 * What has only a picture where the sidebar is folded: the pointer, or the keyboard, shows its name
 */
function Named({name, folded, children}: { name: string, folded: boolean, children: ComponentProps<typeof Focusable>['children'] }) {
    return folded ? <TooltipTrigger delay={200} closeDelay={0}><Focusable>{children}</Focusable><Tip placement="right">{name}</Tip></TooltipTrigger> : children
}

function Entry({place, here, count, mark, namespace, asked, folded}: { place: Place, here: boolean, count?: number, mark?: Mark, namespace: string | undefined, asked: Readonly<Record<string, string | undefined>>, folded: boolean }) {
    const {t} = useWords()
    //The network of the external nodes is for a cluster of k3nest: elsewhere the nodes have one part only
    const outside: boolean = !!useOutside()
    return (
        <li>
            <Named name={t.place[place.name]} folded={folded}>
                <Link href={hrefOf(place, namespace)} className={s.entry} aria-current={here ? 'page' : undefined}>
                    <place.icon size={folded ? 18 : 17} strokeWidth={here ? 2.1 : 1.75} aria-hidden/>
                    <span className={folded ? 'only-read' : undefined}>{t.place[place.name]}</span>
                    {mark && mark !== 'ok' ? <StatusMark mark={mark} size={12} className={folded ? s.corner : undefined}/> : null}
                    {count && !folded ? <span className={cx(s.count, 'num')}>{count}</span> : null}
                </Link>
            </Named>
            {/*The parts of the place one is on: its page shows one of them, and has a switch of its own where the sidebar is folded*/}
            {here && !folded && place.children && !(outside && place.name === 'nodes') ? (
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
 * and k3nest itself. Folded it has the same entries as pictures only (user's wish, 2026-12-17)
 */
export function Sidebar({folded, onFold}: { folded: boolean, onFold: (next: boolean) => void }) {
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
    //Folded there is no room for a number: that something is being done is said by the mark
    const marks: Partial<Record<PlaceName, Mark>> = {nodes: worst, ...folded && running ? {activity: 'progress'} : {}}
    const part = (title: string, places: readonly Place[], beside?: ReactNode): ReactNode => (
        <>
            <div className={s.part}>{folded ? null : <h2>{title}</h2>}{beside}</div>
            <ul aria-label={title}>{places.map((place: Place) => <Entry key={place.name} place={place} here={here === place.name} count={counts[place.name]} mark={marks[place.name]} namespace={namespace} asked={asked} folded={folded}/>)}</ul>
        </>
    )
    return (
        <div className={s.sidebar} data-folded={folded || undefined}>
            <div className={s.brand}>
                <Named name={own.name} folded={folded}>
                    <Link href="/cluster/" className={s.home}><Logo logo={own.logo} most={folded ? 36 : undefined}/><span className={folded ? 'only-read' : undefined} title={folded ? undefined : own.name}>{own.name}</span></Link>
                </Named>
                <IconPush icon={folded ? PanelLeftOpen : PanelLeftClose} label={folded ? t.shell.show : t.shell.hide} size={17} className={s.hide} onPress={() => onFold(!folded)}/>
            </div>
            <nav className={s.nav} aria-label={t.shell.navigation}>
                {part(t.shell.cluster, cluster)}
                {part(t.namespaces.title, SPACE, <NamespacePicker form={folded ? 'folded' : 'side'}/>)}
                {part(t.shell.base, base)}
            </nav>
            <Account form={folded ? 'rail' : 'side'}/>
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
