'use client'

import {useLayoutEffect, useRef} from 'react'
import {Input} from 'react-aria-components/Input'
import {TextArea} from 'react-aria-components/TextArea'
import {TextField} from 'react-aria-components/TextField'
import s from './TextCell.module.css'

export interface TextCellProps {
    label: string
    value: string
    onChange: (value: string) => void
    wrong?: boolean
    code?: boolean
    numeric?: boolean
    disabled?: boolean
    placeholder?: string
    maxLength?: number
    onBlur?: () => void
    /**
     * Lines are kept, and it is as high as what is in it
     */
    lines?: boolean
}

/**
 * A field without a name of its own in sight: a cell of a table, or one that says in itself what it is for
 */
export function TextCell({label, value, onChange, wrong, code = true, numeric, disabled, placeholder, maxLength, onBlur, lines}: TextCellProps) {
    const area = useRef<HTMLTextAreaElement>(null)
    //Not every browser can do this in its styles yet
    useLayoutEffect(() => {
        const element: HTMLTextAreaElement | null = area.current
        if (!element) return
        element.style.height = 'auto'
        element.style.height = `${element.scrollHeight + 2}px`
    }, [value])
    return (
        <TextField className={s.field} aria-label={label} value={value} onChange={onChange} onBlur={onBlur} isInvalid={wrong} isDisabled={disabled} maxLength={maxLength} autoComplete="off">
            {lines ? <TextArea ref={area} className={s.input} data-code={code || undefined} rows={1} placeholder={placeholder} autoCapitalize="none" autoCorrect="off" spellCheck={false}/>
                : <Input className={s.input} data-code={code || undefined} placeholder={placeholder} title={value || undefined} inputMode={numeric ? 'numeric' : undefined} {...code ? {autoCapitalize: 'none', autoCorrect: 'off', spellCheck: false} : {}}/>}
        </TextField>
    )
}
