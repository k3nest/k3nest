'use client'

import type {Key} from 'react-aria-components/Collection'
import {SelectionIndicator} from 'react-aria-components/SelectionIndicator'
import {ToggleButton} from 'react-aria-components/ToggleButton'
import {ToggleButtonGroup} from 'react-aria-components/ToggleButtonGroup'
import s from './Choice.module.css'

/**
 * One of a few, all in sight. The plate slides to the one that is chosen
 */
export function Choice<T extends string>({label, value, options, onChange, wide}: { label: string, value: T, options: { id: T, text: string }[], onChange: (value: T) => void, wide?: boolean }) {
    return (
        <ToggleButtonGroup aria-label={label} className={s.group} data-wide={wide || undefined} selectedKeys={[value]} disallowEmptySelection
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
