'use client'

import type {ReactNode} from 'react'
import {ChevronDown} from 'lucide-react'
import {Button} from 'react-aria-components/Button'
import {Label} from 'react-aria-components/Label'
import {Popover} from 'react-aria-components/Popover'
import {Select as Frame, SelectValue} from 'react-aria-components/Select'
import {Text} from 'react-aria-components/Text'
import {cx} from '../lib/cx'
import {SearchedOptions, type Option} from './Options'
import s from './Select.module.css'

export interface SelectProps {
    label: string
    value: string
    onChange: (value: string) => void
    options: readonly Option[]
    note?: ReactNode
    /**
     * What is wrong with it. It stands where the note does
     */
    wrong?: string
    /**
     * A cell of a table: the name is read out, not shown
     */
    cell?: boolean
    disabled?: boolean
    /**
     * What stands in it while nothing is chosen
     */
    placeholder?: string
}

/**
 * React Aria takes no empty name for an option, and "nothing" is often one of them
 */
const keyOf = (id: string): string => `=${id}`

/**
 * One of many. It looks and works the same in every browser and on every system
 */
export function Select({label, value, onChange, options, note, wrong, cell, disabled, placeholder}: SelectProps) {
    const below: ReactNode = wrong ?? note
    return (
        <Frame className={s.field} data-cell={cell || undefined} aria-label={cell ? label : undefined} value={keyOf(value)} onChange={(key) => key !== null && onChange(String(key).slice(1))} isInvalid={!!wrong} isDisabled={disabled}>
            {cell ? null : <Label className={s.label}>{label}</Label>}
            <Button className={cx('ctl', s.button)}><SelectValue className={s.value}>{() => options.find(({id}: Option) => id === value)?.text ?? (value || <span className={s.placeholder}>{placeholder}</span>)}</SelectValue><ChevronDown size={16} strokeWidth={1.75} aria-hidden/></Button>
            {below ? <Text slot={wrong ? 'errorMessage' : 'description'} className={s.note} data-wrong={!!wrong || undefined}>{below}</Text> : null}
            <Popover className={cx('glass-over', s.pop)} offset={5} containerPadding={10}><SearchedOptions options={options.map(({id, ...rest}: Option) => ({id: keyOf(id), ...rest}))}/></Popover>
        </Frame>
    )
}
