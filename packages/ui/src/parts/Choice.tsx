'use client'

import {useEffect, useRef} from 'react'
import type {Key} from 'react-aria-components/Collection'
import {SelectionIndicator} from 'react-aria-components/SelectionIndicator'
import {ToggleButton} from 'react-aria-components/ToggleButton'
import {ToggleButtonGroup} from 'react-aria-components/ToggleButtonGroup'
import s from './Choice.module.css'

/**
 * Bring the chosen one into sight where the row is wider than the screen, as on a phone. Only sideways: the page stays where it is
 */
function reveal(group: HTMLElement): void {
    const chosen: Element | null = group.querySelector('[data-selected]')
    let row: HTMLElement | null = group
    while (row && (row.scrollWidth <= row.clientWidth || getComputedStyle(row).overflowX === 'visible')) row = row.parentElement
    if (!chosen || !row) return
    const [at, seen]: DOMRect[] = [chosen.getBoundingClientRect(), row.getBoundingClientRect()]
    if (at.right > seen.right) row.scrollLeft += at.right - seen.right + ROOM
    else if (at.left < seen.left) row.scrollLeft -= seen.left - at.left + ROOM
}

/**
 * What is left beside it, so that one sees that the row goes on
 */
const ROOM: number = 12

/**
 * One of a few, all in sight. The plate slides to the one that is chosen
 */
export function Choice<T extends string>({label, value, options, onChange, wide}: { label: string, value: T, options: { id: T, text: string }[], onChange: (value: T) => void, wide?: boolean }) {
    const group = useRef<HTMLDivElement>(null)
    useEffect(() => {
        if (group.current) reveal(group.current)
    }, [value])
    return (
        <ToggleButtonGroup ref={group} aria-label={label} className={s.group} data-wide={wide || undefined} selectedKeys={[value]} disallowEmptySelection
            onSelectionChange={(keys: Set<Key>) => {
                for (const key of keys) onChange(key as T)
            }}>
            {options.map(({id, text}: { id: T, text: string }) => (
                <ToggleButton key={id} id={id} className={s.option}>
                    <SelectionIndicator className={s.plate}/>
                    <span>{text}</span>
                </ToggleButton>
            ))}
        </ToggleButtonGroup>
    )
}
