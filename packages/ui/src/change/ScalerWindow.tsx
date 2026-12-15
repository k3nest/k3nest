'use client'

import {useEffect, useState, type ReactNode} from 'react'
import type {Reason} from 'shared'
import type {KubeObject} from 'shared/health'
import {reasonOf} from '../api/http'
import {orders, useRight} from '../data/store'
import {useWords, type Words} from '../i18n'
import {useGo} from '../lib/Link'
import {Choice} from '../parts/Choice'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {Stepper} from '../parts/Stepper'
import {editHref} from '../shell/nav'
import {tell} from '../shell/notice'
import type {Subject, Target} from './orders'
import {scalerView, withoutRequest, type ScalerDraft, type ScalerView} from './scaler'
import s from './ChangeWindow.module.css'

const HIGH: number = 500

type Measure = 'cpu' | 'memory'

const shareOf = (text: string): number | undefined => /^[1-9]\d{0,3}$/.test(text.trim()) ? Number(text) : undefined

function Form({target, subject, onClose}: { target: Target, subject: Subject, onClose: () => void }) {
    const words: Words = useWords()
    const {t} = words
    const {scaler, template} = subject
    const go = useGo()
    const [before] = useState<ScalerView | undefined>(() => scaler && scalerView(scaler))
    const [min, setMin] = useState<number>(before?.min ?? Math.max(1, subject.replicas))
    const [max, setMax] = useState<number>(before?.max ?? Math.max(3, subject.replicas * 2))
    const given = (of: Measure, or: string): string => before ? String(before.targets.find((each) => each.of === of)?.target ?? '') : or
    const [shares, setShares] = useState<Record<Measure, string>>({cpu: given('cpu', '80'), memory: given('memory', '')})
    const [on, setOn] = useState<Record<Measure, boolean>>({cpu: !!shares.cpu, memory: !!shares.memory})
    const [busy, setBusy] = useState<'save' | 'remove'>()
    const [reason, setReason] = useState<Reason>()
    const may: boolean = useRight(target.namespace, 'delete:autoscaling/horizontalpodautoscalers')
    const used: Measure[] = (['cpu', 'memory'] as const).filter((of: Measure) => on[of])
    const draft: ScalerDraft = {min, max, ...on.cpu ? {cpu: shareOf(shares.cpu)} : {}, ...on.memory ? {memory: shareOf(shares.memory)} : {}}
    const ready: boolean = min <= max && (used.length > 0 || !!before?.others) && used.every((of: Measure) => shareOf(shares[of]))
    const act = (what: 'save' | 'remove', order: Promise<void>): void => {
        setBusy(what)
        setReason(undefined)
        order.then(() => {
            tell(what === 'save' ? t.scaler.saved : t.scaler.removed)
            onClose()
        }, (error: unknown) => {
            setReason(reasonOf(error))
            setBusy(undefined)
        })
    }
    const name = (of: Measure): string => of === 'cpu' ? t.scaler.cpuShort : t.scaler.memoryShort
    const foot: ReactNode = (
        <div className={s.foot}>
            {scaler && may ? <Push look="bad" className={s.left} isPending={busy === 'remove'} isDisabled={!!busy} onPress={() => act('remove', orders().manager!.removeScaler(scaler))}>{t.scaler.remove}</Push> : null}
            <Push onPress={onClose}>{t.action.cancel}</Push>
            <Push look="main" isDisabled={!ready || !!busy} isPending={busy === 'save'} onPress={() => act('save', orders().manager!.saveScaler(target, scaler, draft))}>{t.scaler.save}</Push>
        </div>
    )
    return (
        <Window open onClose={onClose} title={t.change.autoscale(target.name)} width={540} foot={foot}>
            <div className={s.body}>
                <p className={s.text}>{t.scaler.text}</p>
                {before?.trouble ? <div className={s.refused}><StatusMark mark="warning" size={15} silent/><p>{t.scaler.trouble}<small>{before.trouble.message}</small></p></div> : null}
                <div className={s.halves}><Stepper label={t.scaler.min} value={min} onChange={setMin} min={1} max={HIGH} stacked/><Stepper label={t.scaler.max} value={max} onChange={setMax} min={1} max={HIGH} stacked/></div>
                {min > max ? <p className={s.wrong} role="alert">{t.scaler.wrong.order}</p> : null}
                {(['cpu', 'memory'] as const).map((of: Measure) => {
                    const missing: string[] = on[of] ? withoutRequest(template, of) : []
                    return (
                        <div key={of} className={s.measure}>
                            <span><b>{t.scaler[of]}</b><Choice label={t.scaler[of]} value={on[of] ? 'on' : 'off'} onChange={(next: 'on' | 'off') => {
                                setOn({...on, [of]: next === 'on'})
                                if (next === 'on' && !shares[of]) setShares({...shares, [of]: '80'})
                            }} options={[{id: 'on', text: t.scaler.use}, {id: 'off', text: t.scaler.none}]}/></span>
                            {on[of] ? <Field label={`${t.scaler[of]} (%)`} value={shares[of]} inputMode="numeric" onChange={(next: string) => setShares({...shares, [of]: next})} wrong={shareOf(shares[of]) ? undefined : t.scaler.wrong.share}/> : null}
                            {missing.length ? <p className={s.warn}><StatusMark mark="warning" size={15} silent/><span>{t.scaler.missing(name(of), missing.join(', '))} <Push small look="quiet" onPress={() => {
                                onClose()
                                go(editHref(target, 'containers'))
                            }}>{t.scaler.goEdit}</Push></span></p> : null}
                        </div>
                    )
                })}
                {!used.length && !before?.others ? <p className={s.wrong} role="alert">{t.scaler.wrong.none}</p> : null}
                {before?.others ? <p className={s.text}>{t.scaler.others(before.others)}</p> : null}
                <p className={s.text}>{t.scaler.shareNote}</p>
                {reason ? <div className={s.refused} role="alert"><StatusMark mark="failed" size={15} silent/><p>{words.reasons.text(reason, words)}{reason.raw ? <small>{reason.raw}</small> : null}</p></div> : null}
            </div>
        </Window>
    )
}

/**
 * Who sets the number of replicas: a person, or an autoscaler within bounds that a person sets here
 * @param scaler the one that is meant. Without it, the one the workload has
 */
export function ScalerWindow({target, scaler, onClose}: { target: Target, scaler?: KubeObject, onClose: () => void }) {
    const words: Words = useWords()
    const {t} = words
    const [subject, setSubject] = useState<Subject>()
    const [reason, setReason] = useState<Reason>()
    useEffect(() => {
        let wanted: boolean = true
        orders().look(target, 'scale').then((found: Subject) => wanted && setSubject(scaler ? {...found, scaler} : found), (error: unknown) => wanted && setReason(reasonOf(error)))
        return () => {
            wanted = false
        }
    }, [target]) // eslint-disable-line react-hooks/exhaustive-deps
    if (subject) return <Form target={target} subject={subject} onClose={onClose}/>
    return <Window open onClose={onClose} title={t.change.autoscale(target.name)} width={540}><p className={s.text} role={reason ? 'alert' : 'status'}>{reason ? words.reasons.text(reason, words) : t.change.reading}{reason && scaler ? <><br/>{t.scalers.lost}</> : null}</p></Window>
}
