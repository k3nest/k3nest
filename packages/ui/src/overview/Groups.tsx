'use client'

import {memo, useState, type CSSProperties, type KeyboardEvent} from 'react'
import {ChevronDown} from 'lucide-react'
import {MARKS, type Grouping, type Mark, type WorkloadKind, type WorkloadView} from 'shared/health'
import {cx} from '../lib/cx'
import {useWords, type Messages} from '../i18n'
import {HealthLine} from '../parts/HealthLine'
import {StatusMark} from '../parts/StatusMark'
import {active, fits, keyOf, type Density, type Filter, type Placed, type Zone} from './layout'
import {Tile, type Form, type TileProps} from './Tile'
import s from './Groups.module.css'

/**
 * The name of a group. A layer somebody invented has no words here: it is called what it was called
 */
export function groupName(key: string, grouping: Grouping, t: Messages): string {
    if (grouping === 'kind') return t.kind[key as WorkloadKind] ?? key
    if (grouping === 'layer') return (t.layer as Record<string, string>)[key] ?? key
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
    selected?: string
    leaving?: string
}

/**
 * A group on the map. What needs a person is in sight however dense the page is: a folded group shows it, and one line for
 * the rest
 */
export const ZoneView = memo(function ZoneView({zone, grouping, density, filter, narrow, low, changes, selected, leaving, ...acts}: ZoneProps) {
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
    const name: string = groupName(zone.key, grouping, t)
    const toggle = (): void => setWanted(!open)
    return (
        <section className={s.zone} style={{'--many': Math.min(zone.size, 12)} as CSSProperties} data-zone data-density={density} data-narrow={narrow || undefined} aria-label={name}>
            <header className={s.head}>
                {foldable && !filtering ? (
                    <button type="button" className={s.fold} aria-expanded={open} onClick={toggle}>
                        <ChevronDown className={s.arrow} size={16} strokeWidth={2} aria-hidden/>
                        <h3 className={s.title}>{name}</h3>
                    </button>
                ) : <h3 className={s.title}>{name}</h3>}
                <span className={cx(s.total, 'num')}>{total}</span>
                {foldable && loud ? <span className={s.tiny}><HealthLine counts={zone.counts} small/></span> : null}
                {density === 'folded' || narrow && foldable ? (
                    <span className={cx(s.counts, 'num')}>
                        {loud ? MARKS.filter((mark: Mark) => zone.counts[mark] && (mark !== 'ok' || !narrow) && mark !== 'idle').map((mark: Mark) => <span key={mark}>{zone.counts[mark]}<StatusMark mark={mark} size={12}/></span>) : t.overview.allWell}
                    </span>
                ) : null}
            </header>
            {places.length ? (
                <ul className={s.tiles} onFocus={(event) => setStop((event.target as HTMLElement).closest<HTMLElement>('[data-key]')?.dataset.key)}>
                    {places.map(({workload, gone}: Placed) => {
                        const key: string = keyOf(workload)
                        return <Tile key={key} {...acts} workload={workload} gone={gone} form={formOf(workload)} tabIndex={key === focused ? 0 : -1} selected={selected === key} leaving={leaving === key}
                            faint={fading && !fits(workload, filter)} flash={changes.get(key)}/>
                    })}
                </ul>
            ) : null}
            {foldable && !open && !filtering && places.length && calm ? <button type="button" className={cx(s.rest, 'num')} onClick={toggle}><StatusMark mark="ok" size={12} silent/>{t.overview.wellToo(calm)}<ChevronDown size={14} aria-hidden/></button> : null}
        </section>
    )
})

/**
 * Opening the inspector takes room from the map. Each group keeps its share of the width, and as many columns as it has:
 * the tiles get a little narrower, and none of them goes to another place
 */
export function hold(map: HTMLElement): void {
    for (const zone of map.querySelectorAll<HTMLElement>('[data-zone]')) {
        const list: HTMLElement | null = zone.querySelector('ul')
        zone.style.setProperty('--basis', `calc(${100 * zone.offsetWidth / zone.parentElement!.offsetWidth}% - 3px)`)
        list?.style.setProperty('--columns', String(getComputedStyle(list).gridTemplateColumns.split(' ').length))
        list?.style.setProperty('--least', '0px')
    }
}

export function release(map: HTMLElement): void {
    for (const each of map.querySelectorAll<HTMLElement>('[data-zone], [data-zone] ul')) for (const name of ['--basis', '--columns', '--least']) each.style.removeProperty(name)
}

/**
 * All groups, in one or two columns
 */
export function Groups({sides, ...rest}: Omit<ZoneProps, 'zone'> & { sides: Zone[][] }) {
    return (
        <div className={s.groups} data-sides={sides.length} onKeyDown={steer}>
            {sides.map((zones: Zone[], i: number) => (
                <div key={i} className={s.side}>
                    {zones.map((zone: Zone) => <ZoneView key={zone.key} zone={zone} {...rest}/>)}
                </div>
            ))}
        </div>
    )
}
