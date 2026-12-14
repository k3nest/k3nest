'use client'

import type {ReactNode} from 'react'
import {Check as Tick} from 'lucide-react'
import {Checkbox} from 'react-aria-components/Checkbox'
import s from './Check.module.css'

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
