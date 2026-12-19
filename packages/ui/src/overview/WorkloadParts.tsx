'use client'

import type {ReactNode} from 'react'
import {ArrowUpRight} from 'lucide-react'
import type {NodeView} from 'shared'
import {DEFAULT_LAYER, isPast, type EntryView, type Layout, type RouteKind, type WorkloadView} from 'shared/health'
import {useLayout, useNodes} from '../data/store'
import {hrefOf, isPage, type EntryPorts} from '../lib/entry'
import {useEntryPorts} from '../network/asking'
import {seenAs} from '../network/ways'
import {useWords, type Words} from '../i18n'
import {Age} from '../parts/Age'
import {Fold} from '../parts/Fold'
import {StatusMark} from '../parts/StatusMark'
import {nameOfLayer} from './layers'
import {serving} from './Tile'
import s from './WorkloadParts.module.css'

/**
 * Why a workload is as it is, whether it still serves and since when. The original words of Kubernetes are folded
 */
export function StateBlock({workload: one}: { workload: WorkloadView }) {
    const words: Words = useWords()
    const {t, reasons, format} = words
    const serve: string = serving(one, words)
    const expression: string | undefined = one.schedule?.expression
    //It is well again: that comes first
    const past: boolean = isPast(one)
    return (
        <div className={s.state} data-state={one.mark}>
            <StatusMark mark={one.mark} size={18} silent/>
            <div>
                <p className={s.reason}>{one.reason && !past ? reasons.text(one.reason, words) : t.mark[one.mark]}</p>
                <p className={s.serving}>
                    {[past ? reasons.text(one.reason!, words) : null, serve, one.since && one.mark !== 'ok' ? <Age key="since" at={one.since} form="span"/> : null, expression ? <code key="cron">{expression}</code> : null, one.schedule?.last ? t.workload.lastRun(format.moment(one.schedule.last)) : null, one.schedule?.next ? t.workload.nextRun(format.moment(one.schedule.next)) : null, one.paused ? t.workload.paused : null]
                        .filter(Boolean).map((part: ReactNode, i: number) => <span key={i}>{part}</span>)}
                </p>
                {one.reason?.raw ? <Fold className={s.raw} title={t.workload.raw} quiet><pre>{one.reason.raw}</pre></Fold> : null}
            </div>
        </div>
    )
}

/**
 * The plain facts of a workload
 */
export function WorkloadFacts({workload: one, entries}: { workload: WorkloadView, entries: EntryView[] }) {
    const {t, format} = useWords()
    const row = (name: string, value: ReactNode): ReactNode => <><dt>{name}</dt><dd>{value}</dd></>
    const ports: EntryPorts = useEntryPorts()
    const nodes: NodeView[] = useNodes()
    const layout: Layout = useLayout(one.namespace)
    const mine: EntryView[] = entries.filter((each: EntryView) => each.workload === one.name)
    return (
        <dl className={s.facts}>
            {row(t.workload.image, [...new Set(one.images)].map((image: string) => <code key={image}>{image}</code>))}
            {mine.length ? row(t.workload.entry, mine.map((each: EntryView) => each.port !== undefined ? <code key={`${each.host}${each.port}`}>{each.host === '*' ? t.facts.anyNode : seenAs(each.host, nodes)}:{each.port}</code> : !isPage(each) ? <span key={`${each.by!.kind}/${each.by!.name}/${each.host}${each.path}`}><code>{each.host === '*' ? each.by!.name : each.host}{each.path === '/' ? '' : each.path}</code> <span className={s.faint}>{t.route.kinds[each.by!.kind as RouteKind]}</span></span>
                : <a key={each.host + each.path} className={s.link} href={hrefOf(each, ports)} target="_blank" rel="noreferrer"><code>{each.host}{each.path === '/' ? '' : each.path}</code><ArrowUpRight size={13} aria-hidden/></a>))
                : row(t.workload.service, one.service ? t.workload.inside : t.workload.noService)}
            {one.changedAt ? row(t.workload.changed, <><Age at={one.changedAt} form="ago"/> <span className={s.faint}>{format.moment(one.changedAt)}</span></>) : null}
            {one.application ? row(t.grouping.application, one.application) : null}
            {row(t.grouping.layer, nameOfLayer(one.layer ?? DEFAULT_LAYER, layout.layers, t))}
        </dl>
    )
}
