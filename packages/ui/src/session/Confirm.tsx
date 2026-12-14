'use client'

import {useState, type FormEvent} from 'react'
import type {Reason} from 'shared'
import {ApiError, reasonOf} from '../api/http'
import {confirmPassword, session, type SessionState} from '../api/session'
import {store, type Store} from '../lib/store'
import {useWords} from '../i18n'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {Refused} from './Card'
import s from './Card.module.css'

/**
 * Who waits for the password: told whether it was given
 */
const waiting: Store<((given: boolean) => void) | undefined> = store<((given: boolean) => void) | undefined>(undefined)

function ask(): Promise<boolean> {
    waiting.get()?.(false)
    return new Promise((resolve: (given: boolean) => void) => waiting.set(resolve))
}

/**
 * Do something dangerous. When k3nest wants the password once more it is asked for, and the same is done again
 * @returns undefined when the person did not give it
 */
export async function confirmed<T>(act: () => Promise<T>): Promise<T | undefined> {
    try {
        return await act()
    } catch (error) {
        if (!(error instanceof ApiError) || error.reason.code !== 'E_CONFIRM') throw error
        return await ask() ? await act() : undefined
    }
}

/**
 * The window for actions that have none of their own: one field
 */
export function Confirm() {
    const {t} = useWords()
    const answer = waiting.use()
    const [password, setPassword] = useState<string>('')
    const [reason, setReason] = useState<Reason>()
    const [busy, setBusy] = useState<boolean>(false)
    const who: SessionState = session.use()
    const name: string = who.state === 'in' || who.state === 'covered' ? who.view.identity.name : ''
    const close = (given: boolean): void => {
        waiting.set(undefined)
        setPassword('')
        setReason(undefined)
        setBusy(false)
        answer?.(given)
    }
    const submit = (event: FormEvent): void => {
        event.preventDefault()
        if (!password || busy) return
        setBusy(true)
        confirmPassword(password).then(() => close(true), (error: unknown) => {
            setReason(reasonOf(error))
            setPassword('')
            setBusy(false)
        })
    }
    return (
        <Window open={!!answer} onClose={() => close(false)} title={t.password.confirmText} width={400}>
            <form className={s.form} onSubmit={submit} noValidate>
                <input type="text" name="username" autoComplete="username" value={name} readOnly hidden/>
                <Field label={t.password.confirm} type="password" autoComplete="current-password" value={password} onChange={setPassword} note={t.password.confirmNote} autoFocus/>
                <Refused reason={reason}/>
                <Push type="submit" look="main" isPending={busy}>{t.password.confirmGo}</Push>
            </form>
        </Window>
    )
}
