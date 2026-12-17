'use client'

import {ChevronDown} from 'lucide-react'
import {Button} from 'react-aria-components/Button'
import {ComboBox} from 'react-aria-components/ComboBox'
import {Input} from 'react-aria-components/Input'
import {Popover} from 'react-aria-components/Popover'
import {cx} from '../lib/cx'
import {Options} from './Options'
import s from './Select.module.css'

/**
 * A text with proposals: what is known can be chosen, and anything else typed
 * @param tall as high as the other fields of a form, not as those in a row of a table
 */
export function Combo({label, value, onChange, options, wrong, placeholder, disabled, tall}: { label: string, value: string, onChange: (value: string) => void, options: readonly string[], wrong?: boolean, placeholder?: string, disabled?: boolean, tall?: boolean }) {
    const all: string[] = [...new Set(options)]
    return (
        <ComboBox className={s.field} data-cell={!tall || undefined} aria-label={label} inputValue={value} onInputChange={onChange} allowsCustomValue menuTrigger="focus" isInvalid={wrong} isDisabled={disabled}>
            <div className={s.combo}>
                <Input className={s.input} placeholder={placeholder} title={value || undefined} autoCapitalize="none" autoCorrect="off" spellCheck={false}/>
                {all.length ? <Button className={cx('ctl', s.open)}><ChevronDown size={15} strokeWidth={1.75} aria-hidden/></Button> : null}
            </div>
            <Popover className={cx('glass-over', s.pop)} offset={5} containerPadding={10}><Options options={all.map((id: string) => ({id, text: id}))}/></Popover>
        </ComboBox>
    )
}
