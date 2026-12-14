'use client'

import {useState, type ReactNode} from 'react'
import {Link} from '../lib/Link'
import {Button} from 'react-aria-components/Button'
import {Box, Cable, ChevronDown, ChevronRight, Gauge, HardDrive, History, Lock, LockOpen, TriangleAlert, type LucideIcon} from 'lucide-react'
import type {Reason} from 'shared'
import type {ChangeView, ClaimView, ClusterData, EntryView, NamespaceOverview, PodView, WarningView, WorkloadView} from 'shared/health'
import {ingressPorts} from '../api/session'
import type {Trouble} from '../data/model'
import {useTrouble} from '../data/store'
import {cx} from '../lib/cx'
import {hrefOf, type IngressPorts} from '../lib/entry'
import {useWords, type Words} from '../i18n'
import {PopTrigger, Window} from '../parts/Float'
import {MiddleText} from '../parts/MiddleText'
import {StatusMark} from '../parts/StatusMark'
import {useScreen} from '../lib/size'
import {workloadHref} from '../shell/nav'
import s from './Facts.module.css'

export interface Section {
    id: 'entries' | 'changes' | 'warnings' | 'claims' | 'loose' | 'quota'
    icon: LucideIcon
    title: string
    count: number | string
    /**
     * Something in it needs a person
     */
    loud: boolean
    body: ReactNode
}

const MOST: number = 5

function Lines<T>({all, empty, children}: { all: T[], empty: string, children: (one: T, i: number) => ReactNode }) {
    const {t} = useWords()
    const [open, setOpen] = useState<boolean>(false)
    if (!all.length) return <p className={s.empty}>{empty}</p>
    return (
        <>
            <ul className={s.lines}>{(open ? all : all.slice(0, MOST)).map(children)}</ul>
            {all.length > MOST ? <button type="button" className={cx('ctl', s.more)} onClick={() => setOpen(!open)}>{open ? t.action.less : t.attention.rest(all.length - MOST)}</button> : null}
        </>
    )
}

/**
 * What stands beside the map: the ways in, what has changed, what Kubernetes warned about, the storage, the limits
 */
