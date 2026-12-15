'use client'

import {useDeferredValue, useMemo, useState} from 'react'
import {ImagePlus, Search, type LucideIcon} from 'lucide-react'
import {Autocomplete} from 'react-aria-components/Autocomplete'
import {Button} from 'react-aria-components/Button'
import {Input} from 'react-aria-components/Input'
import {ListBox, ListBoxItem} from 'react-aria-components/ListBox'
import {SearchField} from 'react-aria-components/SearchField'
import {GridLayout, Size, Virtualizer} from 'react-aria-components/Virtualizer'
import {useWords} from '../i18n'
import {PopTrigger} from '../parts/Float'
import {Push} from '../parts/Push'
import {NamedIcon, useIcons} from './NamedIcon'
import {COMMON, findIcons} from './names'
import s from './IconPicker.module.css'

const CELL: Size = new Size(44, 44)
const LAYOUT = {minItemSize: CELL, maxItemSize: CELL, minSpace: new Size(2, 2), preserveAspectRatio: true}

function Icons({value, onChange}: { value?: string, onChange: (name: string | undefined) => void }) {
    const {t} = useWords()
    const icons = useIcons()
    const [text, setText] = useState<string>('')
    const [near, setNear] = useState<string>()
    const typed: string = useDeferredValue(text)
    const names: readonly string[] = useMemo(() => icons ? [...COMMON, ...[...icons.keys()].filter((name: string) => !COMMON.includes(name)).sort()] : [], [icons])
    const found = useMemo(() => findIcons(typed, names).map((name: string) => ({id: name, Icon: icons!.get(name)!})), [typed, names, icons])
    return (
        <div className={s.picker}>
            <Autocomplete inputValue={text} onInputChange={setText}>
                <SearchField className={s.search} aria-label={t.icons.find} autoFocus><Search size={16} strokeWidth={1.75} aria-hidden/><Input placeholder={t.icons.hint} autoCapitalize="none" autoCorrect="off" spellCheck={false}/></SearchField>
                <Virtualizer layout={GridLayout} layoutOptions={LAYOUT}>
                    <ListBox className={s.grid} aria-label={t.icons.title} layout="grid" items={found} selectionMode="single" selectedKeys={value ? [value] : []}
                        onSelectionChange={(keys) => onChange(keys === 'all' ? undefined : String([...keys][0] ?? value))}
                        renderEmptyState={() => <p className={s.empty}>{icons ? t.icons.none : t.icons.loading}</p>}>
                        {({id, Icon}: { id: string, Icon: LucideIcon }) => <ListBoxItem id={id} textValue={id} aria-label={id} className={s.icon} onHoverStart={() => setNear(id)}><Icon size={20} strokeWidth={1.6} aria-hidden/></ListBoxItem>}
                    </ListBox>
                </Virtualizer>
            </Autocomplete>
            <div className={s.foot}>
                <span className={s.note}>{near && found.some(({id}) => id === near) ? <span className="mono">{near}</span> : icons ? t.icons.count(found.length) : ''}</span>
                <Push small look="quiet" isDisabled={!value} onPress={() => onChange(undefined)}>{t.icons.without}</Push>
            </div>
        </div>
    )
}

/**
 * The button with the icon of something, or with a place for one, and all icons to choose from behind it
 */
export function IconPicker({label, value, onChange}: { label: string, value?: string, onChange: (name: string | undefined) => void }) {
    return (
        <PopTrigger label={label} placement="bottom start" className={s.pop} trigger={
            <Button className={s.trigger} aria-label={label} data-empty={!value || undefined}>{value ? <NamedIcon name={value} size={20}/> : <ImagePlus size={18} strokeWidth={1.6} aria-hidden/>}</Button>
        }>
            {(close: () => void) => <Icons value={value} onChange={(name: string | undefined) => {
                onChange(name)
                close()
            }}/>}
        </PopTrigger>
    )
}
