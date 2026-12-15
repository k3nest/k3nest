'use client'

import type {Ref} from 'react'
import {Link} from '../lib/Link'
import {SearchField} from 'react-aria-components/SearchField'
import {Input} from 'react-aria-components/Input'
import {ChevronDown, Layers, ListFilter, ScanEye, Search, SlidersHorizontal, X} from 'lucide-react'
import type {Reason} from 'shared'
import type {Grouping, Mark, NamespaceOverview, NamespaceSummary, Usage, WorkloadGroup} from 'shared/health'
import {cx} from '../lib/cx'
import {useTrouble} from '../data/store'
import {useWords, type Messages, type Words} from '../i18n'
import {HealthLine} from '../parts/HealthLine'
import {MenuPush} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {setLens, useLens} from '../shell/lens'
import {overviewHref} from '../shell/nav'
import {useCarried} from '../shell/NestStrip'
import {editing, useMayLayer} from './LayerEditor'
import {showVacant, vacancy} from './vacancy'
import type {Density, Filter} from './layout'
import s from './Header.module.css'

/**
 * How it stands, in one sentence. Nobody has to add up numbers
 */
export function Sentence({total, needy, counts, short}: { total: number, needy: number, counts: Record<Mark, number>, short?: boolean }) {
    const {t} = useWords()
    const state: string = needy ? (short ? t.overview.needyShort : t.overview.needy)(needy) : counts.progress ? t.overview.moving(counts.progress) : t.overview.allWell
    const mark: Mark = needy ? counts.failed ? 'failed' : 'warning' : counts.progress ? 'progress' : 'ok'
    return (
        <p className={s.sentence} role="status">
            {short ? null : <span className={s.total}>{t.overview.total(total)}</span>}
            <span className={s.state}><StatusMark mark={mark} size={short ? 17 : 16} silent/>{state}</span>
        </p>
    )
}

/**
 * What is used, with a bar where there is a limit
 */
export function UsageLine({usage}: { usage: Usage }) {
    const {t, format} = useWords()
    const part = (name: string, text: string, used: number, limit?: number) => (
        <span className={s.usage} title={limit ? `${Math.round(100 * used / limit)} %` : undefined}>
            <span className={s.label}>{name}</span>{text}
            {limit ? <i className={s.meter} data-full={used / limit > .9 || undefined}><i style={{width: `${Math.min(100, 100 * used / limit)}%`}}/></i> : null}
        </span>
    )
    return (
        <p className={cx(s.usages, 'num')}>
            {part(t.overview.cpu, format.cores(usage.cpu), usage.cpu, usage.cpuLimit)}
            {part(t.overview.memory, format.bytes(usage.memory), usage.memory, usage.memoryLimit)}
        </p>
    )
}

interface HeaderProps {
    overview: NamespaceOverview
    filter: Filter
    onFilter: (change: Partial<Filter>) => void
    density: Density
    onDensity: (density: Density) => void
    onGrouping: (grouping: Grouping) => void
    narrow: boolean
    field: Ref<HTMLInputElement>
    onFilterSheet: () => void
    /**
     * How many fit the filter, while there is one
     */
    found?: number
    onFind: () => void
}

const nameOfKind = (kind: NonNullable<Filter['kind']>, t: Messages): string => kind === 'jobs' ? t.overview.jobs : kind === 'instances' ? t.overview.instances : t.kindShort[kind]

function kindsOf(overview: NamespaceOverview): [NonNullable<Filter['kind']>, number][] {
    const counts: Map<NonNullable<Filter['kind']>, number> = new Map()
    for (const group of overview.groups) {
        for (const {kind} of group.workloads) {
            const key: NonNullable<Filter['kind']> = kind === 'Job' || kind === 'CronJob' ? 'jobs' : kind
            counts.set(key, (counts.get(key) ?? 0) + 1)
        }
    }
    if (overview.instances) counts.set('instances', overview.instances.length)
    const order: NonNullable<Filter['kind']>[] = ['Deployment', 'StatefulSet', 'DaemonSet', 'jobs', 'instances']
    return counts.size > 1 ? order.filter((kind) => counts.has(kind)).map((kind) => [kind, counts.get(kind)!]) : []
}

