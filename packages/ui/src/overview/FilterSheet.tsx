'use client'

import {Input} from 'react-aria-components/Input'
import {SearchField} from 'react-aria-components/SearchField'
import {Search} from 'lucide-react'
import type {NodeView} from 'shared'
import type {Grouping, NamespaceOverview} from 'shared/health'
import {useNodes, useNodeStates} from '../data/store'
import {useWords} from '../i18n'
import {signal} from '../lib/signal'
import {setLens, useLens} from '../shell/lens'
import {Check} from '../parts/Check'
import {Choice} from '../parts/Choice'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {Chips} from './Header'
import {editing, useMayLayer} from './LayerEditor'
import {showVacant, vacancy} from './vacancy'
import {active, type Density, type Filter} from './layout'
import s from './FilterSheet.module.css'

/**
 * Opened by a button in the bar of the page, by one in the header, or by the key
 */
export const filters = signal()

interface FilterSheetProps {
    overview: NamespaceOverview
    filter: Filter
    onFilter: (change: Partial<Filter>) => void
    density: Density
    onDensity: (density: Density) => void
    onGrouping: (grouping: Grouping) => void
}

/**
 * What stands in the header of a wide page, for a phone: filters, grouping, density, and the look through a node
 */
export function FilterSheet({overview, filter, onFilter, density, onDensity, onGrouping}: FilterSheetProps) {
    const {t} = useWords()
    const open: boolean = filters.use()
    const onClose = (): void => filters.set(false)
    const nodes: NodeView[] = useNodes()
    const lens: string | undefined = useLens()
    const states = useNodeStates()
    const may: boolean = useMayLayer(overview.namespace)
    const vacant: boolean = vacancy.use()
    return (
        <Window open={open} onClose={onClose} title={t.overview.view}>
            <div className={s.form}>
                <SearchField className={s.find} aria-label={t.overview.filter} value={filter.text} onChange={(text: string) => onFilter({text})} onSubmit={onClose}>
                    <Search size={17} strokeWidth={1.75} aria-hidden/><Input placeholder={t.overview.filterHint} enterKeyHint="done"/>
                </SearchField>
                <Chips overview={overview} filter={filter} onFilter={onFilter}/>
                <h3>{t.overview.grouping}</h3>
                <Choice wide label={t.overview.grouping} value={overview.grouping} onChange={onGrouping} options={(['layer', 'application', 'kind'] as Grouping[]).map((id: Grouping) => ({id, text: t.grouping[id]}))}/>
                {may ? <Push onPress={() => {
                    onClose()
                    editing.set(true)
                }}>{t.layers.title}</Push> : null}
                <h3>{t.overview.density}</h3>
                <Choice wide label={t.overview.density} value={density} onChange={onDensity} options={(['tiles', 'compact', 'folded'] as Density[]).map((id: Density) => ({id, text: t.density[id]}))}/>
                {overview.grouping === 'layer' ? <Check label={t.layers.showVacant} note={t.layers.showVacantNote} value={vacant} onChange={showVacant}/> : null}
                <h3>{t.lens.title}</h3>
                <div className={s.nodes} role="group" aria-label={t.lens.title}>
                    {nodes.map((node: NodeView) => <button key={node.name} type="button" aria-pressed={lens === node.name} onClick={() => setLens(lens === node.name ? undefined : node.name, true)}><StatusMark mark={states.get(node.name)?.mark ?? 'unknown'} size={13}/>{node.name}</button>)}
                </div>
                <div className={s.end}>
                    {active(filter) ? <Push onPress={() => onFilter({text: '', mark: undefined, kind: undefined})}>{t.overview.clear}</Push> : null}
                    <Push look="main" onPress={onClose}>{t.action.done}</Push>
                </div>
            </div>
        </Window>
    )
}
