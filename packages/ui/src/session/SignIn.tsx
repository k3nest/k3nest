'use client'

import {useEffect, useRef, useState, type FormEvent, type ReactNode} from 'react'
import {LockOpen} from 'lucide-react'
import type {Reason} from 'shared'
import type {SetupView} from 'shared/access'
import {reasonOf} from '../api/http'
import {signIn} from '../api/session'
import {useWords} from '../i18n'
import {brand} from '../lib/brand'
import {Field} from '../parts/Field'
import {Fold} from '../parts/Fold'
import {Push} from '../parts/Push'
import {Card, Refused} from './Card'
import {given} from './given'
import s from './Card.module.css'

function Help({title, children}: { title: string, children: ReactNode }) {
    return <Fold title={title} quiet><div className={s.help}>{children}</div></Fold>
}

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
    const none: boolean = setup?.state === 'noAdministrator'
    return (
        <Card title={before ? t.sign.ended : own} text={before ? t.sign.endedText(before.displayName || before.name) : none ? t.sign.none : setup?.state === 'accountsUnavailable' ? t.sign.broken : undefined} below={(
            <>
                {none ? null : <Help title={t.sign.forgotten}><p>{setup?.mode === 'external' ? t.sign.forgottenOutside : t.sign.forgottenText}</p><code>{t.sign.command}</code></Help>}
                {location.protocol === 'https:' ? <Help title={t.sign.certificate}><p>{t.sign.certificateText}</p><a href="/ca.crt" download>{t.sign.certificateGet}</a></Help> : null}
                {isSecureContext ? null : <p className={s.plain}><LockOpen size={14} strokeWidth={1.75} aria-hidden/>{t.sign.plain}</p>}
            </>
        )}>
            {none ? <div className={s.form}><p>{t.sign.noneText}</p><code>{t.sign.command}</code></div> : (
                <form ref={form} className={s.form} onSubmit={submit} noValidate>
                    <Field label={t.sign.name} name="username" autoComplete="username" value={name} onChange={setName} code autoFocus={!before}/>
                    <Field label={t.sign.password} name="password" type="password" autoComplete="current-password" value={password} onChange={setPassword} autoFocus={!!before}/>
                    <Refused reason={reason}/>
                    <Push type="submit" look="main" isPending={busy}>{busy ? t.sign.busy : t.sign.go}</Push>
                </form>
            )}
        </Card>
    )
}
