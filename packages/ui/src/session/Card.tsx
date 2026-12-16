'use client'

import type {ReactNode} from 'react'
import {TriangleAlert} from 'lucide-react'
import type {Reason} from 'shared'
import {useWords, type Words} from '../i18n'
import {brand} from '../lib/brand'
import {Logo} from '../shell/Brand'
import s from './Card.module.css'

/**
 * What stands alone on a page before anybody is signed in. It says nothing about the cluster
 */
export function Card({title, text, children, below}: { title: ReactNode, text?: ReactNode, children: ReactNode, below?: ReactNode }) {
    return (
        <main className={s.page} id="main">
            <div className={s.card}>
                <Logo logo={brand.use().logo} size={44}/>
                <h1>{title}</h1>
                {text ? <p className={s.text}>{text}</p> : null}
                {children}
            </div>
            {below ? <div className={s.below}>{below}</div> : null}
        </main>
    )
}

/**
 * Why something did not work, beside the button that was pressed
 */
export function Refused({reason}: { reason: Reason | undefined }) {
    const words: Words = useWords()
    return <p className={s.refused} role="alert">{reason ? <><TriangleAlert size={15} strokeWidth={2} aria-hidden/><span>{words.reasons.text(reason, words)}</span></> : null}</p>
}
