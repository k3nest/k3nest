'use client'

import {useEffect, useState, type ReactNode} from 'react'
import {ShieldCheck} from 'lucide-react'
import {MACHINE_NAME, type Finding, type MachineIntroduction, type MachineOrder, type NodeRole, type Plan, type Reason} from 'shared'
import type {TailnetView} from 'shared/tailnet'
import {reasonOf} from '../api/http'
import {orders} from '../data/store'
import {useWords} from '../i18n'
import {Link} from '../lib/Link'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {Refused} from '../session/Card'
import {entryOf, EntryFields, NO_ENTRY, WhoIsIt, wrongOf, type Entry} from './Entering'
import {Findings} from './Findings'
import type {MachinesApi} from './machines'
import s from './AddMachine.module.css'

type Step = 'enter' | 'who' | 'check'

/**
 * The name a machine is proposed under: its address, where that is a name that fits
 */
const nameFrom = (host: string): string => {
    const first: string = host.split('.')[0]?.toLowerCase() ?? ''
    return /^\d+$/.test(first) || !MACHINE_NAME.test(first) ? '' : first
}

/**
 * Adding a machine of somebody: where it is and how to enter it, its host key compared by the person before anything is sent
 * to it, then what was found on it, read without changing anything. It is added to the plan then: nothing is done to it before
 * that is applied. The password or key stays in the memory of the page until then, and k3nest forgets it once its own account is
 * made there
 */
export function AddMachine({api, title, head, role, taken, planned, onClose, onAdd}: {
    api: MachinesApi
    title: string
    /**
     * What was chosen before: the kind of the node, and its role
     */
    head: ReactNode
    role: NodeRole
    taken: readonly string[]
    /**
     * Whether there is a server for it to join, or will be
     */
    planned: boolean
    onClose: () => void
    onAdd: (machine: MachineOrder) => void
}) {
    const {t} = useWords()
    const [step, setStep] = useState<Step>('enter')
    const [entry, setEntry] = useState<Entry>(NO_ENTRY)
    const [name, setName] = useState<string>('')
    const [named, setNamed] = useState<boolean>(false)
    const [tried, setTried] = useState<boolean>(false)
    const [introduction, setIntroduction] = useState<MachineIntroduction>()
    const [plan, setPlan] = useState<Plan>()
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const [network, setNetwork] = useState<TailnetView | null>()
    useEffect(() => {
        const stop: AbortController = new AbortController()
        orders().tailnet?.view(stop.signal).then(setNetwork, () => setNetwork(null)) ?? setNetwork(null)
        return () => stop.abort()
    }, [])
    const wrong = {...wrongOf(entry), name: !MACHINE_NAME.test(name.trim()) || taken.includes(name.trim())}
    const ready: boolean = network?.ready === true
    const order = (key: string): MachineOrder => ({...entryOf(entry), hostKey: key, name: name.trim(), role})
    const run = <T, >(work: () => Promise<T>, then: (value: T) => void): void => {
        setBusy(true)
        setReason(undefined)
        work().then(then, (error: unknown) => setReason(reasonOf(error))).finally(() => setBusy(false))
    }
    const introduce = (): void => {
        setTried(true)
        if (Object.values(wrong).some(Boolean) || !ready) return
        run(() => api.introduce(entry.host.trim(), Number(entry.port)), (found: MachineIntroduction) => {
            setIntroduction(found)
            setStep('who')
        })
    }
    const check = (): void => run(() => api.plan(order(introduction!.key)), (found: Plan) => {
        setPlan(found)
        setStep('check')
    })
    //The server it joins may be in the plan only
    const findings: Finding[] = plan?.findings.filter(({code}: Finding) => code !== 'NO_SERVER' || !planned) ?? []
    const startable: boolean = !!plan && findings.every(({level}: Finding) => level !== 'blocker')
    const foot: ReactNode = step === 'enter' ? (
        <>
            <Push onPress={onClose}>{t.action.cancel}</Push>
            <Push look="main" isPending={busy} isDisabled={!ready} onPress={introduce}>{t.machine.next}</Push>
        </>
    ) : step === 'who' ? (
        <>
            <Push isDisabled={busy} onPress={() => setStep('enter')}>{t.machine.back}</Push>
            <Push look="main" icon={ShieldCheck} isPending={busy} onPress={check}>{t.machine.same}</Push>
        </>
    ) : (
        <>
            <Push isDisabled={busy} onPress={() => setStep('who')}>{t.machine.back}</Push>
            <Push look="main" isDisabled={!startable} onPress={() => onAdd(order(introduction!.key))}>{t.structure.plan}</Push>
        </>
    )
    return (
        <Window open firm onClose={() => busy || onClose()} title={title} width={620} foot={<div className={s.foot}>{foot}</div>}>
            <div className={s.body}>
                {step === 'enter' ? head : null}
                {step === 'enter' ? (
                    <>
                        {network === undefined ? null : !ready ? (
                            <p className={s.notice} role="status">{t.machine.needsNetwork} <Link href="/nodes/?part=tailnet" className={s.link}>{t.machine.toNetwork}</Link></p>
                        ) : null}
                        <EntryFields entry={entry} onChange={(next: Entry) => {
                            setEntry(next)
                            if (!named) setName(nameFrom(next.host.trim()))
                        }} tried={tried} hostNote={t.machine.hostNote} secretNote={t.machine.secretNote}/>
                        <Field label={t.machine.name} code autoComplete="off" value={name} onChange={(next: string) => {
                            setName(next)
                            setNamed(true)
                        }} note={t.machine.nameNote} wrong={tried && wrong.name ? taken.includes(name.trim()) ? t.machine.wrong.taken : t.machine.wrong.name : undefined}/>
                    </>
                ) : null}
                {step === 'who' && introduction ? <WhoIsIt introduction={introduction}/> : null}
                {step === 'check' && plan ? (
                    <Findings findings={findings} label={t.machine.found}/>
                ) : null}
                {busy && step !== 'enter' ? <p className={s.dim} role="status">{step === 'who' ? t.machine.checking : ''}</p> : null}
                <Refused reason={reason}/>
            </div>
        </Window>
    )
}
