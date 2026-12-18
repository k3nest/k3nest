'use client'

import {useState, type ReactNode} from 'react'
import {ArrowDown} from 'lucide-react'
import {MARKS, type KubeObject, type PodView} from 'shared/health'
import {versionIn, type Revision} from '../change/orders'
import {orders} from '../data/store'
import type {PodUse} from '../data/usage'
import {cx} from '../lib/cx'
import {Link} from '../lib/Link'
import {useWords, type Words} from '../i18n'
import {Age} from '../parts/Age'
import {MiddleText} from '../parts/MiddleText'
import {StatusMark} from '../parts/StatusMark'
import {podHref} from '../shell/nav'
import s from './PodCards.module.css'

interface PodCardsProps {
    namespace: string
    workload: string
    pods: PodView[]
    objects?: KubeObject[]
    usage: ReadonlyMap<string, PodUse>
    /**
     * Where the pods are of more than one
     */
    versions?: Revision[]
    chosen?: string
    /**
     * So many that the list scrolls by itself
     */
    many?: boolean
    onChoose?: (pod: string) => void
}

/**
 * The pods of a workload to choose from: each is chosen for what stands beside them, or leads to its own page when nothing can
 */
export function PodCards({namespace, workload, pods, objects, usage, versions, chosen, many, onChoose}: PodCardsProps) {
    const words: Words = useWords()
    const {t, reasons, format} = words
    if (!pods.length) return <p className={s.none}>{t.workload.noPods}</p>
    const inside = (pod: PodView): ReactNode => {
        const object: KubeObject | undefined = objects?.find(({metadata}: KubeObject) => metadata.name === pod.name) ?? orders().pod(namespace, pod.name)
        const used: PodUse | undefined = usage.get(pod.name)
        const kept: string | undefined = versions && object && versionIn(object, workload)
        const version: Revision | undefined = versions?.find(({keptIn}: Revision) => keptIn === kept)
        return (
            <>
                <span className={s.top}><StatusMark mark={pod.mark} size={14}/><b className="mono"><MiddleText text={pod.name}/></b><Age at={pod.created} className={s.age}/></span>
                {pod.reason && pod.mark !== 'ok' ? <span className={s.why}>{reasons.text(pod.reason, words)}</span> : null}
                <span className={s.sub}>
                    <span className="num">{t.pod.containersReady(pod.containers.ready, pod.containers.total)}</span>
                    <span>{pod.node ?? t.workload.noNode}</span>
                    {pod.address ? <span className="mono">{pod.address}</span> : null}
                    {pod.restarts ? <span className="num">{t.workload.restarts(pod.restarts)}</span> : null}
                </span>
                {used || version ? <span className={s.sub}>{version ? <b>{t.running.version(version.number)}</b> : null}{used ? <><span className="num">{t.pod.cpu} {format.cpu(used.cpu)}</span><span className="num">{t.pod.memory} {format.bytes(used.memory)}</span></> : null}</span> : null}
            </>
        )
    }
    return (
        <ul className={s.cards} data-many={many || undefined} aria-label={t.pod.choose}>
            {pods.map((pod: PodView) => (
                <li key={pod.name}>
                    {onChoose ? <button type="button" className={cx('ctl', s.card)} aria-pressed={pod.name === chosen} onClick={() => onChoose(pod.name)}>{inside(pod)}</button>
                        : <Link href={podHref(namespace, pod.name)} className={cx('ctl', s.card)}>{inside(pod)}</Link>}
                </li>
            ))}
        </ul>
    )
}

type Order = 'trouble' | 'cpu' | 'memory'

/**
 * What tells the pods of one workload apart: the end of their names
 */
const endOf = (pod: string, workload: string): string => pod.startsWith(`${workload}-`) ? pod.slice(workload.length + 1) : pod

/**
 * The pods of a workload beside the chosen one, one line each, so that many fit: those with a trouble first, or those that use the most
 */
export function PodRows({namespace, workload, pods, objects, usage, versions, chosen, onChoose}: Required<Pick<PodCardsProps, 'onChoose'>> & Omit<PodCardsProps, 'many' | 'onChoose'>) {
    const words: Words = useWords()
    const {t, reasons, format} = words
    const [order, setOrder] = useState<Order>('trouble')
    if (!pods.length) return <p className={s.none}>{t.workload.noPods}</p>
    const used = (pod: PodView, of: 'cpu' | 'memory'): number => usage.get(pod.name)?.[of] ?? -1
    const sorted: PodView[] = pods.toSorted((one: PodView, other: PodView) => order === 'trouble' ? MARKS.indexOf(one.mark) - MARKS.indexOf(other.mark) || one.name.localeCompare(other.name) : used(other, order) - used(one, order))
    const head = (id: Order, text: string) => <button type="button" className={cx('ctl', s.sort)} aria-pressed={order === id} onClick={() => setOrder(order === id ? 'trouble' : id)}>{text}{order === id ? <ArrowDown size={12} aria-hidden/> : null}</button>
    return (
        <div className={s.rows}>
            <div className={s.head} role="group" aria-label={t.pod.sort}><span>{t.pod.name}</span><span>{t.pod.node}</span>{head('cpu', t.pod.cpu)}{head('memory', t.pod.memory)}<span>{t.pod.age}</span></div>
            <ul aria-label={t.pod.choose}>
                {sorted.map((pod: PodView) => {
                    const one: PodUse | undefined = usage.get(pod.name)
                    const object: KubeObject | undefined = versions && (objects?.find(({metadata}: KubeObject) => metadata.name === pod.name) ?? orders().pod(namespace, pod.name))
                    const kept: string | undefined = versions && object && versionIn(object, workload)
                    const version: Revision | undefined = versions?.find(({keptIn}: Revision) => keptIn === kept)
                    const notes: string[] = [...pod.containers.ready < pod.containers.total ? [t.pod.containersReady(pod.containers.ready, pod.containers.total)] : [], ...pod.restarts ? [t.workload.restarts(pod.restarts)] : [], ...version ? [t.running.version(version.number)] : []]
                    return (
                        <li key={pod.name}>
                            <button type="button" className={cx('ctl', s.row)} aria-pressed={pod.name === chosen} onClick={() => onChoose(pod.name)} title={pod.name}>
                                <StatusMark mark={pod.mark} size={13}/>
                                <b className="mono"><MiddleText text={endOf(pod.name, workload)}/></b>
                                <span className={s.node}>{pod.node ?? t.workload.noNode}</span>
                                <span className="num">{one ? format.cpu(one.cpu) : '—'}</span>
                                <span className="num">{one ? format.bytes(one.memory) : '—'}</span>
                                <Age at={pod.created} className={s.age}/>
                                {pod.reason && pod.mark !== 'ok' || notes.length ? <small>{[...pod.reason && pod.mark !== 'ok' ? [reasons.text(pod.reason, words)] : [], ...notes].join(' · ')}</small> : null}
                            </button>
                        </li>
                    )
                })}
            </ul>
        </div>
    )
}
