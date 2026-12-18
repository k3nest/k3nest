'use client'

import {useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent} from 'react'
import {useWords} from '../i18n'
import s from './UsageLine.module.css'

/**
 * A line the values may not cross, or should not: what is requested, the limit, what a node has
 */
export interface Reference {
    name: string
    value: number
}

export interface UsageLineProps {
    /**
     * What it shows, read out and in the tip
     */
    label: string
    at: readonly number[]
    values: readonly (number | null)[]
    /**
     * How often it was measured: a longer pause is a gap in the line
     */
    every: number
    text: (value: number) => string
    references?: readonly Reference[]
    /**
     * The least top of the axis, so that what is nearly nothing looks so
     */
    least: number
    /**
     * Only the line, in a figure that says its number beside it: its shape between the least and the most, without the area under it
     */
    compact?: boolean
}

const PAD = {top: 8, right: 8, bottom: 20, left: 50}

/**
 * The least top of an axis of each: 10m of a core, 1 MiB
 */
export const LEAST: Readonly<Record<'cpu' | 'memory', number>> = {cpu: .01, memory: 1024 ** 2}

/**
 * A round number at or above a value, for the top of the axis
 */
function roof(value: number): number {
    if (value <= 0) return 1
    const power: number = 10 ** Math.floor(Math.log10(value))
    return ([1, 2, 2.5, 5, 10].find((step: number) => step * power >= value) ?? 10) * power
}

/**
 * How much was used over the last hours: a line with a light area under it, and a hairline that follows the pointer to the time
 * nearest to it. Drawn by hand: the pages have no library for charts
 */
