'use client'

import {useCallback, useEffect, useMemo, useState, type ReactNode} from 'react'
import {Copy, Plus, Trash2} from 'lucide-react'
import type {Reason} from 'shared'
import type {UsersView, UserView} from 'shared/access'
import {CREDENTIAL_DAYS, CREDENTIAL_PURPOSE} from 'shared/credentials'
import {type AccessToken, MCP_PATH, type NewAccessToken} from 'shared/tokens'
import {reasonOf} from '../api/http'
import {orders} from '../data/store'
import {useWords} from '../i18n'
import {copyText} from '../lib/copy'
import {DataTable, type Column, type Row} from '../lists/DataTable'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {Select} from '../parts/Select'
import {Refused} from '../session/Card'
import {Refusal, useAgain} from '../session/again'
import {tell} from '../shell/notice'
import p from '../network/Network.module.css'
import w from '../structure/Structure.module.css'
import {configOf} from './config'

/**
 * A new one, for one of the accounts. Once it is made its secret stands here, and nowhere else afterwards
 */
function Making({onClose}: { onClose: (made: boolean) => void }) {
    const {t, format} = useWords()
    const [people, setPeople] = useState<UserView[]>()
    const [purpose, setPurpose] = useState<string>('')
    const [account, setAccount] = useState<string>('')
    const [days, setDays] = useState<number>(30)
    const [made, setMade] = useState<NewAccessToken>()
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const again = useAgain('cluster.credentials')
    useEffect(() => {
        const stop: AbortController = new AbortController()
        orders().users!.all(stop.signal).then(({users}: UsersView) => setPeople(users.filter(({access}: UserView) => access)), (error: unknown) => stop.signal.aborted || setReason(reasonOf(error)))
        return () => stop.abort()
    }, [])
    const chosen: UserView | undefined = people?.find(({id}: UserView) => id === account)
    const ready: boolean = CREDENTIAL_PURPOSE.test(purpose) && !!chosen && !again.missing
    const go = (): void => {
        setBusy(true)
        setReason(undefined)
        again.send(() => orders().tokens!.make({purpose: purpose.trim(), account, days})).then(setMade, (error: unknown) => error instanceof Refusal || setReason(reasonOf(error))).finally(() => setBusy(false))
    }
    const copy = (text: string, what: string): void => void copyText(text).then((done: boolean) => tell(done ? what : t.tokens.notCopied))
    if (made) {
        const {token, secret} = made
        const address: string = `${location.origin}${MCP_PATH}`
        return (
            <Window open firm onClose={() => onClose(true)} title={t.tokens.made(token.purpose)} width={560} foot={
                <div className={w.foot}>
                    <Push icon={Copy} onPress={() => copy(secret, t.tokens.secretCopied)}>{t.tokens.copySecret}</Push>
                    <Push icon={Copy} look="main" onPress={() => copy(configOf(address, secret), t.tokens.configCopied)}>{t.tokens.copyConfig}</Push>
                </div>
            }>
                <div className={w.form}>
                    <p>{t.tokens.once}</p>
                    <p className={w.dim}>{t.tokens.use(address)}</p>
                    <p className={w.dim}>{token.expiresAt ? t.credentials.until(format.date(token.expiresAt)) : t.credentials.untilRevoked}</p>
                </div>
            </Window>
        )
    }
    return (
        <Window open firm onClose={() => busy || onClose(false)} title={t.tokens.add} width={520} foot={
            <form className={w.form} onSubmit={(event) => {
                event.preventDefault()
                if (ready && !busy) go()
            }}>
                {again.field}
                <Refused reason={reason}/>
                <div className={w.foot}><Push isDisabled={busy} onPress={() => onClose(false)}>{t.action.cancel}</Push><Push look="main" type="submit" isDisabled={!ready} isPending={busy}>{t.credentials.create}</Push></div>
            </form>
        }>
            <div className={w.form}>
                <Field label={t.credentials.purpose} autoComplete="off" maxLength={60} value={purpose} onChange={setPurpose} note={t.tokens.purposeNote}/>
                <Select label={t.tokens.account} value={account} onChange={setAccount} placeholder={t.tokens.choose} options={(people ?? []).map(({id, name, displayName, access}: UserView) => ({id, text: `${displayName === name ? name : `${displayName}（${name}）`} · ${t.role[access!.role]}`}))}
                    note={!chosen ? t.tokens.accountNote : chosen.access!.role === 'operator' && !chosen.access!.namespaces.length ? t.tokens.without : t.tokens.rightOf[chosen.access!.role](format.list([...chosen.access!.namespaces]))}/>
                <Select label={t.credentials.length} value={String(days)} onChange={(next: string) => setDays(Number(next))} options={CREDENTIAL_DAYS.map((each: number) => ({id: String(each), text: t.credentials.days(each)}))}/>
                <p className={w.dim}>{t.tokens.provider}</p>
                {location.protocol === 'http:' ? <p className={w.dim}>{t.tokens.plain}</p> : null}
            </div>
        </Window>
    )
}

