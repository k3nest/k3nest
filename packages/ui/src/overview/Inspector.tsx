'use client'

import {useEffect, useRef, type ReactNode} from 'react'
import {Link} from '../lib/Link'
import {ArrowUpRight, Cable, Ellipsis, ScrollText, X} from 'lucide-react'
import type {EntryView, Layout, PodView, WorkloadView} from 'shared/health'
import {ingressPorts} from '../api/session'
import {useLayout} from '../data/store'
import {cx} from '../lib/cx'
import {hrefOf, type IngressPorts} from '../lib/entry'
import {useWords, type Words} from '../i18n'
import {Age} from '../parts/Age'
import {Fold} from '../parts/Fold'
import {IconPush, Push} from '../parts/Push'
import {MiddleText} from '../parts/MiddleText'
import {PodCells} from '../parts/PodCells'
import {StatusMark} from '../parts/StatusMark'
import {nodeHref, podHref, workloadHref} from '../shell/nav'
import {nameOfLayer} from './layers'
import {serving} from './Tile'
import s from './Inspector.module.css'

/**
 * Why a workload is as it is, whether it still serves and since when. The original words of Kubernetes are folded
 */
export function StateBlock({workload: one}: { workload: WorkloadView }) {
    const words: Words = useWords()
    const {t, reasons, format} = words
    const serve: string = serving(one, words)
    const expression: string | undefined = one.schedule?.expression
    return (
        <div className={s.state} data-state={one.mark}>
            <StatusMark mark={one.mark} size={18} silent/>
            <div>
                <p className={s.reason}>{one.reason ? reasons.text(one.reason, words) : t.mark[one.mark]}</p>
                <p className={s.serving}>
                    {[serve, one.since && one.mark !== 'ok' ? <Age key="since" at={one.since} form="span"/> : null, expression ? <code key="cron">{expression}</code> : null, one.schedule?.last ? t.workload.lastRun(format.moment(one.schedule.last)) : null, one.schedule?.next ? t.workload.nextRun(format.moment(one.schedule.next)) : null, one.paused ? t.workload.paused : null]
                        .filter(Boolean).map((part: ReactNode, i: number) => <span key={i}>{part}</span>)}
                </p>
                {one.reason?.raw ? <Fold className={s.raw} title={t.workload.raw} quiet><pre>{one.reason.raw}</pre></Fold> : null}
            </div>
        </div>
    )
}

/**
 * The pods of a workload, one line each
 */
export function PodList({namespace, pods}: { namespace: string, pods: PodView[] }) {
    const words: Words = useWords()
    const {t, reasons} = words
    if (!pods.length) return <p className={s.none}>{t.workload.noPods}</p>
    return (
        <ul className={s.pods}>
            {pods.map((pod: PodView) => (
                <li key={pod.name} data-node={pod.node}>
                    <StatusMark mark={pod.mark} size={13}/>
                    <span className={s.pod}>
                        <Link className="mono" href={podHref(namespace, pod.name)}><MiddleText text={pod.name}/></Link>
                        <span className={s.sub}>
                            {pod.reason && pod.mark !== 'ok' ? <b>{reasons.text(pod.reason, words)}</b> : null}
                            {pod.node ? <Link href={nodeHref(pod.node)}>{pod.node}</Link> : <span>{t.workload.noNode}</span>}
                            {pod.restarts ? <span className="num">{t.workload.restarts(pod.restarts)}</span> : null}
                        </span>
                    </span>
                    <Age at={pod.created} className={cx(s.age, 'num')}/>
                </li>
            ))}
        </ul>
    )
}

/**
 * The plain facts of a workload
 */
export function WorkloadFacts({workload: one, entries}: { workload: WorkloadView, entries: EntryView[] }) {
    const {t, format} = useWords()
    const row = (name: string, value: ReactNode): ReactNode => <><dt>{name}</dt><dd>{value}</dd></>
    const ports: IngressPorts = ingressPorts.use()
    const layout: Layout = useLayout(one.namespace)
    const mine: EntryView[] = entries.filter((each: EntryView) => each.workload === one.name)
    return (
        <dl className={s.facts}>
            {row(t.workload.image, [...new Set(one.images)].map((image: string) => <code key={image}>{image}</code>))}
            {mine.length ? row(t.workload.entry, mine.map((each: EntryView) => each.port !== undefined ? <code key={`${each.host}${each.port}`}>{each.host === '*' ? t.facts.anyNode : each.host}:{each.port}</code> : <a key={each.host + each.path} className={s.link} href={hrefOf(each, ports)} target="_blank" rel="noreferrer"><code>{each.host}{each.path === '/' ? '' : each.path}</code><ArrowUpRight size={13} aria-hidden/></a>))
                : row(t.workload.service, one.service ? t.workload.inside : t.workload.noService)}
            {one.changedAt ? row(t.workload.changed, <><Age at={one.changedAt} form="ago"/> <span className={s.faint}>{format.moment(one.changedAt)}</span></>) : null}
            {one.application ? row(t.grouping.application, one.application) : null}
            {one.layer ? row(t.grouping.layer, <>{nameOfLayer(one.layer, layout.layers, t)}{one.layerGuessed ? <small>{t.layers.byGuess}</small> : null}</>) : null}
        </dl>
    )
}

/**
 * Looking at one workload without leaving the map. It does not take the focus, so that the arrow keys go on through the map
 */
export function Inspector({workload: one, entries, onClose, onActions, floating}: { workload: WorkloadView, entries: EntryView[], onClose: () => void, onActions: (one: WorkloadView, at: Element) => void, floating: boolean }) {
    const {t} = useWords()
    const more = useRef<HTMLButtonElement>(null)
    const scroller = useRef<HTMLDivElement>(null)
    useEffect(() => {
        scroller.current?.scrollTo(0, 0)
    }, [one.name, one.kind])
    return (
        <aside className={cx(s.inspector, floating && s.floating)} aria-label={t.workload.inspector(one.name)}>
            <header className={s.head}>
                <div className={s.title}>
                    <StatusMark mark={one.mark} size={16}/>
                    <h2><MiddleText text={one.name}/></h2>
                    <IconPush icon={X} label={t.action.close} keys="Esc" size={17} onPress={onClose}/>
                </div>
                {one.description ? <p className={s.called}>{one.description}</p> : null}
                <div className={s.actions}>
                    <Link href={workloadHref(one)} className={s.open}>{t.action.open}</Link>
                    <Link href={`${workloadHref(one)}&tab=logs`} className={s.second}><ScrollText size={15} strokeWidth={1.75} aria-hidden/>{t.action.logs}</Link>
                    <Push ref={more} small icon={Ellipsis} aria-label={t.action.moreOf(one.name)} className={s.more} onPress={() => more.current && onActions(one, more.current)}/>
                    <span className={s.kind}>{t.kind[one.kind]}</span>
                </div>
            </header>
            <div className={s.scroll} ref={scroller}>
                <StateBlock workload={one}/>
                <h3 className={s.heading}>{t.workload.pods}{one.kind === 'CronJob' ? null : <span className="num">{t.running.ready(one.ready, one.wanted)}</span>}<PodCells workload={one}/></h3>
                <PodList namespace={one.namespace} pods={one.pods}/>
                <h3 className={s.heading}><Cable size={14} strokeWidth={1.75} aria-hidden/>{t.workload.about}</h3>
                <WorkloadFacts workload={one} entries={entries}/>
            </div>
        </aside>
    )
}
