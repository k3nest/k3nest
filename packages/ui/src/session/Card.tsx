'use client'

import type {ReactNode} from 'react'
import {TriangleAlert} from 'lucide-react'
import type {Reason} from 'shared'
import {useWords, type Words} from '../i18n'
import {brand} from '../lib/brand'
import {Emblem} from './Emblem'
import s from './Card.module.css'

/**
 * What stands alone on a page before anybody is signed in. It says nothing about the cluster, nor how k3nest is deployed (user's
 * wish, 2026-12-19): anybody can open it. Without a title it has the name of k3nest
 */
export function Card({title, text, children, below}: { title?: ReactNode, text?: ReactNode, children: ReactNode, below?: ReactNode }) {
    const {name, logo} = brand.use()
    return (
        <main className={s.page} id="main" data-apart data-titled={title ? true : undefined}>
            <div className={s.ground} aria-hidden/>
            <div className={s.card}>
                <header className={s.head}>
                    <div className={s.mark}>{logo ? <img src={logo} alt=""/> : <Emblem/>}</div>
                    {title ? <p className={s.name}>{name}</p> : null}
                    <h1>{title ?? name}</h1>
                    {text ? <p className={s.text}>{text}</p> : null}
                </header>
                <div className={s.body}>{children}</div>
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
