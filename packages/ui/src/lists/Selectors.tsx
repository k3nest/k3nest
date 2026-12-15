'use client'

import {useEffect, useState, type FormEvent, type ReactNode} from 'react'
import {SlidersHorizontal, X} from 'lucide-react'
import {Input} from 'react-aria-components/Input'
import {TextField} from 'react-aria-components/TextField'
import {Label} from 'react-aria-components/Label'
import {setQuery} from '../lib/address'
import {useScreen} from '../lib/size'
import {useWords} from '../i18n'
import {IconPush, Push} from '../parts/Push'
import {useSelecting} from './selecting'
import s from './Selectors.module.css'

/**
 * Ask the API only for what has certain labels or fields, as with kubectl -l and --field-selector. It stands above the list, also
 * when the API refuses what was typed
 * @param example a field this kind can be selected by
 */
export function Selectors({example, labels = true}: { example: string, labels?: boolean }) {
    const {t} = useWords()
    const {size} = useScreen()
    const {labelSelector = '', fieldSelector = ''} = useSelecting()
    const [label, setLabel] = useState<string>(labelSelector)
    const [field, setField] = useState<string>(fieldSelector)
    const [open, setOpen] = useState<boolean>(false)
    //A click on a label in the list writes into the address as well
    useEffect(() => setLabel(labelSelector), [labelSelector])
    useEffect(() => setField(fieldSelector), [fieldSelector])
    const ask = (event: FormEvent): void => {
        event.preventDefault()
        setQuery({labels: label.trim(), fields: field.trim()})
    }
    const asked: number = Number(!!labelSelector && labels) + Number(!!fieldSelector)
    if (size === 'compact' && !open && !asked) return <div className={s.closed}><Push small look="quiet" icon={SlidersHorizontal} onPress={() => setOpen(true)}>{t.lists.select.title}</Push></div>
    const part = (name: string, value: string, change: (next: string) => void, placeholder: string, key: 'labels' | 'fields'): ReactNode => (
        <TextField className={s.field} value={value} onChange={change}>
            <Label className={s.name}>{name}</Label>
            <Input className={s.input} placeholder={placeholder} autoCapitalize="none" autoCorrect="off" spellCheck={false} enterKeyHint="search"/>
            {value ? <IconPush icon={X} size={14} label={t.lists.select.clear(name)} slot={null} className={s.clear} onPress={() => {
                change('')
                setQuery({[key]: undefined})
            }}/> : null}
        </TextField>
    )
    return (
        <form className={s.bar} role="search" aria-label={t.lists.select.title} onSubmit={ask}>
            {labels ? part(t.lists.select.label, label, setLabel, 'app=web,tier!=db', 'labels') : null}
            {part(t.lists.select.field, field, setField, example, 'fields')}
            <Push type="submit" isDisabled={label.trim() === labelSelector && field.trim() === fieldSelector}>{t.lists.select.go}</Push>
        </form>
    )
}
