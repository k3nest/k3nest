'use client'

import {useState, type FormEvent, type ReactNode} from 'react'
import type {Reason} from 'shared'
import {reasonOf} from '../api/http'
import {useWords, type Words} from '../i18n'
import {Field} from '../parts/Field'
import {Push} from '../parts/Push'
import {Refused} from './Card'
import s from './Card.module.css'

/**
 * A new password, typed twice. What else belongs to the form stands before it
 */
export function NewPassword({name, submit, go, children, ready = true}: { name: string, submit: (password: string) => Promise<void>, go: string, children?: ReactNode, ready?: boolean }) {
    const words: Words = useWords()
    const {t} = words
    const [next, setNext] = useState<string>('')
    const [again, setAgain] = useState<string>('')
    const [left, setLeft] = useState<boolean>(false)
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const act = (event: FormEvent): void => {
        event.preventDefault()
        setLeft(true)
        if (busy || !ready || !next || next !== again) return
        setBusy(true)
        setReason(undefined)
        submit(next).catch((error: unknown) => {
            setReason(reasonOf(error))
            setBusy(false)
        })
    }
    const weak: string | undefined = reason?.code === 'E_PASSWORD' ? words.reasons.text(reason, words) : undefined
    return (
        <form className={s.form} onSubmit={act} noValidate>
            {children}
            <input type="text" name="username" autoComplete="username" value={name} readOnly hidden/>
            <Field label={t.password.next} type="password" autoComplete="new-password" value={next} onChange={setNext} note={t.password.rule} wrong={weak}/>
            <Field label={t.password.again} type="password" autoComplete="new-password" value={again} onChange={setAgain} onBlur={() => setLeft(!!again)} wrong={left && again && next !== again ? t.password.differ : undefined}/>
            <Refused reason={weak ? undefined : reason}/>
            <Push type="submit" look="main" isPending={busy}>{go}</Push>
        </form>
    )
}
