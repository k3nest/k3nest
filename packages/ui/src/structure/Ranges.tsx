'use client'

import {useEffect, useState} from 'react'
import type {ClusterRanges, Reason} from 'shared'
import {POD_RANGE, SERVICE_RANGE} from 'shared/structure'
import {reasonOf} from '../api/http'
import {orders} from '../data/store'
import {useWords} from '../i18n'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {Refused} from '../session/Card'
import {tell} from '../shell/notice'
import s from './Structure.module.css'

/**
 * The addresses of a cluster that has no node yet
 */
export function Ranges({onClose}: { onClose: () => void }) {
    const {t} = useWords()
    const [ranges, setRanges] = useState<ClusterRanges>()
    const [reason, setReason] = useState<Reason>()
    const [busy, setBusy] = useState<boolean>(false)
    useEffect(() => {
        const stop: AbortController = new AbortController()
        orders().structure?.ranges(stop.signal).then(setRanges, (error: unknown) => stop.signal.aborted || setReason(reasonOf(error)))
        return () => stop.abort()
    }, [])
    const pods: string = ranges?.pods.trim() ?? ''
    const services: string = ranges?.services.trim() ?? ''
    const wrong = {pods: !POD_RANGE.test(pods), services: !SERVICE_RANGE.test(services)}
    const save = (): void => {
        setBusy(true)
        setReason(undefined)
        orders().structure!.setRanges({pods, services}).then(() => {
            tell(t.structure.rangesSaved)
            onClose()
        }, (error: unknown) => setReason(reasonOf(error))).finally(() => setBusy(false))
    }
    return (
        <Window open firm onClose={() => busy || onClose()} title={t.structure.ranges} width={480} foot={
            <div className={s.foot}><Push isDisabled={busy} onPress={onClose}>{t.action.cancel}</Push><Push look="main" isDisabled={!ranges || wrong.pods || wrong.services} isPending={busy} onPress={save}>{t.structure.save}</Push></div>
        }>
            <div className={s.form}>
                <p className={s.dim}>{t.structure.rangesFixed}</p>
                {ranges ? (
                    <>
                        <Field label={t.structure.rangeOf.pods} code autoComplete="off" value={ranges.pods} onChange={(next: string) => setRanges({...ranges, pods: next})} wrong={wrong.pods ? t.structure.rangeWrong('10.42.0.0/16', 8, 22) : undefined}/>
                        <Field label={t.structure.rangeOf.services} code autoComplete="off" value={ranges.services} onChange={(next: string) => setRanges({...ranges, services: next})} wrong={wrong.services ? t.structure.rangeWrong('10.43.0.0/16', 12, 24) : undefined}/>
                        <Field label={t.structure.rangeOf.machines} code value={ranges.machines} isReadOnly note={t.structure.machinesNote}/>
                    </>
                ) : reason ? null : <p className={s.dim} role="status">{t.lists.reading}</p>}
                <Refused reason={reason}/>
            </div>
        </Window>
    )
}