export function UsageLine({label, at, values, every, text, references = [], least, compact}: UsageLineProps) {
    const {t, format} = useWords()
    const box = useRef<HTMLDivElement>(null)
    const [width, setWidth] = useState<number>(0)
    const [pointed, setPointed] = useState<number>()
    useLayoutEffect(() => {
        const element: HTMLDivElement | null = box.current
        if (!element) return
        const watch: ResizeObserver = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)))
        watch.observe(element)
        return () => watch.disconnect()
    }, [])
    const known: number[] = values.flatMap((value: number | null) => value === null ? [] : [value])
    if (at.length < 2 || known.length < 2) return <div ref={box} className={s.chart}><p className={s.none}>{t.usage.none}</p></div>
    const height: number = compact ? 40 : 132
    const pad = compact ? {top: 3, right: 2, bottom: 3, left: 2} : PAD
    const most: number = Math.max(...known)
    //A limit far above what is used would flatten the line: it is drawn where it is near
    const near: readonly Reference[] = compact ? [] : references.filter(({value}: Reference) => value <= Math.max(most * 2, least))
    const top: number = roof(Math.max(most, least, ...near.map(({value}: Reference) => value)) * 1.05)
    const low: number = compact ? Math.min(...known) : 0
    const high: number = compact ? Math.max(most, low + least) : top
    //From the first time anything was measured: before it there is nothing to see
    const start: number = values.findIndex((value: number | null) => value !== null)
    const [first, last] = [at[start], at[at.length - 1]]
    const x = (time: number): number => pad.left + (last === first ? 0 : (time - first) / (last - first)) * Math.max(0, width - pad.left - pad.right)
    const y = (value: number): number => pad.top + (1 - (value - low) / (high - low)) * (height - pad.top - pad.bottom)
    //Each stretch without a gap is a line of its own
    const stretches: [number, number][][] = []
    values.forEach((value: number | null, i: number) => {
        if (value === null) return
        const point: [number, number] = [x(at[i]), y(value)]
        const previous: number = i ? at[i - 1] : NaN
        if (!stretches.length || values[i - 1] === null || values[i - 1] === undefined || at[i] - previous > 2.5 * every) stretches.push([point])
        else stretches.at(-1)!.push(point)
    })
    const line = (points: [number, number][]): string => points.map(([px, py], i: number) => `${i ? 'L' : 'M'}${px.toFixed(1)},${py.toFixed(1)}`).join('')
    const base: number = y(0)
    const now: number | undefined = known.at(-1)
    const choose = (index: number | undefined): void => setPointed(index === undefined ? undefined : Math.max(start, Math.min(at.length - 1, index)))
    const follow = (event: PointerEvent<SVGSVGElement>): void => {
        const left: number = event.currentTarget.getBoundingClientRect().left
        const time: number = first + (event.clientX - left - pad.left) / Math.max(1, width - pad.left - pad.right) * (last - first)
        let best: number = start
        at.forEach((one: number, i: number) => {
            if (i >= start && Math.abs(one - time) < Math.abs(at[best] - time)) best = i
        })
        choose(best)
    }
    const keys = (event: KeyboardEvent<HTMLDivElement>): void => {
        const step: Record<string, number> = {ArrowLeft: -1, ArrowRight: 1, Home: -at.length, End: at.length}
        if (!(event.key in step)) return
        event.preventDefault()
        choose((pointed ?? at.length - 1) + step[event.key])
    }
    const chosen: number | null | undefined = pointed === undefined ? undefined : values[pointed]
    //The same minute twice says nothing
    const times: number[] = [first, (first + last) / 2, last].filter((time: number, i: number, all: number[]) => !i || format.hour(time) !== format.hour(all[i - 1]))
    const summary: string = t.usage.summary(label, format.span(last - first), text(Math.min(...known)), text(most), now === undefined ? '—' : text(now))
    return (
        <div ref={box} className={s.chart} data-compact={compact || undefined} tabIndex={0} role="img" aria-label={summary} onKeyDown={keys} onBlur={() => choose(undefined)} onFocus={() => pointed === undefined && choose(at.length - 1)}>
            {width ? (
                <svg width={width} height={height} onPointerMove={follow} onPointerLeave={() => choose(undefined)} aria-hidden>
                    {compact ? null : [0, top / 2, top].map((tick: number) => (
                        <g key={tick}>
                            <line className={s.grid} x1={pad.left} x2={width - pad.right} y1={y(tick)} y2={y(tick)}/>
                            <text className={s.tick} x={pad.left - 6} y={y(tick)} dy="0.32em" textAnchor="end">{text(tick)}</text>
                        </g>
                    ))}
                    {compact ? null : times.map((time: number) => (
                        <text key={time} className={s.tick} x={x(time)} y={height - 4} textAnchor={time === first ? 'start' : time === last ? 'end' : 'middle'}>{format.hour(time)}</text>
                    ))}
                    {near.map(({name, value}: Reference) => (
                        <g key={name}>
                            <line className={s.reference} x1={pad.left} x2={width - pad.right} y1={y(value)} y2={y(value)}/>
                            {compact ? null : <text className={s.tick} x={width - pad.right - 2} y={y(value) - 4} textAnchor="end">{name} {text(value)}</text>}
                        </g>
                    ))}
                    {stretches.map((points: [number, number][], i: number) => (
                        <g key={i}>
                            {compact ? null : <path className={s.area} d={`${line(points)}L${points.at(-1)![0].toFixed(1)},${base}L${points[0][0].toFixed(1)},${base}Z`}/>}
                            <path className={s.line} d={line(points)}/>
                        </g>
                    ))}
                    {pointed === undefined ? null : (
                        <g>
                            <line className={s.cross} x1={x(at[pointed])} x2={x(at[pointed])} y1={pad.top} y2={height - pad.bottom}/>
                            {chosen === null || chosen === undefined ? null : <circle className={s.dot} cx={x(at[pointed])} cy={y(chosen)} r={4}/>}
                        </g>
                    )}
                    <rect x={0} y={0} width={width} height={height} fill="transparent"/>
                </svg>
            ) : <div style={{height}}/>}
            {pointed === undefined ? null : (
                <div className={s.tip} style={{left: Math.min(Math.max(x(at[pointed]), 60), width - 60)}} aria-hidden>
                    <b className="num">{chosen === null || chosen === undefined ? t.usage.unmeasured : text(chosen)}</b>
                    <small>{format.hour(at[pointed])}</small>
                </div>
            )}
        </div>
    )
}