export function useSections(overview: NamespaceOverview): Section[] {
    const ports: IngressPorts = ingressPorts.use()
    const words: Words = useWords()
    const trouble: Trouble = useTrouble(overview.namespace)
    const {t, reasons, format} = words
    const workloads: Map<string, WorkloadView> = new Map(overview.groups.flatMap((group) => group.workloads.map((one: WorkloadView) => [one.name, one])))
    const linkTo = (name: string | undefined): string | undefined => {
        const one: WorkloadView | undefined = name ? workloads.get(name) : undefined
        return one && workloadHref(one)
    }
    const {usage, loosePods} = overview
    /**
     * What could not be read is not empty: the section says why, and what is still on its way says nothing
     */
    const unless = (lists: (keyof ClusterData)[], section: Section): Section => {
        const reason: Reason | undefined = lists.map((list: keyof ClusterData) => trouble[list]).find(Boolean)
        if (reason) return {...section, count: '—', body: <p className={s.empty}>{reasons.text(reason, words)}</p>}
        return lists.some((list: keyof ClusterData) => overview.missing?.includes(list)) && !section.count ? {...section, count: '', body: <p className={s.empty}>{t.lists.reading}</p>} : section
    }
    const sections: Section[] = [
        unless(['services', 'ingresses'], {
            id: 'entries', icon: Cable, title: t.facts.entries, count: overview.entries.length, loud: overview.entries.some((each: EntryView) => each.mark === 'failed' || each.mark === 'warning'),
            body: <Lines all={overview.entries} empty={t.facts.noEntries}>{(each: EntryView) => {
                const to: string | undefined = linkTo(each.workload)
                return (
                    <li key={`${each.host}${each.path}${each.port ?? ''}${each.service}`} className={s.line}>
                        {each.mark === 'ok' ? each.tls ? <Lock className={s.lead} size={14} strokeWidth={1.75} aria-label="TLS"/> : <LockOpen className={s.lead} size={14} strokeWidth={1.75} aria-label={t.facts.noTls}/> : <StatusMark mark={each.mark} size={13}/>}
                        <span className={s.main}>
                            {each.port === undefined ? <a className={cx('mono', s.host)} href={hrefOf(each, ports)} target="_blank" rel="noreferrer">{each.host}{each.path === '/' ? '' : each.path}</a>
                                : <span className={cx('mono', s.host)}>{each.host === '*' ? t.facts.anyNode : each.host}:{each.port}</span>}
                            <span className={s.sub}>{each.reason && each.mark !== 'ok' ? reasons.text(each.reason, words) : <>→ {to ? <Link href={to}>{each.workload}</Link> : each.service}</>}</span>
                        </span>
                    </li>
                )
            }}</Lines>
        }),
        {
            id: 'changes', icon: History, title: t.facts.changes, count: overview.changes.length, loud: false,
            body: <Lines all={overview.changes} empty={t.facts.noChanges}>{(each: ChangeView) => (
                <li key={`${each.workload.name}${each.at}`} className={s.line}>
                    <span className={cx(s.at, 'num')}>{format.hour(each.at)}</span>
                    <span className={s.main}>
                        <Link href={linkTo(each.workload.name) ?? '#'} className={s.who}><MiddleText text={each.workload.name}/></Link>
                        <span className={cx(s.sub, 'mono')}>{each.tag}</span>
                    </span>
                </li>
            )}</Lines>
        },
        unless(['warnings'], {
            id: 'warnings', icon: TriangleAlert, title: t.facts.warnings, count: overview.warnings.length, loud: overview.warnings.length > 0,
            body: <Lines all={overview.warnings} empty={t.facts.noWarnings}>{(each: WarningView, i: number) => (
                <li key={i} className={s.line}>
                    <span className={cx(s.at, 'num')}>{format.hour(each.at)}</span>
                    <span className={s.main}>
                        <span className={s.what}>{reasons.text(each.reason, words)}{each.count > 1 ? <b className="num">×{each.count}</b> : null}</span>
                        <span className={cx(s.sub, 'mono')}><MiddleText text={each.object.name}/></span>
                    </span>
                </li>
            )}</Lines>
        }),
        unless(['claims'], {
            id: 'claims', icon: HardDrive, title: t.facts.claims, count: overview.claims.length, loud: overview.claims.some((each: ClaimView) => each.mark === 'failed' || each.mark === 'warning'),
            body: <Lines all={overview.claims} empty={t.facts.noClaims}>{(each: ClaimView) => (
                <li key={each.name} className={s.line}>
                    <StatusMark mark={each.mark} size={13}/>
                    <span className={s.main}>
                        <span className={s.what}><MiddleText text={each.name}/><span className={cx(s.size, 'num')}>{each.size}</span></span>
                        <span className={s.sub}>{each.reason && each.mark !== 'ok' ? reasons.text(each.reason, words) : [each.node, each.usedBy.length ? t.facts.usedBy(format.list(each.usedBy)) : t.facts.unused].filter(Boolean).join(' · ')}</span>
                    </span>
                </li>
            )}</Lines>
        })
    ]
    if (loosePods?.length) {
        sections.push({
            id: 'loose', icon: Box, title: t.facts.loose, count: loosePods.length, loud: loosePods.some((pod: PodView) => pod.mark === 'failed' || pod.mark === 'warning'),
            body: <Lines all={loosePods} empty="">{(pod: PodView) => (
                <li key={pod.name} className={s.line}><StatusMark mark={pod.mark} size={13}/><span className={s.main}><span className={cx(s.what, 'mono')}><MiddleText text={pod.name}/></span><span className={s.sub}>{[pod.reason && pod.mark !== 'ok' && reasons.text(pod.reason, words), pod.node].filter(Boolean).join(' · ')}</span></span></li>
            )}</Lines>
        })
    }
    if (usage?.cpuLimit || usage?.memoryLimit) {
        const share: number = Math.max(usage.cpuLimit ? usage.cpu / usage.cpuLimit : 0, usage.memoryLimit ? usage.memory / usage.memoryLimit : 0)
        const meter = (name: string, used: number, limit: number | undefined, say: (value: number) => string): ReactNode => limit ? (
            <li className={s.quota}>
                <span>{name}</span><span className="num">{say(used)} / {say(limit)}</span>
                <i className={s.meter} data-full={used / limit > .9 || undefined}><i style={{width: `${Math.min(100, 100 * used / limit)}%`}}/></i>
            </li>
        ) : null
        sections.push({
            id: 'quota', icon: Gauge, title: t.facts.quota, count: `${Math.round(share * 100)}%`, loud: share > .9,
            body: <ul className={s.lines}>{meter(t.overview.cpu, usage.cpu, usage.cpuLimit, format.cores)}{meter(t.overview.memory, usage.memory, usage.memoryLimit, format.bytes)}</ul>
        })
    }
    return sections
}

