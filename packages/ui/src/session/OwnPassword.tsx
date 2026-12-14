'use client'

import {useState} from 'react'
import {changePassword} from '../api/session'
import {store, type Store} from '../lib/store'
import {useWords} from '../i18n'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {StatusMark} from '../parts/StatusMark'
import {Card} from './Card'
import {given} from './given'
import {NewPassword} from './NewPassword'
import s from './Card.module.css'

/**
 * Whether the window to change the own password is open
 */
export const changing: Store<boolean> = store<boolean>(false)

/**
 * A password that somebody else chose has to be changed before anything else
 */
export function FirstPassword({name}: { name: string }) {
    const {t} = useWords()
    const [current, setCurrent] = useState<string>(given.password ?? '')
    const [known] = useState<boolean>(!!given.password)
    return (
        <Card title={t.password.own} text={t.password.ownText}>
            <NewPassword name={name} go={t.password.change} ready={!!current} submit={async (next: string) => {
                await changePassword(current, next)
                given.password = undefined
            }}>
                {known ? null : <Field label={t.password.current} type="password" autoComplete="current-password" value={current} onChange={setCurrent}/>}
            </NewPassword>
        </Card>
    )
}

export function ChangePassword({name}: { name: string }) {
    const {t} = useWords()
    const open: boolean = changing.use()
    const [current, setCurrent] = useState<string>('')
    const [done, setDone] = useState<boolean>(false)
    const close = (): void => {
        changing.set(false)
        setCurrent('')
        setDone(false)
    }
    return (
        <Window open={open} onClose={close} title={t.password.change} width={420}>
            {done ? <p className={s.done} role="status"><StatusMark mark="ok" size={18} silent/>{t.password.changed}</p> : (
                <NewPassword name={name} go={t.password.change} ready={!!current} submit={async (next: string) => {
                    await changePassword(current, next)
                    setDone(true)
                }}>
                    <Field label={t.password.current} type="password" autoComplete="current-password" value={current} onChange={setCurrent} autoFocus/>
                </NewPassword>
            )}
        </Window>
    )
}
