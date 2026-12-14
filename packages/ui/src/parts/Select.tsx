'use client'

import {useId, type ReactNode} from 'react'
import {ChevronDown} from 'lucide-react'
import s from './Select.module.css'

/**
 * One of many, as the system shows it: on a phone that is a wheel, with a keyboard one types the first letters
 */
export function Select({label, value, onChange, options, note}: { label: string, value: string, onChange: (value: string) => void, options: { id: string, text: string }[], note?: ReactNode }) {
    const id: string = useId()
    return (
        <div className={s.field}>
            <label htmlFor={id}>{label}</label>
            <span className={s.box}>
                <select id={id} value={value} onChange={(event) => onChange(event.target.value)}>{options.map(({id: each, text}) => <option key={each} value={each}>{text}</option>)}</select>
                <ChevronDown size={16} strokeWidth={1.75} aria-hidden/>
            </span>
            {note ? <span className={s.note}>{note}</span> : null}
        </div>
    )
}
