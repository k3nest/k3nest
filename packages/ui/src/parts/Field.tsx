'use client'

import {useState, type ReactNode} from 'react'
import {Eye, EyeOff} from 'lucide-react'
import {Input} from 'react-aria-components/Input'
import {Label} from 'react-aria-components/Label'
import {TextField, type TextFieldProps} from 'react-aria-components/TextField'
import {Text} from 'react-aria-components/Text'
import {ToggleButton} from 'react-aria-components/ToggleButton'
import {cx} from '../lib/cx'
import {useWords} from '../i18n'
import s from './Field.module.css'

export interface FieldProps extends Omit<TextFieldProps, 'children' | 'className'> {
    label: string
    note?: ReactNode
    /**
     * What is wrong with it. It stands where the note does
     */
    wrong?: string
    code?: boolean
    /**
     * One of the Rows of a group: its name stands before what is typed
     */
    row?: boolean
    placeholder?: string
    className?: string
}

/**
 * Fields that belong together, in one box with lines between them, as in the settings of iOS
 */
export function Rows({wrong = false, children}: { wrong?: boolean, children: ReactNode }) {
    return <div className={s.rows} data-wrong={wrong || undefined}>{children}</div>
}

/**
 * Something to type in, with its name above it
 */
export function Field({label, note, wrong, code, row, placeholder, className, type, ...rest}: FieldProps) {
    const {t} = useWords()
    const secret: boolean = type === 'password'
    const [seen, setSeen] = useState<boolean>(false)
    const [capsLock, setCapsLock] = useState<boolean>(false)
    const below: ReactNode = wrong ?? (secret && capsLock ? t.sign.capsLock : note)
    return (
        <TextField {...rest} type={secret && seen ? 'text' : type} isInvalid={!!wrong || rest.isInvalid} className={cx(s.field, className)} data-row={row || undefined}
            onKeyUp={(event) => secret && setCapsLock(event.getModifierState('CapsLock'))}>
            <Label className={s.label}>{label}</Label>
            <span className={s.box}>
                <Input className={s.input} data-code={code || secret && seen || undefined} placeholder={placeholder} {...secret || code ? {autoCapitalize: 'none', spellCheck: false, autoCorrect: 'off'} : {}}/>
                {secret ? (
                    <ToggleButton className={cx('ctl', s.eye)} isSelected={seen} onChange={setSeen} aria-label={seen ? t.sign.hide : t.sign.show} excludeFromTabOrder>
                        {seen ? <EyeOff size={17} strokeWidth={1.75} aria-hidden/> : <Eye size={17} strokeWidth={1.75} aria-hidden/>}
                    </ToggleButton>
                ) : null}
            </span>
            {below ? <Text slot={wrong ? 'errorMessage' : 'description'} className={s.note} data-wrong={!!wrong || undefined}>{below}</Text> : null}
        </TextField>
    )
}
