'use client'

import {Minus, Plus} from 'lucide-react'
import {Button} from 'react-aria-components/Button'
import {Group} from 'react-aria-components/Group'
import {Input} from 'react-aria-components/Input'
import {Label} from 'react-aria-components/Label'
import {NumberField} from 'react-aria-components/NumberField'
import {useWords} from '../i18n'
import s from './Stepper.module.css'

/**
 * A number that is mostly changed by a step or two: buttons for the finger, a field for who knows the number
 */
export function Stepper({label, value, onChange, min, max, step = 1, unit, stacked}: { label: string, value: number, onChange: (value: number) => void, min: number, max: number, step?: number, unit?: string, stacked?: boolean }) {
    const {t} = useWords()
    return (
        <NumberField className={s.field} data-stacked={stacked || undefined} value={value} onChange={(next: number) => Number.isNaN(next) || onChange(next)} minValue={min} maxValue={max} step={step}>
            <Label>{label}</Label>
            <Group className={s.group}>
                <Button slot="decrement" className={s.button} aria-label={`${label}: ${t.adding.fewer}`}><Minus size={16} aria-hidden/></Button>
                <span className={s.value}><Input/>{unit ? <span aria-hidden>{unit}</span> : null}</span>
                <Button slot="increment" className={s.button} aria-label={`${label}: ${t.adding.more}`}><Plus size={16} aria-hidden/></Button>
            </Group>
        </NumberField>
    )
}
