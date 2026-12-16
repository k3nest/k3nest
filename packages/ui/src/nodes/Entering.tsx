'use client'

import type {ReactNode} from 'react'
import {MACHINE_HOST, type MachineCredentials, type MachineIntroduction} from 'shared'
import {useWords} from '../i18n'
import {Choice} from '../parts/Choice'
import {Field} from '../parts/Field'
import {TextCell} from '../parts/TextCell'
import s from './AddMachine.module.css'

type Auth = 'password' | 'key'

/**
 * Where a machine of somebody is and how it is entered once, as it stands in the fields
 */
export interface Entry {
    host: string
    port: string
    user: string
    auth: Auth
    password: string
    privateKey: string
    passphrase: string
}

export const NO_ENTRY: Entry = {host: '', port: '22', user: 'root', auth: 'password', password: '', privateKey: '', passphrase: ''}

/**
 * What is wrong with each field
 */
export function wrongOf({host, port, user, auth, password, privateKey}: Entry): Record<'host' | 'port' | 'user' | 'secret', boolean> {
    const number: number = Number(port)
    return {
        host: !MACHINE_HOST.test(host.trim()),
        port: !Number.isInteger(number) || number < 1 || number > 65535,
        user: !/^[a-z_][a-z0-9_.-]{0,31}$/.test(user.trim()),
        secret: auth === 'password' ? !password : !privateKey.trim().startsWith('-----BEGIN')
    }
}

/**
 * The same as it is sent: only what was chosen
 */
export const entryOf = ({host, port, user, auth, password, privateKey, passphrase}: Entry): { host: string, port: number } & MachineCredentials => ({
    host: host.trim(),
    port: Number(port),
    user: user.trim(),
    ...auth === 'password' ? {password} : {privateKey: `${privateKey.trim()}\n`, ...passphrase ? {passphrase} : {}, ...password ? {password} : {}}
})

/**
 * The fields of it
 * @param entry
 * @param onChange
 * @param tried whether what is wrong is said
 * @param hostNote what the address has to be good for
 * @param secretNote what becomes of the password
 */
export function EntryFields({entry, onChange, tried, hostNote, secretNote}: { entry: Entry, onChange: (entry: Entry) => void, tried: boolean, hostNote: ReactNode, secretNote: string }) {
    const {t} = useWords()
    const wrong = wrongOf(entry)
    const set = (changes: Partial<Entry>): void => onChange({...entry, ...changes})
    return (
        <>
            <div className={s.pair}>
                <Field label={t.machine.host} code autoFocus autoComplete="off" value={entry.host} onChange={(host: string) => set({host})} placeholder="192.168.1.20" note={hostNote} wrong={tried && wrong.host ? t.machine.wrong.host : undefined}/>
                <Field label={t.machine.port} code autoComplete="off" value={entry.port} onChange={(port: string) => set({port})} wrong={tried && wrong.port ? t.machine.wrong.port : undefined}/>
            </div>
            <Field label={t.machine.user} code autoComplete="off" value={entry.user} onChange={(user: string) => set({user})} note={t.machine.userNote} wrong={tried && wrong.user ? t.machine.wrong.user : undefined}/>
            <Choice<Auth> label={t.machine.auth} value={entry.auth} onChange={(auth: Auth) => set({auth})} options={[{id: 'password', text: t.machine.password}, {id: 'key', text: t.machine.key}]}/>
            {entry.auth === 'password' ? (
                <Field label={t.machine.password} type="password" autoComplete="off" value={entry.password} onChange={(password: string) => set({password})} note={secretNote} wrong={tried && wrong.secret ? t.machine.wrong.password : undefined}/>
            ) : (
                <>
                    <TextCell label={t.machine.key} value={entry.privateKey} onChange={(privateKey: string) => set({privateKey})} lines placeholder="-----BEGIN OPENSSH PRIVATE KEY-----" wrong={tried && wrong.secret}/>
                    {tried && wrong.secret ? <p className={s.wrong}>{t.machine.wrong.key}</p> : null}
                    <Field label={t.machine.passphrase} type="password" autoComplete="off" value={entry.passphrase} onChange={(passphrase: string) => set({passphrase})}/>
                    <Field label={t.machine.sudoPassword} type="password" autoComplete="off" value={entry.password} onChange={(password: string) => set({password})} note={t.machine.sudoNote}/>
                </>
            )}
        </>
    )
}

/**
 * The host key a machine has shown, for the person to compare before anything is sent to it
 */
export function WhoIsIt({introduction}: { introduction: MachineIntroduction }) {
    const {t} = useWords()
    return (
        <div className={s.who}>
            <p>{t.machine.whoText(`${introduction.host}:${introduction.port}`)}</p>
            <dl className={s.key}>
                <dt>{t.machine.algorithm}</dt><dd><code>{introduction.algorithm}</code></dd>
                <dt>{t.machine.fingerprint}</dt><dd><code>{introduction.fingerprint}</code></dd>
            </dl>
            <p className={s.dim}>{t.machine.compare}</p>
            <pre className={s.command}>ssh-keygen -lf /etc/ssh/ssh_host_{introduction.algorithm === 'ssh-ed25519' ? 'ed25519' : introduction.algorithm.startsWith('ecdsa') ? 'ecdsa' : 'rsa'}_key.pub</pre>
        </div>
    )
}
