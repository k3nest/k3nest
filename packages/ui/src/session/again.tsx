'use client'

import {useState, type ReactNode} from 'react'
import type {Reason} from 'shared'
import {PERMISSIONS, type Permission, type SessionView} from 'shared/access'
import {ApiError, reasonOf} from '../api/http'
import {confirmPassword, session, type SessionState} from '../api/session'
import {useClock} from '../lib/clock'
import {useWords, type Words} from '../i18n'
import {Field} from '../parts/Field'

const viewOf = (at: SessionState): SessionView | undefined => at.state === 'in' ? at.view : undefined

export interface Again {
    /**
     * To be put above the button; nothing while the password is fresh
     */
    field: ReactNode
    /**
     * What is missing before the order can be given
     */
    missing: boolean
    /**
     * Give the order, with the password before it where that is wanted
     */
    send<T>(act: () => Promise<T>): Promise<T>
}

/**
 * The password once more, inside of the window that asks whether something shall be destroyed: never a second window on top
 * of it
 */
export function useAgain(permission: Permission): Again {
    const words: Words = useWords()
    const {t} = words
    const view: SessionView | undefined = session.use(viewOf)
    const [password, setPassword] = useState<string>('')
    const [asked, setAsked] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    //What stands in for the door while working on the pages says nothing of it, and asks for nothing
    const old: boolean = useClock((now: number) => !!view && view.freshUntil !== undefined && (view.freshUntil === null || Date.parse(view.freshUntil) < now), 'k3nest')
    const wanted: boolean = asked || PERMISSIONS[permission].fresh === 'always' && old
    return {
        missing: wanted && !password,
        field: wanted ? (
            <>
                <input type="text" name="username" autoComplete="username" value={view?.identity.name ?? ''} readOnly hidden/>
                <Field label={t.password.confirm} type="password" autoComplete="current-password" value={password} onChange={(next: string) => {
                    setPassword(next)
                    setReason(undefined)
                }} note={t.password.confirmNote} wrong={reason && words.reasons.text(reason, words)}/>
            </>
        ) : null,
        send: async <T, >(act: () => Promise<T>): Promise<T> => {
            if (wanted) {
                try {
                    await confirmPassword(password)
                } catch (error) {
                    setReason(reasonOf(error))
                    setPassword('')
                    throw new Refusal()
                }
                setAsked(false)
                setPassword('')
            }
            try {
                return await act()
            } catch (error) {
                //The ten minutes were over just now
                if (error instanceof ApiError && error.reason.code === 'E_CONFIRM') {
                    setAsked(true)
                    throw new Refusal()
                }
                throw error
            }
        }
    }
}

/**
 * The password is missing or wrong: the field says so itself
 */
export class Refusal extends Error {
}