function Revoking({token, onClose}: { token: AccessToken, onClose: (done: boolean) => void }) {
    const {t} = useWords()
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const again = useAgain('cluster.credentials')
    const go = (): void => {
        setBusy(true)
        setReason(undefined)
        again.send(() => orders().tokens!.revoke(token.id)).then(() => {
            tell(t.credentials.revoked(token.purpose))
            onClose(true)
        }, (error: unknown) => {
            setBusy(false)
            if (!(error instanceof Refusal)) setReason(reasonOf(error))
        })
    }
    return (
        <Window open alert onClose={() => busy || onClose(false)} title={t.credentials.revokeOf(token.purpose)} width={480} foot={
            <form className={w.form} onSubmit={(event) => {
                event.preventDefault()
                if (!again.missing && !busy) go()
            }}>
                {again.field}
                <Refused reason={reason}/>
                <div className={w.foot}><Push isDisabled={busy} onPress={() => onClose(false)}>{t.action.cancel}</Push><Push look="danger" type="submit" isDisabled={again.missing} isPending={busy}>{t.credentials.revoke}</Push></div>
            </form>
        }>
            <p>{t.tokens.revokeText}</p>
        </Window>
    )
}

/**
 * What lets the programs of an AI in over MCP: each as one account, with what that may do (user's decision, 2026-12-18)
 */
export function Tokens() {
    const {t, format} = useWords()
    const [all, setAll] = useState<AccessToken[]>()
    const [reason, setReason] = useState<Reason>()
    const [turn, setTurn] = useState<number>(0)
    const [making, setMaking] = useState<boolean>(false)
    const [revoking, setRevoking] = useState<AccessToken>()
    const done = useCallback((changed: boolean): void => {
        setMaking(false)
        setRevoking(undefined)
        if (changed) setTurn((before: number) => before + 1)
    }, [])
    useEffect(() => {
        const stop: AbortController = new AbortController()
        orders().tokens?.all(stop.signal).then((next: AccessToken[]) => {
            setAll(next)
            setReason(undefined)
        }, (error: unknown) => stop.signal.aborted || setReason(reasonOf(error)))
        return () => stop.abort()
    }, [turn])
    const columns: Column[] = useMemo(() => [{name: t.tokens.account}, {name: t.users.role}, {name: t.credentials.by}, {name: t.tokens.used}, {name: t.credentials.ends}], [t])
    const rows: Row[] = useMemo(() => (all ?? []).map((one: AccessToken): Row => {
        const over: boolean = !!one.expiresAt && Date.parse(one.expiresAt) < Date.now()
        return {
            key: one.id, name: one.purpose, at: one.createdAt, mark: over ? 'idle' : 'ok', ...over ? {why: t.credentials.over} : {},
            cells: [one.account.name, t.role[one.role], one.by, one.usedAt ? format.moment(one.usedAt) : t.tokens.never, one.expiresAt ? format.date(one.expiresAt) : t.credentials.days(0)]
        }
    }), [all, t, format])
    const acts = (row: Row): ReactNode => <IconPush icon={Trash2} size={15} label={t.credentials.revokeOf(row.name)} onPress={() => setRevoking(all?.find(({id}: AccessToken) => id === row.key))}/>
    if (!orders().tokens) return null
    return (
        <section className={p.part}>
            <div className={p.head}><h2>{t.tokens.title}</h2>{all ? <Push icon={Plus} onPress={() => setMaking(true)}>{t.tokens.add}</Push> : null}</div>
            <p>{t.tokens.about}</p>
            {all ? <DataTable label={t.tokens.title} columns={columns} rows={rows} acts={acts} title={t.credentials.purpose} empty={t.tokens.none}/> : reason ? <Refused reason={reason}/> : <p role="status">{t.lists.reading}</p>}
            {making ? <Making onClose={done}/> : null}
            {revoking ? <Revoking token={revoking} onClose={done}/> : null}
        </section>
    )
}
