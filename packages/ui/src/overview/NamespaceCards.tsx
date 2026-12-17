'use client'

import {useMemo, useState, type ReactNode} from 'react'
import {ChevronDown} from 'lucide-react'
import {MARKS, type Attention, type ClusterOverview, type Mark, type NamespaceSummary, type Usage} from 'shared/health'
import {useClock} from '../lib/clock'
import {Link} from '../lib/Link'
import {useWords, type Words} from '../i18n'
import {HealthLine} from '../parts/HealthLine'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {overviewHref} from '../shell/nav'
import {useHeld} from './Band'
import {troubledFirst, troublesIn} from './cluster'
import s from './NamespaceCards.module.css'

/**
 * The workloads, and what runs beside them
 */
export const runsIn = ({total, instances = 0}: NamespaceSummary): number => total + instances

/**
 * Several namespaces as if they were one, for the folded card of the system
 */
export function together(all: readonly NamespaceSummary[]): NamespaceSummary {
    const sum = (read: (one: NamespaceSummary) => number): number => all.reduce((total: number, one: NamespaceSummary) => total + read(one), 0)
    const counts = Object.fromEntries(MARKS.map((mark: Mark) => [mark, sum((one: NamespaceSummary) => one.counts[mark])])) as Record<Mark, number>
    const usage: Usage | undefined = all.some((one: NamespaceSummary) => one.usage) ? {cpu: sum((one: NamespaceSummary) => one.usage?.cpu ?? 0), memory: sum((one: NamespaceSummary) => one.usage?.memory ?? 0)} : undefined
    return {name: '', system: true, total: sum(runsIn), counts, usage, mark: MARKS.find((mark: Mark) => all.some((one: NamespaceSummary) => one.mark === mark)) ?? 'ok', needy: sum((one: NamespaceSummary) => one.needy)}
}

function Changed({at}: { at: string }) {
    const {t, format} = useWords()
    const text: string = useClock((now: number) => now - Date.parse(at) < 86_400_000 ? t.namespaces.changed(format.ago(now - Date.parse(at))) : '')
    return <span className={s.changed}>{text}</span>
}

/**
 * So many cards are looked through at a glance
 */
const MANY: number = 12

/**
 * A namespace: how what is in it stands, the first trouble by its name, and what it uses. The lines of all cards stand at the same
 * height, so that the figures can be compared
 */
function Card({one, name, troubles, open, onFold}: { one: NamespaceSummary, name?: string, troubles: readonly Attention[], open?: boolean, onFold?: () => void }) {
    const words: Words = useWords()
    const {t, format, reasons} = words
    const [first] = troubles
    const runs: number = runsIn(one)
    const figure = (title: string, value: string | undefined): ReactNode => <span><small>{title}</small><b className="num">{value ?? '—'}</b></span>
    //Nothing runs there: that is not the same as well
    const mark: Mark = runs || one.needy ? one.mark : 'idle'
    const quiet: boolean = one.counts.ok === runs
    const body: ReactNode = (
        <>
            <span className={s.head}><StatusMark mark={mark} size={15} silent={mark === 'idle'}/><b title={name ?? one.name}>{name ?? one.name}</b>{runs ? <span className="num">{t.overview.total(runs)}</span> : null}{onFold ? <ChevronDown size={16} data-open={open || undefined} aria-hidden/> : null}</span>
            <span className={s.health} data-quiet={quiet || undefined}>{quiet ? null : <HealthLine counts={one.counts} small/>}</span>
            <span className={s.says} data-state={one.needy ? one.mark : undefined}>
                <b>{one.needy ? t.overview.needyShort(one.needy) : !runs ? t.namespaces.empty : one.counts.progress ? t.overview.moving(one.counts.progress) : t.overview.allWell}</b>{one.changedAt ? <Changed at={one.changedAt}/> : null}
            </span>
            {one.needy && first ? <span className={s.why}>{first.subject.name}{format.colon}{reasons.text(first.reason, words)}</span> : null}
            <span className={s.foot}>{runs ? <>{figure(t.overview.cpu, one.usage && format.cores(one.usage.cpu))}{figure(t.overview.memory, one.usage && format.bytes(one.usage.memory))}</> : null}</span>
        </>
    )
    return <li>{onFold ? <button type="button" className={s.card} data-system aria-expanded={open} onClick={onFold}>{body}</button> : <Link className={s.card} data-system={one.system || undefined} href={overviewHref(one.name)}>{body}</Link>}</li>
}

/**
 * Those with a trouble first. While somebody is at the cards none changes its place, or a click hits another one
 */
function useOrder(own: readonly NamespaceSummary[], held: boolean): NamespaceSummary[] {
    const ranked: NamespaceSummary[] = useMemo(() => troubledFirst(own), [own])
    const [kept, setKept] = useState<string[]>()
    const names: string[] = ranked.map(({name}: NamespaceSummary) => name)
    if (held !== !!kept) setKept(held ? names : undefined)
    if (!kept) return ranked
    const at = ({name}: NamespaceSummary): number => kept.includes(name) ? kept.indexOf(name) : kept.length
    return ranked.toSorted((one: NamespaceSummary, other: NamespaceSummary) => at(one) - at(other))
}

/**
 * Every namespace as a card, the way to its own overview. Those of the system are one card until somebody opens it, or something
 * in there is broken
 */
export function NamespaceCards({cluster: {namespaces, attention}}: { cluster: ClusterOverview }) {
    const {t} = useWords()
    const [wanted, setWanted] = useState<boolean>()
    const [every, setEvery] = useState<boolean>(false)
    const [held, hold] = useHeld()
    const own: NamespaceSummary[] = useMemo(() => namespaces.filter((one: NamespaceSummary) => !one.system), [namespaces])
    const system: NamespaceSummary[] = useMemo(() => namespaces.filter((one: NamespaceSummary) => one.system), [namespaces])
    const ordered: NamespaceSummary[] = useOrder(own, held)
    //One with a trouble is never folded away
    const most: number = every ? ordered.length : Math.max(MANY, ordered.filter(({needy}: NamespaceSummary) => needy).length)
    const whole: NamespaceSummary = together(system)
    const open: boolean = wanted ?? whole.needy > 0
    const card = (one: NamespaceSummary): ReactNode => <Card key={one.name} one={one} troubles={troublesIn(attention, one.name)}/>
    return (
        <div className={s.all} {...hold}>
            <ul className={s.cards} aria-label={t.namespaces.title}>
                {ordered.slice(0, most).map(card)}
                {system.length ? <Card one={whole} name={t.namespaces.system(system.length)} troubles={system.flatMap(({name}: NamespaceSummary) => troublesIn(attention, name))} open={open} onFold={() => setWanted(!open)}/> : null}
                {open ? system.map(card) : null}
            </ul>
            {ordered.length > MANY ? <Push small look="quiet" aria-expanded={every} onPress={() => setEvery(!every)}>{every ? t.action.less : t.cluster.allNamespaces(ordered.length)}</Push> : null}
        </div>
    )
}
