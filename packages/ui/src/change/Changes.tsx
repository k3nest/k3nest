'use client'

import {useWords, type Words} from '../i18n'
import type {Difference} from './patch'
import s from './ChangeWindow.module.css'

const LINES: number = 10

export const said = (value: unknown, words: Words): string => value === undefined || value === null ? words.t.change.nothing : typeof value === 'object' ? JSON.stringify(value) : String(value)

/**
 * What a change comes to: each place with what was there, and what will be
 */
export function Changes({all}: { all: Difference[] }) {
    const words: Words = useWords()
    return (
        <ul className={s.changes}>
            {all.slice(0, LINES).map(({path, from, to}: Difference) => <li key={path}><code>{path}</code><span><del>{said(from, words)}</del> → <ins>{said(to, words)}</ins></span></li>)}
            {all.length > LINES ? <li>{words.t.change.more(all.length - LINES)}</li> : null}
        </ul>
    )
}
