'use client'

import {useState, type ReactNode} from 'react'
import {Search, X} from 'lucide-react'
import {Input} from 'react-aria-components/Input'
import {SearchField} from 'react-aria-components/SearchField'
import {MARKS, type KubeObject, type PodView} from 'shared/health'
import {versionIn, type Revision} from '../change/orders'
import {orders} from '../data/store'
import type {PodUse} from '../data/usage'
import {cx} from '../lib/cx'
import {Link} from '../lib/Link'
import {useWords, type Words} from '../i18n'
import {Age} from '../parts/Age'
import {MiddleText} from '../parts/MiddleText'
import {IconPush} from '../parts/Push'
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

/**
 * From so many on they can be looked for, as in Kuboard v4
 */
const FINDABLE: number = 6

/**
 * The pods of a workload beside the chosen one, as in Kuboard v3 and v4: two lines each, the whole name first, those with a trouble first.
 * Many can be looked for by name, node or address
 */
export function PodRows({namespace, workload, pods, objects, usage, versions, chosen, onChoose}: Required<Pick<PodCardsProps, 'onChoose'>> & Omit<PodCardsProps, 'many' | 'onChoose'>) {
    const words: Words = useWords()
    const {t, reasons, format} = words
    const [text, setText] = useState<string>('')
    if (!pods.length) return <p className={s.none}>{t.workload.noPods}</p>
    const wanted: string = text.trim().toLowerCase()
    const sorted: PodView[] = pods.toSorted((one: PodView, other: PodView) => MARKS.indexOf(one.mark) - MARKS.indexOf(other.mark) || one.name.localeCompare(other.name))
    const found: PodView[] = wanted ? sorted.filter(({name, node, address}: PodView) => [name, node, address].some((value: string | undefined) => value?.toLowerCase().includes(wanted))) : sorted
    return (
        <div className={s.rows}>
            {pods.length >= FINDABLE ? (
                <SearchField className={s.find} aria-label={t.pod.find} value={text} onChange={setText}>
                    <Search size={15} strokeWidth={1.75} aria-hidden/>
                    <Input placeholder={t.pod.find}/>
                    {text ? <IconPush icon={X} size={14} label={t.overview.clear} slot={null} onPress={() => setText('')}/> : null}
                </SearchField>
            ) : null}
            {found.length ? <ul aria-label={t.pod.choose}>
                {found.map((pod: PodView) => {
                    const one: PodUse | undefined = usage.get(pod.name)
                    const object: KubeObject | undefined = versions && (objects?.find(({metadata}: KubeObject) => metadata.name === pod.name) ?? orders().pod(namespace, pod.name))
                    const kept: string | undefined = versions && object && versionIn(object, workload)
                    const version: Revision | undefined = versions?.find(({keptIn}: Revision) => keptIn === kept)
                    const notes: string[] = [...pod.containers.ready < pod.containers.total ? [t.pod.containersReady(pod.containers.ready, pod.containers.total)] : [], ...pod.restarts ? [t.workload.restarts(pod.restarts)] : [], ...version ? [t.running.version(version.number)] : []]
                    return (
                        <li key={pod.name}>
                            <button type="button" className={cx('ctl', s.row)} aria-pressed={pod.name === chosen} onClick={() => onChoose(pod.name)}>
                                <span className={s.top}><StatusMark mark={pod.mark} size={13}/><b className="mono">{pod.name}</b><Age at={pod.created} className={s.age}/></span>
                                {pod.reason && pod.mark !== 'ok' ? <span className={s.why}>{reasons.text(pod.reason, words)}</span> : null}
                                <span className={s.sub}>
                                    <span>{pod.node ?? t.workload.noNode}</span>
                                    {pod.address ? <span className="mono">{pod.address}</span> : null}
                                    {one ? <><span className="num">{t.pod.cpu} {format.cpu(one.cpu)}</span><span className="num">{t.pod.memory} {format.bytes(one.memory)}</span></> : null}
                                    {notes.map((note: string) => <span key={note}>{note}</span>)}
                                </span>
                            </button>
                        </li>
                    )
                })}
            </ul> : <p className={s.none}>{t.overview.nothingFits}</p>}
        </div>
    )
}