/**
 * The buttons that filter: everything, what needs a person, the kinds
 */
export function Chips({overview, filter, onFilter}: Pick<HeaderProps, 'overview' | 'filter' | 'onFilter'>) {
    const {t} = useWords()
    const {failed, warning, unknown} = overview.counts
    const needy: number = failed + warning + unknown
    const chip = (key: string, text: string, count: number, on: boolean, act: () => void, mark?: Mark) => (
        <button key={key} type="button" className={cx('ctl', s.chip)} aria-pressed={on} onClick={act}>
            {mark ? <StatusMark mark={mark} size={12} silent/> : null}{text}<span className="num">{count}</span>
        </button>
    )
    return (
        <div className={s.chips} role="group" aria-label={t.overview.filter}>
            {chip('all', t.overview.all, overview.total, !filter.mark && !filter.kind, () => onFilter({mark: undefined, kind: undefined}))}
            {needy ? chip('needy', t.overview.needing, needy, filter.mark === 'needy', () => onFilter({mark: filter.mark === 'needy' ? undefined : 'needy'}), failed ? 'failed' : 'warning') : null}
            {filter.mark && filter.mark !== 'needy' ? chip('mark', t.mark[filter.mark], overview.counts[filter.mark], true, () => onFilter({mark: undefined}), filter.mark) : null}
            {kindsOf(overview).map(([kind, count]) => chip(kind, nameOfKind(kind, t), count, filter.kind === kind, () => onFilter({kind: filter.kind === kind ? undefined : kind})))}
        </div>
    )
}

/**
 * The head of the overview: the sentence, the line that shows how everything stands, and the filters
 */
export function Header({overview, filter, onFilter, density, onDensity, onGrouping, narrow, field, onFilterSheet, found, onFind}: HeaderProps) {
    const {t} = useWords()
    const vacant: boolean = vacancy.use()
    const pick = (mark: Mark): void => onFilter({mark: filter.mark === mark ? undefined : mark})
    const line: Mark | undefined = filter.mark === 'needy' ? undefined : filter.mark
    const may: boolean = useMayLayer(overview.namespace)
    if (narrow) {
        return (
            <header className={s.header} data-narrow>
                <div className={s.first}>
                    <Sentence total={overview.total} needy={overview.attention.length} counts={overview.counts} short/>
                    <span className={cx(s.small, 'num')}>{t.overview.workloads(overview.total)}</span>
                </div>
                <HealthLine counts={overview.counts} picked={line} onPick={pick}/>
                {filter.mark || filter.kind || filter.text ? (
                    <div className={s.picked}>
                        <button type="button" className={s.chip} aria-pressed onClick={onFilterSheet}><ListFilter size={14} aria-hidden/>
                            {[filter.mark && (filter.mark === 'needy' ? t.overview.needing : t.mark[filter.mark]), filter.kind && nameOfKind(filter.kind, t), filter.text && `“${filter.text}”`].filter(Boolean).join(' · ')}
                        </button>
                        <button type="button" className={cx('ctl', s.clear)} aria-label={t.overview.clear} onClick={() => onFilter({mark: undefined, kind: undefined, text: ''})}><X size={16} aria-hidden/></button>
                    </div>
                ) : null}
            </header>
        )
    }
    return (
        <header className={s.header}>
            <div className={s.first}>
                <Sentence total={overview.total} needy={overview.attention.length} counts={overview.counts}/>
                {overview.usage ? <UsageLine usage={overview.usage}/> : null}
            </div>
            <HealthLine counts={overview.counts} picked={line} onPick={pick}/>
            <div className={s.tools}>
                <Chips overview={overview} filter={filter} onFilter={onFilter}/>
                <SearchField className={s.find} aria-label={t.overview.filter} value={filter.text} onChange={(text: string) => onFilter({text})} onSubmit={onFind}>
                    <Search size={15} strokeWidth={1.75} aria-hidden/>
                    <Input ref={field} placeholder={t.overview.filterHint}/>
                    {filter.text ? <span className="num" role="status">{found}</span> : <kbd aria-hidden>/</kbd>}
                </SearchField>
                <IconPush icon={SlidersHorizontal} label={t.overview.view} className={s.view} onPress={onFilterSheet}/>
                <span className={s.menus}>
                    {may ? <Push small look="quiet" icon={Layers} onPress={() => editing.set(true)}>{t.layers.title}</Push> : null}
                    <MenuPush label={t.overview.grouping} placement="bottom end" picked={[overview.grouping]}
                        trigger={<Push small look="quiet">{t.overview.grouping}: {t.grouping[overview.grouping]}<ChevronDown size={14} aria-hidden/></Push>}
                        sections={[
                            {items: (['layer', 'application', 'kind'] as Grouping[]).map((each: Grouping) => ({id: each, text: t.grouping[each], note: t.groupingNote[each], act: () => onGrouping(each)}))}
                        ]}/>
                    <MenuPush label={t.overview.density} placement="bottom end" picked={[density, ...vacant ? ['vacant'] : []]}
                        trigger={<Push small look="quiet">{t.overview.density}<ChevronDown size={14} aria-hidden/></Push>}
                        sections={[{items: (['tiles', 'compact', 'folded'] as Density[]).map((each: Density) => ({id: each, text: t.density[each], note: t.densityNote[each], act: () => onDensity(each)}))}, ...overview.grouping === 'layer' ? [{items: [{id: 'vacant', text: t.layers.showVacant, note: t.layers.showVacantNote, act: () => showVacant(!vacant)}]}] : []]}/>
                </span>
            </div>
        </header>
    )
}