function Fold({section, opened}: { section: Section, opened: boolean }) {
    const [open, setOpen] = useState<boolean>(opened)
    return (
        <section className={s.section} data-open={open || undefined}>
            <button type="button" className={s.head} aria-expanded={open} onClick={() => setOpen(!open)}>
                <section.icon size={15} strokeWidth={1.75} aria-hidden/>
                <h3>{section.title}</h3>
                {section.loud ? <StatusMark mark="warning" size={11}/> : null}
                <span className={cx(s.count, 'num')} data-none={section.count === 0 || undefined}>{section.count}</span>
                <ChevronRight className={s.arrow} size={15} aria-hidden/>
            </button>
            {open ? <div className={s.body}>{section.body}</div> : null}
        </section>
    )
}

/**
 * Beside the map where there is room for it: three sections open, the rest one line each
 */
export function Rail({sections, all}: { sections: Section[], all: boolean }) {
    return <aside className={s.rail}>{sections.map((section: Section, i: number) => <Fold key={section.id} section={section} opened={all || i < 3}/>)}</aside>
}

/**
 * The same as folded lists, at the end of a narrow page
 */
export function Folds({sections}: { sections: Section[] }) {
    return <div className={cx(s.rail, s.folds)}>{sections.map((section: Section) => <Fold key={section.id} section={section} opened={false}/>)}</div>
}

/**
 * The same as a row of counts: each opens what it counts
 */
export function FactsRow({sections}: { sections: Section[] }) {
    const {t} = useWords()
    const {size} = useScreen()
    const [open, setOpen] = useState<Section['id']>()
    const face = (section: Section): ReactNode => (
        <>
            <section.icon size={14} strokeWidth={1.75} aria-hidden/>{section.title}
            <span className="num" data-loud={section.loud || undefined}>{section.count}</span><ChevronDown size={13} aria-hidden/>
        </>
    )
    if (size === 'medium') {
        const shown: Section | undefined = sections.find((section: Section) => section.id === open)
        return (
            <div className={s.row} role="group" aria-label={t.facts.title}>
                {sections.map((section: Section) => <button key={section.id} type="button" className={cx('ctl', s.fact)} onClick={() => setOpen(section.id)}>{face(section)}</button>)}
                <Window open={!!open} onClose={() => setOpen(undefined)} title={shown?.title ?? ''} width={480}><div className={s.inside}>{shown?.body}</div></Window>
            </div>
        )
    }
    return (
        <div className={s.row} role="group" aria-label={t.facts.title}>
            {sections.map((section: Section) => (
                <PopTrigger key={section.id} label={section.title} placement="bottom start" className={s.pop} trigger={<FactButton>{face(section)}</FactButton>}>
                    <h3 className={s.popTitle}>{section.title}</h3>{section.body}
                </PopTrigger>
            ))}
        </div>
    )
}

function FactButton({children}: { children: ReactNode }) {
    return <Button className={cx('ctl', s.fact)}>{children}</Button>
}
