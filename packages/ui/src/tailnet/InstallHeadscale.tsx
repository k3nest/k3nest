'use client'

import {useState, type ReactNode} from 'react'
import {ShieldCheck} from 'lucide-react'
import type {MachineIntroduction, Plan, Reason} from 'shared'
import {TAILNET_NAME, type HeadscaleOrder} from 'shared/tailnet'
import {reasonOf} from '../api/http'
import {orders} from '../data/store'
import {useWords} from '../i18n'
import {entryOf, EntryFields, NO_ENTRY, WhoIsIt, wrongOf, type Entry} from '../nodes/Entering'
import {Findings} from '../nodes/Findings'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {Refused} from '../session/Card'
import {Refusal, useAgain} from '../session/again'
import type {TailnetApi} from './model'
import s from '../nodes/AddMachine.module.css'

type Step = 'enter' | 'who' | 'check'

/**
 * Install headscale on a host of the person, which is no node of the cluster: where it is and how to enter it, its host key compared,
 * then what was found there, read without changing anything. Only the last button changes something
 */
export function InstallHeadscale({api, onClose}: { api: TailnetApi, onClose: (ordered: boolean) => void }) {
    const {t} = useWords()
    const again = useAgain('settings.network')
    const [step, setStep] = useState<Step>('enter')
    const [entry, setEntry] = useState<Entry>(NO_ENTRY)
    const [name, setName] = useState<string>('k3nest')
    const [tried, setTried] = useState<boolean>(false)
    const [introduction, setIntroduction] = useState<MachineIntroduction>()
    const [plan, setPlan] = useState<Plan>()
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const named: boolean = TAILNET_NAME.test(name.trim())
    const order = (): HeadscaleOrder => ({...entryOf(entry), hostKey: introduction!.key, name: name.trim()})
    const run = <T, >(work: () => Promise<T>, then: (value: T) => void): void => {
        setBusy(true)
        setReason(undefined)
        work().then(then, (error: unknown) => error instanceof Refusal || setReason(reasonOf(error))).finally(() => setBusy(false))
    }
    const introduce = (): void => {
        setTried(true)
        if (Object.values(wrongOf(entry)).some(Boolean) || !named) return
        run(() => orders().machines!.introduce(entry.host.trim(), Number(entry.port)), (found: MachineIntroduction) => {
            setIntroduction(found)
            setStep('who')
        })
    }
    const check = (): void => run(() => again.send(() => api.planHost(order())), (found: Plan) => {
        setPlan(found)
        setStep('check')
    })
    const install = (): void => run(() => again.send(() => api.installHost(order(), plan!.hash)), () => onClose(true))
    const foot: ReactNode = step === 'enter' ? (
        <>
            <Push onPress={() => onClose(false)}>{t.action.cancel}</Push>
            <Push look="main" isPending={busy} onPress={introduce}>{t.machine.next}</Push>
        </>
    ) : step === 'who' ? (
        <>
            <Push isDisabled={busy} onPress={() => setStep('enter')}>{t.machine.back}</Push>
            <Push look="main" icon={ShieldCheck} isPending={busy} isDisabled={again.missing} onPress={check}>{t.machine.same}</Push>
        </>
    ) : (
        <>
            <Push isDisabled={busy} onPress={() => setStep('who')}>{t.machine.back}</Push>
            <Push look="main" isPending={busy} isDisabled={!plan?.startable || again.missing} onPress={install}>{t.tailnet.install}</Push>
        </>
    )
    return (
        <Window open firm onClose={() => busy || onClose(false)} title={t.tailnet.installTitle} width={620} foot={<div className={s.foot}>{foot}</div>}>
            <div className={s.body}>
                {step === 'enter' ? (
                    <>
                        <p className={s.dim}>{t.tailnet.installText}</p>
                        <EntryFields entry={entry} onChange={setEntry} tried={tried} hostNote={t.tailnet.hostNote} secretNote={t.tailnet.secretNote}/>
                        <Field label={t.tailnet.name} code autoComplete="off" value={name} onChange={setName} note={t.tailnet.nameNote(named ? name.trim() : 'k3nest')} wrong={tried && !named ? t.tailnet.wrong.name : undefined}/>
                    </>
                ) : null}
                {step === 'who' && introduction ? <WhoIsIt introduction={introduction}/> : null}
                {step === 'check' && plan ? <Findings findings={plan.findings} label={t.machine.found}/> : null}
                {step === 'enter' ? null : again.field}
                {busy && step === 'who' ? <p className={s.dim} role="status">{t.machine.checking}</p> : null}
                <Refused reason={reason}/>
            </div>
        </Window>
    )
}
