'use client'

import {useEffect, useRef, useState, type FormEvent} from 'react'
import type {Reason} from 'shared'
import type {SetupView} from 'shared/access'
import {reasonOf} from '../api/http'
import {signIn} from '../api/session'
import {LockOpen} from 'lucide-react'
import {useWords} from '../i18n'
import {brand} from '../lib/brand'
import {Field, Rows} from '../parts/Field'
import {Push} from '../parts/Push'
import {Card, Refused} from './Card'
import {given} from './given'
import s from './Card.module.css'

/**
 * The way in. After a session has ended it stands over the page, with the name of who was there
 */
export function SignIn({setup, before}: { setup?: SetupView, before?: { name: string, displayName: string } }) {
    const {t} = useWords()
    const own: string = brand.use().name
    const [name, setName] = useState<string>(before?.name ?? '')
    const [password, setPassword] = useState<string>('')
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const form = useRef<HTMLFormElement>(null)
    //Over a page that waits, the tab keeps its name
    const alone: boolean = !before
    useEffect(() => {
        if (alone) document.title = own
    }, [alone, own])
    //What was wrong is not any more once something else is typed
    const type = (set: (value: string) => void) => (value: string): void => {
        set(value)
        setReason(undefined)
    }
    const submit = (event: FormEvent): void => {
        event.preventDefault()
        if (busy) return
        if (!name || !password) {
            form.current?.querySelector<HTMLInputElement>(name ? 'input[autocomplete="current-password"]' : 'input')?.focus()
            return
        }
        setBusy(true)
        setReason(undefined)
        given.password = password
        signIn(name, password).catch((error: unknown) => {
            given.password = undefined
            setReason(reasonOf(error))
            setPassword('')
            setBusy(false)
            form.current?.querySelector<HTMLInputElement>('input[autocomplete="current-password"]')?.focus()
        })
    }
    const wrong: string | undefined = setup?.state === 'noAdministrator' ? t.sign.none : setup?.state === 'accountsUnavailable' ? t.sign.broken : undefined
    return (
        <Card title={before ? t.sign.ended : undefined} text={before ? t.sign.endedText(before.displayName || before.name) : wrong}
            below={isSecureContext ? null : <><LockOpen size={15} strokeWidth={1.75} aria-hidden/><p>{t.sign.plain}</p></>}>
            <form ref={form} className={s.form} onSubmit={submit} noValidate>
                <Rows wrong={reason?.code === 'E_CREDENTIALS'}>
                    <Field row label={t.sign.name} name="username" autoComplete="username" value={name} onChange={type(setName)} code autoFocus={!before}/>
                    <Field row label={t.sign.password} name="password" type="password" autoComplete="current-password" value={password} onChange={type(setPassword)} autoFocus={!!before}/>
                </Rows>
                <Refused reason={reason}/>
                <Push type="submit" look="main" isPending={busy}>{busy ? t.sign.busy : t.sign.go}</Push>
            </form>
        </Card>
    )
}
