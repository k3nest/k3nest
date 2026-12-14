'use client'

import type {ReactNode} from 'react'
import {Check, Search} from 'lucide-react'
import {Autocomplete, useFilter} from 'react-aria-components/Autocomplete'
import {Input} from 'react-aria-components/Input'
import {ListBox, ListBoxItem} from 'react-aria-components/ListBox'
import {SearchField} from 'react-aria-components/SearchField'
import {useWords} from '../i18n'
import s from './Select.module.css'

export interface Option {
    id: string
    text: string
    /**
     * A second line, in small letters
     */
    note?: string
}

/**
 * More than this are not looked through by eye
 */
const MANY: number = 10

/**
 * The list that opens below a control: the same one everywhere, whatever the system would draw
 */
export function Options({options, empty}: { options: readonly Option[], empty?: ReactNode }) {
    return (
        <ListBox className={s.list} items={options} renderEmptyState={() => <p className={s.empty}>{empty}</p>}>
            {({id, text, note}: Option) => (
                <ListBoxItem id={id} textValue={text} className={s.option}>
                    <Check className={s.tick} size={15} strokeWidth={2.25} aria-hidden/>
                    <span>{text}{note ? <small>{note}</small> : null}</span>
                </ListBoxItem>
            )}
        </ListBox>
    )
}

/**
 * The same, with a field to search in where there are many
 */
export function SearchedOptions({options}: { options: readonly Option[] }) {
    const {t} = useWords()
    const {contains} = useFilter({sensitivity: 'base'})
    const list: ReactNode = <Options options={options} empty={t.object.none}/>
    if (options.length <= MANY) return list
    return (
        <Autocomplete filter={contains}>
            <SearchField className={s.search} aria-label={t.object.find} autoFocus><Search size={15} strokeWidth={1.75} aria-hidden/><Input placeholder={t.object.find} autoCapitalize="none" autoCorrect="off" spellCheck={false}/></SearchField>
            {list}
        </Autocomplete>
    )
}
