'use client'

import type {ReactNode} from 'react'
import {Check as Tick, Minus} from 'lucide-react'
import {Checkbox} from 'react-aria-components/Checkbox'
import {cx} from '../lib/cx'
import s from './Check.module.css'

/**
 * Only the box, in a line of a table: what it is for is read out
 * @param some neither all nor none of them
 */
export function Box({label, value, some, onChange}: { label: string, value: boolean, some?: boolean, onChange: (value: boolean) => void }) {
    return (
        <Checkbox className={cx(s.check, s.alone)} aria-label={label} isSelected={value} isIndeterminate={some} onChange={onChange}>
            <span className={s.box} aria-hidden>{some ? <Minus size={12} strokeWidth={3}/> : <Tick size={12} strokeWidth={3}/>}</span>
        </Checkbox>
    )
}

/**
 * Yes or no
 */
export function Check({label, note, value, onChange, disabled}: { label: ReactNode, note?: string, value: boolean, onChange: (value: boolean) => void, disabled?: boolean }) {
    return (
        <Checkbox className={s.check} isSelected={value} onChange={onChange} isDisabled={disabled}>
            <span className={s.box} aria-hidden><Tick size={12} strokeWidth={3}/></span>
            <span>{label}{note ? <small>{note}</small> : null}</span>
        </Checkbox>
    )
}
