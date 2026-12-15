'use client'

import {memo} from 'react'
import {Button} from 'react-aria-components/Button'
import {useWords} from '../i18n'
import {askFor} from './selecting'
import {labelsInOrder, shortOf, termOf} from './terms'
import s from './Labels.module.css'

function One({name, value, short, onPress}: { name: string, value: string, short?: boolean, onPress?: () => void }) {
    const {t} = useWords()
    const text: string = value ? termOf(name, value) : name
    return <Button className={s.one} aria-label={t.lists.select.by(text)} onPress={() => {
        askFor(name, value)
        onPress?.()
    }}><span title={text}>{short ? shortOf(name, value) : text}</span></Button>
}

/**
 * The labels of a line, as far as there is room: each narrows the list down to what has it as well
 */
export const Labels = memo(function Labels({labels, most, onAll}: { labels: Readonly<Record<string, string>> | undefined, most: number, onAll: (at: Element) => void }) {
    const {t} = useWords()
    const all = labelsInOrder(labels)
    const shown = all.slice(0, most)
    return (
        <span className={s.labels}>
            {shown.map(([name, value]) => <One key={name} name={name} value={value} short/>)}
            {all.length > shown.length ? <Button className={s.more} aria-label={t.lists.select.all(all.length)} onPress={({target}) => onAll(target)}>+{all.length - shown.length}</Button> : null}
        </span>
    )
})

/**
 * All labels of one line
 */
export function AllLabels({labels, onDone}: { labels: Readonly<Record<string, string>>, onDone: () => void }) {
    const {t} = useWords()
    return (
        <div className={s.all}>
            <b>{t.object.labels}</b>
            <ul>{labelsInOrder(labels).map(([name, value]) => <li key={name}><One name={name} value={value} onPress={onDone}/></li>)}</ul>
            <p>{t.lists.select.note}</p>
        </div>
    )
}
