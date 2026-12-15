'use client'

import {memo, useMemo, useState, type KeyboardEvent, type ReactNode} from 'react'
import {ChevronDown} from 'lucide-react'
import {columnOf, DEFAULT_LAYER, MARKS, type Grouping, type LayerColumn, type LayerSpec, type Mark, type WorkloadKind, type WorkloadView} from 'shared/health'
import {cx} from '../lib/cx'
import {useWords, type Messages} from '../i18n'
import {HealthLine} from '../parts/HealthLine'
import {StatusMark} from '../parts/StatusMark'
import {active, fits, keyOf, type Density, type Filter, type Placed, type Zone} from './layout'
import {NamedIcon} from '../icons/NamedIcon'
import {nameOfLayer} from './layers'
import {Tile, type Form, type TileProps} from './Tile'
import s from './Groups.module.css'

/**
 * The name of a group. A layer somebody invented has no words here: it is called what it was called
 */
export function groupName(key: string, grouping: Grouping, layers: readonly LayerSpec[], t: Messages): string {
    if (grouping === 'kind') return t.kind[key as WorkloadKind] ?? key
    if (grouping === 'layer') return nameOfLayer(key, layers, t)
    return key || t.overview.noApplication
}

/**
 * Arrow keys in the map: each group is one stop for Tab, the arrows move in it and on to the next one, by what stands where
 */
function steer(event: KeyboardEvent<HTMLElement>): void {
    const from: HTMLElement | null = (event.target as HTMLElement).closest('[data-tile]')
    if (!from || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
    const all: HTMLElement[] = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-tile]')]
    const at: number = all.indexOf(from)
    let to: HTMLElement | undefined
    if (event.key === 'ArrowLeft') to = all[at - 1]
    else if (event.key === 'ArrowRight') to = all[at + 1]
    else if (event.key === 'Home') to = all[0]
    else if (event.key === 'End') to = all.at(-1)
    else {
        const here: DOMRect = from.getBoundingClientRect()
        const sign: number = event.key === 'ArrowDown' ? 1 : -1
        let best: number = Infinity
        for (const each of all) {
            const there: DOMRect = each.getBoundingClientRect()
            const down: number = sign * (there.top - here.top)
            if (down < 4) continue
            //The nearest row first, in it the nearest column
            const far: number = down * 10 + Math.abs(there.left - here.left)
            if (far < best) [best, to] = [far, each]
        }
    }
    if (!to) return
    event.preventDefault()
    to.focus()
    to.scrollIntoView({block: 'nearest'})
}

const SHELF: number = 12

interface ZoneProps extends Pick<TileProps, 'onOpen' | 'onActions' | 'onLogs'> {
    zone: Zone
    grouping: Grouping
    layers: readonly LayerSpec[]
    density: Density
    filter: Filter
    /**
     * In a narrow page rows over the whole width, without boxes
     */
    narrow: boolean
    /**
     * A phone sideways: one line each, as there is hardly any height
     */
    low: boolean
    changes: Map<string, number>
    leaving?: string
    /**
     * It stands at the side of the others: its name above what is in it, one tile below the other
     */
    beside?: boolean
}

/**
 * A group on the map. What needs a person is in sight however dense the page is: a folded group shows it, and one line for
 * the rest
 */
