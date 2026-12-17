'use client'

import type {ReactNode} from 'react'
import type {NodeView} from 'shared'
import {quantityOf, type KubeObject, type Mark} from 'shared/health'
import {KINDS, pathOfKind} from '../data/kinds'
import type {NodeLoad} from '../data/model'
import {useList, useNodes, useNodesKnown, useStarting} from '../data/store'
import type {ListState} from '../data/list'
import {useWords, type Words} from '../i18n'
import {Link} from '../lib/Link'
import {summaryOf} from '../nodes/state'
import {StatusMark} from '../parts/StatusMark'
import {useWorstNode} from '../shell/Navigation'
import {isReady, shareOf, type Share} from './cluster'
import s from './Figures.module.css'

/**
 * From this share on there is little left
 */
const HIGH: number = .9

interface FigureProps {
    title: string
    mark?: Mark
    value: ReactNode
    of?: string
    /**
     * null: there is a bar, but nothing is known yet
     */
    share?: number | null
    note?: ReactNode
    href: string
}

function Figure({title, mark = 'ok', value, of, share, note, href}: FigureProps) {
    return (
        <Link href={href} className={s.figure}>
            <h2>{title}{mark === 'ok' ? null : <StatusMark mark={mark} size={12}/>}</h2>
            <p className={s.value}><b className="num">{value}</b>{of ? <span className="num">/ {of}</span> : null}</p>
            {share === undefined ? null : <i className={s.bar} data-high={(share ?? 0) >= HIGH || undefined} aria-hidden>{share === null ? null : <i style={{width: `${Math.min(100, Math.max(1, Math.round(share * 100)))}%`}}/>}</i>}
            <p className={s.note}>{note}</p>
        </Link>
    )
}

/**
 * The cluster in a few numbers: its machines, and what of them is used. Each leads to where it comes from
 */
export function Figures({load}: { load: Readonly<Record<string, NodeLoad>> }) {
    const words: Words = useWords()
    const {t, format, reasons} = words
    const nodes: NodeView[] = useNodes()
    const listed: boolean = useNodesKnown()
    const starting: boolean = useStarting()
    const worst: Mark = useWorstNode()
    const volumes: ListState = useList({path: pathOfKind(KINDS.volumes)})
    const used = (title: string, part: Share | undefined, text: (value: number) => string): ReactNode => {
        const share: number | null = part?.used === undefined ? null : part.used / part.of
        return <Figure title={title} value={part?.used === undefined ? '—' : text(part.used)} of={part && text(part.of)} share={share} href="/nodes/"
            note={share === null ? t.running.unknown : [t.cluster.share(Math.round(share * 100)), part!.without ? t.cluster.without(part!.without) : ''].filter(Boolean).join(' · ')}/>
    }
    const ready: number = nodes.filter(isReady).length
    //Without the API nobody says who is ready
    const known: boolean = listed && nodes.some(({kubernetes}: NodeView) => kubernetes)
    const servers: number = nodes.filter(({role}: NodeView) => role === 'server').length
    const size: number = (volumes.items ?? []).reduce((sum: number, {spec}: KubeObject) => sum + (quantityOf(spec?.capacity?.storage) ?? 0), 0)
    return (
        <section className={s.figures} aria-label={t.cluster.figures}>
            <Figure title={t.place.nodes} mark={worst} value={known ? ready : '—'} of={listed ? String(nodes.length) : undefined} href="/nodes/"
                note={!listed ? t.lists.reading : starting || !known ? summaryOf(nodes, words, starting) : ready < nodes.length ? t.cluster.notReady(nodes.length - ready) : t.cluster.roles(servers, nodes.length - servers)}/>
            {used(t.running.cpu, shareOf('cpu', nodes, load), (value: number) => format.cores(value))}
            {used(t.running.memory, shareOf('memory', nodes, load), (value: number) => format.bytes(value))}
            <Figure title={t.sub.persistentVolumes} value={volumes.items?.length ?? '—'} href="/volumes/?part=volumes" note={volumes.items ? size ? t.cluster.volumesOf(format.bytes(size)) : volumes.items.length ? '' : t.cluster.noVolumes : volumes.reason ? reasons.text(volumes.reason, words) : t.lists.reading}/>
        </section>
    )
}
