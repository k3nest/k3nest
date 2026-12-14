'use client'

import {useState, type ReactNode} from 'react'
import {Link} from '../lib/Link'
import {ChevronDown, ChevronRight} from 'lucide-react'
import {MARKS, type ClusterOverview, type Mark, type NamespaceSummary, type Usage} from 'shared/health'
import {useSnapshot, useWanted} from '../data/store'
import type {Snapshot} from '../data/model'
import {cx} from '../lib/cx'
import {useClock} from '../lib/clock'
import {useScreen} from '../lib/size'
import {useWords} from '../i18n'
import {HealthLine} from '../parts/HealthLine'
import {StatusMark} from '../parts/StatusMark'
import {overviewHref} from '../shell/nav'
import {Band} from './Band'
import {Waiting} from './Empty'
import {Sentence, UsageLine} from './Header'
import s from './AllNamespaces.module.css'

const clusterOf = (snapshot: Snapshot): ClusterOverview | undefined => snapshot.cluster

function Changed({at}: { at: string }) {
    const {t, format} = useWords()
    const text: string = useClock((now: number) => now - Date.parse(at) < 86_400_000 ? t.namespaces.changed(format.ago(now - Date.parse(at))) : '')
    return <>{text}</>
}

function Line({one, name, onFold, open}: { one: NamespaceSummary, name?: ReactNode, onFold?: () => void, open?: boolean }) {
    const {t, format} = useWords()
    const body: ReactNode = (
        <>
            <StatusMark mark={one.mark} size={16} className={s.mark}/>
            <span className={s.name}>{name ?? one.name}</span>
            <span className={cx(s.total, 'num')}>{one.total}</span>
            <span className={s.health}>{one.total ? <HealthLine counts={one.counts} small/> : null}</span>
            <span className={s.state} data-needy={one.needy > 0 || undefined}>{one.needy ? t.overview.needyShort(one.needy) : !one.total ? t.namespaces.empty : one.counts.progress ? t.overview.moving(one.counts.progress) : t.mark.ok}</span>
            <span className={cx(s.usage, 'num')}>{one.usage ? format.cores(one.usage.cpu) : one.total ? '—' : ''}</span>
            <span className={cx(s.usage, 'num')}>{one.usage ? format.bytes(one.usage.memory) : one.total ? '—' : ''}</span>
            <span className={cx(s.changed, 'num')}>{one.changedAt ? <Changed at={one.changedAt}/> : null}</span>
            {onFold ? <ChevronDown className={s.chevron} data-open={open || undefined} size={16} aria-hidden/> : <ChevronRight className={s.chevron} size={16} aria-hidden/>}
        </>
    )
    return <li>{onFold ? <button type="button" className={s.line} aria-expanded={open} onClick={onFold}>{body}</button> : <Link className={s.line} href={overviewHref(one.name)}>{body}</Link>}</li>
}

/**
 * Several namespaces as if they were one, for the folded line of the system
 */
function together(all: NamespaceSummary[]): NamespaceSummary {
    const counts = Object.fromEntries(MARKS.map((mark: Mark) => [mark, all.reduce((sum: number, one: NamespaceSummary) => sum + one.counts[mark], 0)])) as Record<Mark, number>
    const usage: Usage | undefined = all.some((one: NamespaceSummary) => one.usage) ? {
        cpu: all.reduce((sum: number, one: NamespaceSummary) => sum + (one.usage?.cpu ?? 0), 0), memory: all.reduce((sum: number, one: NamespaceSummary) => sum + (one.usage?.memory ?? 0), 0)
    } : undefined
    return {
        name: '', system: true, total: all.reduce((sum: number, one: NamespaceSummary) => sum + one.total, 0), counts, usage,
        mark: MARKS.find((mark: Mark) => all.some((one: NamespaceSummary) => one.mark === mark)) ?? 'ok', needy: all.reduce((sum: number, one: NamespaceSummary) => sum + one.needy, 0)
    }
}

/**
 * Whether anything is wrong at all: everything that needs a person, and one line for each namespace
 */
export function AllNamespaces() {
    const {t} = useWords()
    useWanted('all')
    const cluster: ClusterOverview | undefined = useSnapshot(clusterOf)
    const {size, short} = useScreen()
    const narrow: boolean = size === 'compact' || short
    const own: NamespaceSummary[] = cluster?.namespaces.filter((one: NamespaceSummary) => !one.system) ?? []
    const system: NamespaceSummary[] = cluster?.namespaces.filter((one: NamespaceSummary) => one.system) ?? []
    const whole: NamespaceSummary = together(system)
    const [wanted, setWanted] = useState<boolean>()
    //Folded, unless something is broken in there
    const open: boolean = wanted ?? whole.needy > 0
    if (!cluster) return <Waiting/>
    //A sum of some of them would be no sum
    const usage: Usage | undefined = cluster.namespaces.every((one: NamespaceSummary) => one.usage || !one.total) ? together(cluster.namespaces).usage : undefined
    return (
        <div className={s.page}>
            <header className={s.top} data-narrow={narrow || undefined}>
                <div className={s.first}>
                    <Sentence total={cluster.total} needy={cluster.attention.length} counts={cluster.counts} short={narrow}/>
                    {usage && !narrow ? <UsageLine usage={usage}/> : null}
                </div>
                <HealthLine counts={cluster.counts}/>
            </header>
            <Band attention={cluster.attention} most={narrow ? 5 : 3}/>
            <ul className={s.list} aria-label={t.namespaces.all}>
                {own.map((one: NamespaceSummary) => <Line key={one.name} one={one}/>)}
                {system.length ? <Line one={whole} name={t.namespaces.system(system.length)} open={open} onFold={() => setWanted(!open)}/> : null}
                {open ? system.map((one: NamespaceSummary) => <Line key={one.name} one={one}/>) : null}
            </ul>
        </div>
    )
}