export const ZoneView = memo(function ZoneView({zone, grouping, layers, density, filter, narrow, low, changes, leaving, beside: aside, ...acts}: ZoneProps) {
    const {t} = useWords()
    const [wanted, setWanted] = useState<boolean>()
    const [stop, setStop] = useState<string>()
    const filtering: boolean = active(filter)
    const total: number = zone.places.filter((place: Placed) => !place.gone).length
    const loud: boolean = zone.counts.failed + zone.counts.warning + zone.counts.unknown + zone.counts.progress > 0
    const foldable: boolean = density === 'folded' || narrow && total > SHELF && !loud
    const open: boolean = wanted ?? !foldable
    const fading: boolean = filtering && density === 'tiles' && !narrow

    let places: Placed[] = zone.places
    if (filtering && !fading) places = places.filter((place: Placed) => !place.gone && fits(place.workload, filter))
    else if (foldable && !open) places = places.filter((place: Placed) => !place.gone && place.workload.mark !== 'ok' && place.workload.mark !== 'idle')
    if (filtering && !places.length) return null

    const focused: string | undefined = places.some((place: Placed) => keyOf(place.workload) === stop) ? stop : places.length ? keyOf(places[0].workload) : undefined
    const formOf = (one: WorkloadView): Form => narrow ? low ? 'short' : density === 'tiles' || one.reason && one.mark !== 'idle' && one.mark !== 'ok' ? 'row' : 'short' : density === 'tiles' ? 'tile' : 'line'
    const calm: number = zone.counts.ok + zone.counts.idle
    const name: string = groupName(zone.key, grouping, layers, t)
    const toggle = (): void => setWanted(!open)
    //Where there is room the name stands beside what is in the layer, as on a drawing
    const beside: boolean = !narrow && density !== 'folded' && !aside
    const icon: string | undefined = grouping === 'layer' ? layers.find(({id}: LayerSpec) => id === zone.key)?.icon : undefined
    const picture: ReactNode = icon ? <NamedIcon name={icon} size={beside || aside ? 20 : 17} className={s.icon}/> : null
    const worst: Mark = MARKS.find((mark: Mark) => zone.counts[mark] > 0) ?? 'ok'
    return (
        <section className={s.zone} data-zone data-density={density} data-narrow={narrow || undefined} data-beside={aside || undefined} data-vacant={!total || undefined} data-icon={(beside || aside) && !!icon || undefined} aria-label={name}>
            <header className={s.head}>
                {foldable && !filtering ? (
                    <button type="button" className={s.fold} aria-expanded={open} onClick={toggle}>
                        <ChevronDown className={s.arrow} size={16} strokeWidth={2} aria-hidden/>
                        {picture}<h3 className={s.title}>{name}</h3>
                    </button>
                ) : <>{picture}<h3 className={s.title}>{name}</h3></>}
                <span className={cx(s.total, 'num')}>{total}</span>
                {(beside || aside) && worst !== 'ok' && worst !== 'idle' ? <span className={cx(s.state, 'num')} data-state={worst}><StatusMark mark={worst} size={12} silent/>{t.overview.ofMark(zone.counts[worst], t.mark[worst])}</span> : null}
                {foldable && loud ? <span className={s.tiny}><HealthLine counts={zone.counts} small/></span> : null}
                {total && (density === 'folded' || narrow && foldable) ? (
                    <span className={cx(s.counts, 'num')}>
                        {loud ? MARKS.filter((mark: Mark) => zone.counts[mark] && (mark !== 'ok' || !narrow) && mark !== 'idle').map((mark: Mark) => <span key={mark}>{zone.counts[mark]}<StatusMark mark={mark} size={12}/></span>) : t.overview.allWell}
                    </span>
                ) : null}
            </header>
            {places.length ? (
                <ul className={s.tiles} onFocus={(event) => setStop((event.target as HTMLElement).closest<HTMLElement>('[data-key]')?.dataset.key)}>
                    {places.map(({workload, gone}: Placed) => {
                        const key: string = keyOf(workload)
                        return <Tile key={key} {...acts} workload={workload} gone={gone} form={formOf(workload)} tabIndex={key === focused ? 0 : -1} leaving={leaving === key}
                            faint={fading && !fits(workload, filter)} flash={changes.get(key)}/>
                    })}
                </ul>
            ) : total ? null : <p className={s.vacant}>{t.layers.vacant}</p>}
            {foldable && !open && !filtering && places.length && calm ? <button type="button" className={cx(s.rest, 'num')} onClick={toggle}><StatusMark mark="ok" size={12} silent/>{t.overview.wellToo(calm)}<ChevronDown size={14} aria-hidden/></button> : null}
        </section>
    )
})

const nothingIn = (key: string): Zone => ({key, places: [], size: 0, counts: {failed: 0, warning: 0, unknown: 0, progress: 0, ok: 0, idle: 0}})

interface GroupsProps extends Omit<ZoneProps, 'zone' | 'beside'> {
    zones: Zone[]
    /**
     * Whether there is room for layers beside each other
     */
    columns: boolean
    /**
     * Whether those in which nothing runs are shown as well
     */
    vacant: boolean
}

/**
 * All groups. Layers stand as on a drawing of the application: the way of a request goes down the middle, and beside it stands
 * what serves several of them. Where there is no room for that, all are below each other
 */
export function Groups({zones: there, columns: roomy, vacant, ...rest}: GroupsProps) {
    const {grouping, layers} = rest
    const zones: Zone[] = useMemo(() => {
        if (grouping !== 'layer' || !vacant) return there
        const all: Zone[] = layers.map(({id}: LayerSpec) => there.find((zone: Zone) => zone.key === id) ?? nothingIn(id))
        //Layers that only a label knows come before the default one at the end, as without the empty ones
        return all.toSpliced(layers.at(-1)?.id === DEFAULT_LAYER ? -1 : all.length, 0, ...there.filter((zone: Zone) => !layers.some(({id}: LayerSpec) => id === zone.key)))
    }, [there, layers, grouping, vacant])
    const placeOf = ({key}: Zone): LayerColumn => columnOf(layers.find(({id}: LayerSpec) => id === key) ?? {id: key})
    //Nothing can stand beside an empty middle
    const columns: boolean = roomy && zones.some((zone: Zone) => placeOf(zone) === 'middle')
    const at = (column: LayerColumn): Zone[] => columns ? zones.filter((zone: Zone) => placeOf(zone) === column) : column === 'middle' ? zones : []
    const [left, middle, right] = [at('left'), at('middle'), at('right')]
    const side = (all: Zone[]): ReactNode => all.length ? <div className={s.side}>{all.map((zone: Zone) => <ZoneView key={zone.key} zone={zone} beside {...rest}/>)}</div> : null
    return (
        <div className={s.board} data-left={left.length > 0 || undefined} data-right={right.length > 0 || undefined} onKeyDown={steer}>
            {side(left)}
            <div className={s.groups}>
                {middle.map((zone: Zone) => <ZoneView key={zone.key} zone={zone} {...rest}/>)}
            </div>
            {side(right)}
        </div>
    )
}
