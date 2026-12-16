'use client'

import {useState} from 'react'
import type {Reason} from 'shared'
import {reasonOf} from '../api/http'
import {orders} from '../data/store'
import {useWords} from '../i18n'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {TextCell} from '../parts/TextCell'
import {Refused} from '../session/Card'
import {Refusal, useAgain} from '../session/again'
import s from './Structure.module.css'

/**
 * Connect this k3nest to a cluster it did not make. What was typed is in the memory of this window only. All pages begin anew
 * afterwards: they are about another cluster
 */
export function Connect({onClose}: { onClose: () => void }) {
    const {t} = useWords()
    const [kubeconfig, setKubeconfig] = useState<string>('')
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const again = useAgain('nodes.add.external')
    const ready: boolean = !!kubeconfig.trim() && !again.missing
    const go = (): void => {
        setBusy(true)
        setReason(undefined)
        again.send(() => orders().connect!(kubeconfig)).then(() => location.assign('/cluster/'), (error: unknown) => {
            setBusy(false)
            if (!(error instanceof Refusal)) setReason(reasonOf(error))
        })
    }
    return (
        <Window open firm onClose={() => busy || onClose()} title={t.connect.title} width={620} foot={
            <form className={s.form} onSubmit={(event) => {
                event.preventDefault()
                if (ready && !busy) go()
            }}>
                {again.field}
                <Refused reason={reason}/>
                <div className={s.foot}><Push isDisabled={busy} onPress={onClose}>{t.action.cancel}</Push><Push look="main" type="submit" isDisabled={!ready} isPending={busy}>{t.connect.go}</Push></div>
            </form>
        }>
            <div className={s.form}>
                <p>{t.connect.text}</p>
                <TextCell label="kubeconfig" value={kubeconfig} onChange={setKubeconfig} lines placeholder="apiVersion: v1"/>
                <p className={s.dim}>{t.connect.makes}</p>
            </div>
        </Window>
    )
}
