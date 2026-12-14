'use client'

import {useEffect, useState} from 'react'
import type {Reason} from 'shared'
import {reasonOf} from '../api/http'
import {orders} from '../data/store'
import {useWords, type Words} from '../i18n'
import {useGo} from '../lib/Link'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {overviewHref} from '../shell/nav'
import {tell} from '../shell/notice'
import type {Subject, Target} from './orders'
import s from './ChangeWindow.module.css'

/**
 * Delete a workload. Its name has to be typed: nothing brings it back
 */
export function RemoveWindow({target, onClose}: { target: Target, onClose: () => void }) {
    const words: Words = useWords()
    const {t} = words
    const go = useGo()
    const [subject, setSubject] = useState<Subject>()
    const [typed, setTyped] = useState<string>('')
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    useEffect(() => {
        let wanted: boolean = true
        orders().look(target).then((found: Subject) => wanted && setSubject(found), (error: unknown) => wanted && setReason(reasonOf(error)))
        return () => {
            wanted = false
        }
    }, [target])
    const remove = (): void => {
        setBusy(true)
        setReason(undefined)
        orders().manager!.removeWorkload(target, subject!.uid).then(() => {
            tell(t.change.removed)
            onClose()
            if (location.pathname === '/workload/') go(overviewHref(target.namespace))
        }, (error: unknown) => {
            setReason(reasonOf(error))
            setBusy(false)
        })
    }
    return (
        <Window open onClose={onClose} title={t.change.remove(target.name)} alert width={480} foot={<div className={s.foot}><Push onPress={onClose}>{t.action.cancel}</Push><Push look="danger" isDisabled={!subject || typed.trim() !== target.name} isPending={busy} onPress={remove}>{t.change.goRemove}</Push></div>}>
            <div className={s.body}>
                <p className={s.text}><b>{t.change.removeText}</b></p>
                <p className={s.text}>{t.change.removeStays}</p>
                {subject?.keeper ? <p className={s.warn}><StatusMark mark="warning" size={15} silent/>{t.change.keeper[subject.keeper.by](subject.keeper.name)}</p> : null}
                <Field label={t.change.removeType(target.name)} code autoFocus autoComplete="off" value={typed} onChange={setTyped}/>
                {reason ? <div className={s.refused} role="alert"><StatusMark mark="failed" size={15} silent/><p>{words.reasons.text(reason, words)}</p></div> : null}
            </div>
        </Window>
    )
}
