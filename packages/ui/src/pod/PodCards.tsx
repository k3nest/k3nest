'use client'

import type {ReactNode} from 'react'
import type {KubeObject, PodView} from 'shared/health'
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