/**
 * That the page is seen through a node, and the way back. With a mouse that ends by itself, after a choice it does not
 */
export function Lens() {
    const {t} = useWords()
    const node: string | undefined = useLens()
    const {here, only} = useCarried(node ?? '')
    if (!node) return null
    return (
        <p className={s.lens} role="status">
            <ScanEye size={16} strokeWidth={1.75} aria-hidden/>
            <span><b>{node}</b> {t.lens.here(here)}{only ? `, ${t.lens.only(only)}` : ''}</span>
            <button type="button" className="ctl" aria-label={t.lens.off} onClick={() => setLens(undefined, true)}><X size={16} aria-hidden/></button>
        </p>
    )
}

/**
 * What could not be read when the page was made: what is empty because of it is not known to be empty
 */
export function Missing({namespace}: { namespace: string }) {
    const words: Words = useWords()
    const {t, format} = words
    const trouble = Object.entries(useTrouble(namespace)) as [keyof Messages['missing']['of'], Reason][]
    if (!trouble.length) return null
    const why: string[] = [...new Set(trouble.map(([, reason]: [unknown, Reason]) => words.reasons.text(reason, words)))]
    return <p className={s.missing} role="status"><StatusMark mark="unknown" size={14} silent/>{t.missing.title(format.list(trouble.map(([list]) => t.missing.of[list])), why.join(' · '))}</p>
}

/**
 * That something is wrong in another namespace, in one line. Only when it is
 */
export function Elsewhere({names, summaries}: { names: string[], summaries: NamespaceSummary[] }) {
    const {t} = useWords()
    if (!names.length) return null
    const worst: boolean = names.some((name: string) => summaries.find((each: NamespaceSummary) => each.name === name)?.mark === 'failed')
    return (
        <p className={s.elsewhere}>
            <StatusMark mark={worst ? 'failed' : 'warning'} size={14} silent/>
            <span>{t.overview.elsewhere(names.length)}</span>
            {names.slice(0, 4).map((name: string) => <Link key={name} href={overviewHref(name)}>{name}</Link>)}
            {names.length > 4 ? <Link href="/cluster/">{t.overview.others(names.length - 4)}</Link> : null}
        </p>
    )
}

export function countOf(groups: WorkloadGroup[]): number {
    return groups.reduce((sum: number, group: WorkloadGroup) => sum + group.workloads.length, 0)
}
