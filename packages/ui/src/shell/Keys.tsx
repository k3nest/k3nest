'use client'

import {useState} from 'react'
import {useKey} from '../lib/keys'
import {useWords} from '../i18n'
import {Window} from '../parts/Float'
import s from './Keys.module.css'

/**
 * The list of keys, under the question mark
 */
export function Keys() {
    const {t} = useWords()
    const [open, setOpen] = useState<boolean>(false)
    useKey('?', () => setOpen(true))
    const mod: string = navigator.platform.startsWith('Mac') ? '⌘' : 'Ctrl'
    const all: [string[], string][] = [
        [[mod, 'K'], t.keys.palette], [['/'], t.keys.filter], [['↑', '↓', '←', '→'], t.keys.move], [['Space'], t.keys.look], [['Enter'], t.keys.open],
        [['⇧', 'F10'], t.keys.actions], [['Esc'], t.keys.close], [['?'], t.keys.keys]
    ]
    return (
        <Window open={open} onClose={() => setOpen(false)} title={t.keys.title} width={440}>
            <dl className={s.keys}>
                {all.map(([keys, text]: [string[], string]) => <div key={text}><dt>{text}</dt><dd>{keys.map((key: string) => <kbd key={key}>{key}</kbd>)}</dd></div>)}
            </dl>
        </Window>
    )
}
