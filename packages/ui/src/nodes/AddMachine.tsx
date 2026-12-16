'use client'

import {useEffect, useState, type ReactNode} from 'react'
import {ShieldCheck} from 'lucide-react'
import {MACHINE_HOST, MACHINE_NAME, type Finding, type MachineIntroduction, type MachineOrder, type NodeRole, type Plan, type Reason} from 'shared'
import type {TailnetView} from 'shared/tailnet'
import {reasonOf} from '../api/http'
import {orders} from '../data/store'
import {useWords} from '../i18n'
import {Link} from '../lib/Link'
import {Choice} from '../parts/Choice'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {TextCell} from '../parts/TextCell'
import {Refused} from '../session/Card'
import {Findings} from './Findings'
import type {MachinesApi} from './machines'
import s from './AddMachine.module.css'

type Step = 'enter' | 'who' | 'check'

type Auth = 'password' | 'key'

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
    const [host, setHost] = useState<string>('')
    const [port, setPort] = useState<string>('22')
    const [user, setUser] = useState<string>('root')
    const [auth, setAuth] = useState<Auth>('password')
    const [password, setPassword] = useState<string>('')
    const [privateKey, setPrivateKey] = useState<string>('')
    const [passphrase, setPassphrase] = useState<string>('')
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
    const portNumber: number = Number(port)
    const wrong = {
        host: !MACHINE_HOST.test(host.trim()),
        port: !Number.isInteger(portNumber) || portNumber < 1 || portNumber > 65535,
        user: !/^[a-z_][a-z0-9_.-]{0,31}$/.test(user.trim()),
        secret: auth === 'password' ? !password : !privateKey.trim().startsWith('-----BEGIN'),
        name: !MACHINE_NAME.test(name.trim()) || taken.includes(name.trim())
    }
    const ready: boolean = network?.ready === true
    const order = (key: string): MachineOrder => ({
        host: host.trim(),
        port: portNumber,
        hostKey: key,
        name: name.trim(),
        role,
        user: user.trim(),
        ...auth === 'password' ? {password} : {privateKey: `${privateKey.trim()}\n`, ...passphrase ? {passphrase} : {}, ...password ? {password} : {}}
    })
    const run = <T, >(work: () => Promise<T>, then: (value: T) => void): void => {
        setBusy(true)
        setReason(undefined)
        work().then(then, (error: unknown) => setReason(reasonOf(error))).finally(() => setBusy(false))
    }
    const introduce = (): void => {
        setTried(true)
        if (Object.values(wrong).some(Boolean) || !ready) return
        run(() => api.introduce(host.trim(), portNumber), (found: MachineIntroduction) => {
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
                        <div className={s.pair}>
                            <Field label={t.machine.host} code autoFocus autoComplete="off" value={host} onChange={(next: string) => {
                                setHost(next)
                                if (!named) setName(nameFrom(next.trim()))
                            }} placeholder="192.168.1.20" note={t.machine.hostNote} wrong={tried && wrong.host ? t.machine.wrong.host : undefined}/>
                            <Field label={t.machine.port} code autoComplete="off" value={port} onChange={setPort} wrong={tried && wrong.port ? t.machine.wrong.port : undefined}/>
                        </div>
                        <Field label={t.machine.user} code autoComplete="off" value={user} onChange={setUser} note={t.machine.userNote} wrong={tried && wrong.user ? t.machine.wrong.user : undefined}/>
                        <Choice<Auth> label={t.machine.auth} value={auth} onChange={setAuth} options={[{id: 'password', text: t.machine.password}, {id: 'key', text: t.machine.key}]}/>
                        {auth === 'password' ? (
                            <Field label={t.machine.password} type="password" autoComplete="off" value={password} onChange={setPassword} note={t.machine.secretNote} wrong={tried && wrong.secret ? t.machine.wrong.password : undefined}/>
                        ) : (
                            <>
                                <TextCell label={t.machine.key} value={privateKey} onChange={setPrivateKey} lines placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" wrong={tried && wrong.secret}/>
                                {tried && wrong.secret ? <p className={s.wrong}>{t.machine.wrong.key}</p> : null}
                                <Field label={t.machine.passphrase} type="password" autoComplete="off" value={passphrase} onChange={setPassphrase}/>
                                <Field label={t.machine.sudoPassword} type="password" autoComplete="off" value={password} onChange={setPassword} note={t.machine.sudoNote}/>
                            </>
                        )}
                        <Field label={t.machine.name} code autoComplete="off" value={name} onChange={(next: string) => {
                            setName(next)
                            setNamed(true)
                        }} note={t.machine.nameNote} wrong={tried && wrong.name ? taken.includes(name.trim()) ? t.machine.wrong.taken : t.machine.wrong.name : undefined}/>
                    </>
                ) : null}
                {step === 'who' && introduction ? (
                    <div className={s.who}>
                        <p>{t.machine.whoText(`${introduction.host}:${introduction.port}`)}</p>
                        <dl className={s.key}>
                            <dt>{t.machine.algorithm}</dt><dd><code>{introduction.algorithm}</code></dd>
                            <dt>{t.machine.fingerprint}</dt><dd><code>{introduction.fingerprint}</code></dd>
                        </dl>
                        <p className={s.dim}>{t.machine.compare}</p>
                        <pre className={s.command}>ssh-keygen -lf /etc/ssh/ssh_host_{introduction.algorithm === 'ssh-ed25519' ? 'ed25519' : introduction.algorithm.startsWith('ecdsa') ? 'ecdsa' : 'rsa'}_key.pub</pre>
                    </div>
                ) : null}
                {step === 'check' && plan ? (
                    <Findings findings={findings} label={t.machine.found}/>
                ) : null}
                {busy && step !== 'enter' ? <p className={s.dim} role="status">{step === 'who' ? t.machine.checking : ''}</p> : null}
                <Refused reason={reason}/>
            </div>
        </Window>
    )
}
