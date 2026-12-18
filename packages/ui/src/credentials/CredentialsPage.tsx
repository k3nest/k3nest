'use client'

import {useCallback, useEffect, useMemo, useState, type ReactNode} from 'react'
import {Copy, Download, KeyRound, Plus, Trash2} from 'lucide-react'
import type {NodeView, Reason} from 'shared'
import {API_ADDRESS, type Credential, CREDENTIAL_DAYS, CREDENTIAL_PURPOSE, CREDENTIAL_RIGHTS, type CredentialRight, type CredentialsView, isOfNamespace, type NewCredential, SYSTEM_NAMESPACES} from 'shared/credentials'
import type {KubeObject} from 'shared/health'
import {reasonOf} from '../api/http'
import {saveText} from '../carry/file'
import {KINDS, pathOfKind} from '../data/kinds'
import {orders, useList, useNodes} from '../data/store'
import {useWords} from '../i18n'
import {useNamespaceName} from '../lib/address'
import {copyText} from '../lib/copy'
import {DataTable, type Column, type Row} from '../lists/DataTable'
import {EmptyState} from '../overview/Empty'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {Select} from '../parts/Select'
import {Exposure} from '../security/Exposure'
import {Refused} from '../session/Card'
import {Refusal, useAgain} from '../session/again'
import {Page} from '../shell/Page'
import {tell} from '../shell/notice'
import {waysOf, type Way} from './ways'
import p from '../network/Network.module.css'
import w from '../structure/Structure.module.css'

/**
 * A new one. Once it is made its kubeconfig stands here, and nowhere else afterwards
 */
function Making({view, onClose}: { view: CredentialsView, onClose: (made: boolean) => void }) {
    const {t, format} = useWords()
    const here: string | undefined = useNamespaceName()
    const spaces = useList({path: pathOfKind(KINDS.namespaces)})
    const [purpose, setPurpose] = useState<string>('')
    const [right, setRight] = useState<CredentialRight>('viewer')
    const [namespace, setNamespace] = useState<string>(here && !SYSTEM_NAMESPACES.includes(here) ? here : 'default')
    const [days, setDays] = useState<number>(30)
    const nodes: NodeView[] = useNodes()
    const ways: Way[] = useMemo(() => view.address ? [] : waysOf(nodes, location.hostname, view.port), [view, nodes])
    const [address, setAddress] = useState<string>(() => view.address ?? ways[0].address)
    const way: Way | undefined = ways.find((one: Way) => one.address === address)
    const [made, setMade] = useState<NewCredential>()
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const again = useAgain('cluster.credentials')
    const wrong: boolean = !API_ADDRESS.test(address.trim())
    const ready: boolean = CREDENTIAL_PURPOSE.test(purpose) && !wrong && !again.missing
    const go = (): void => {
        setBusy(true)
        setReason(undefined)
        again.send(() => orders().credentials!.make({purpose: purpose.trim(), right, days, address: address.trim(), ...isOfNamespace(right) ? {namespace} : {}}))
            .then(setMade, (error: unknown) => error instanceof Refusal || setReason(reasonOf(error))).finally(() => setBusy(false))
    }
    if (made) {
        const {credential, kubeconfig} = made
        return (
            <Window open firm onClose={() => onClose(true)} title={t.credentials.made(credential.purpose)} width={520} foot={
                <div className={w.foot}>
                    <Push icon={Copy} onPress={() => void copyText(kubeconfig).then((done: boolean) => tell(done ? t.credentials.copied : t.credentials.notCopied))}>{t.credentials.copy}</Push>
                    <Push icon={Download} look="main" onPress={() => saveText(`k3nest-${credential.id}.yaml`, kubeconfig)}>{t.credentials.save}</Push>
                </div>
            }>
                <div className={w.form}>
                    <p>{t.credentials.once}</p>
                    <p className={w.dim}>{t.credentials.use(`kubectl --kubeconfig k3nest-${credential.id}.yaml get pods`)}</p>
                    <p className={w.dim}>{credential.expiresAt ? t.credentials.until(format.date(credential.expiresAt)) : t.credentials.untilRevoked}</p>
                </div>
            </Window>
        )
    }
    return (
        <Window open firm onClose={() => busy || onClose(false)} title={t.credentials.add} width={520} foot={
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
                <Field label={t.credentials.purpose} autoComplete="off" maxLength={60} value={purpose} onChange={setPurpose} note={t.credentials.purposeNote}/>
                <Select label={t.credentials.right} value={right} onChange={(next: string) => setRight(next as CredentialRight)} options={CREDENTIAL_RIGHTS.map((id: CredentialRight) => ({id, text: t.credentials.rightOf[id]}))} note={t.credentials.rightNote[right]}/>
                {isOfNamespace(right) ? <Select label={t.editor.namespace} value={namespace} onChange={setNamespace} options={(spaces.items ?? []).filter(({metadata}: KubeObject) => right === 'namespaceViewer' || !SYSTEM_NAMESPACES.includes(metadata.name)).map(({metadata}: KubeObject) => ({id: metadata.name, text: metadata.name}))}/> : null}
                {right === 'namespaceEditor' ? <Exposure spaces={spaces.items ?? []} chosen={[namespace]}/> : null}
                <Select label={t.credentials.length} value={String(days)} onChange={(next: string) => setDays(Number(next))} options={CREDENTIAL_DAYS.map((each: number) => ({id: String(each), text: t.credentials.days(each)}))}/>
                {ways.length > 1 ? <Select label={t.credentials.way} value={way?.address ?? ''} onChange={setAddress} options={ways.map(({server, address: at}: Way) => ({id: at, text: server ? t.credentials.direct(server) : t.credentials.through}))}/> : null}
                <Field label={t.credentials.address} code autoComplete="off" value={address} onChange={setAddress} wrong={wrong ? t.credentials.addressWrong : undefined} note={!way ? undefined : way.server ? t.credentials.directNote : t.credentials.addressNote(view.port)}/>
            </div>
        </Window>
    )
}

function Revoking({credential, onClose}: { credential: Credential, onClose: (done: boolean) => void }) {
    const {t} = useWords()
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const again = useAgain('cluster.credentials')
    const go = (): void => {
        setBusy(true)
        setReason(undefined)
        again.send(() => orders().credentials!.revoke(credential.id)).then(() => {
            tell(t.credentials.revoked(credential.purpose))
            onClose(true)
        }, (error: unknown) => {
            setBusy(false)
            if (!(error instanceof Refusal)) setReason(reasonOf(error))
        })
    }
    return (
        <Window open alert onClose={() => busy || onClose(false)} title={t.credentials.revokeOf(credential.purpose)} width={480} foot={
            <form className={w.form} onSubmit={(event) => {
                event.preventDefault()
                if (!again.missing && !busy) go()
            }}>
                {again.field}
                <Refused reason={reason}/>
                <div className={w.foot}><Push isDisabled={busy} onPress={() => onClose(false)}>{t.action.cancel}</Push><Push look="danger" type="submit" isDisabled={again.missing} isPending={busy}>{t.credentials.revoke}</Push></div>
            </form>
        }>
            <p>{t.credentials.revokeText}</p>
        </Window>
    )
}

/**
 * What lets other programs into the cluster, such as kubectl: each for itself, so that one can be taken back alone
 */
export function CredentialsPage() {
    const {t, format} = useWords()
    const [view, setView] = useState<CredentialsView>()
    const [reason, setReason] = useState<Reason>()
    const [turn, setTurn] = useState<number>(0)
    const [making, setMaking] = useState<boolean>(false)
    const [revoking, setRevoking] = useState<Credential>()
    const look = useCallback(() => setTurn((before: number) => before + 1), [])
    useEffect(() => {
        const stop: AbortController = new AbortController()
        orders().credentials?.all(stop.signal).then((next: CredentialsView) => {
            setView(next)
            setReason(undefined)
        }, (error: unknown) => stop.signal.aborted || setReason(reasonOf(error)))
        return () => stop.abort()
    }, [turn])
    const columns: Column[] = useMemo(() => [{name: t.credentials.right}, {name: t.editor.namespace}, {name: t.credentials.by}, {name: t.credentials.ends}], [t])
    const rows: Row[] = useMemo(() => (view?.credentials ?? []).map((one: Credential): Row => {
        const over: boolean = !!one.expiresAt && Date.parse(one.expiresAt) < Date.now()
        return {
            key: one.id, name: one.purpose, at: one.createdAt, mark: over ? 'idle' : 'ok', ...over ? {why: t.credentials.over} : {},
            cells: [t.credentials.rightOf[one.right], one.namespace ?? t.credentials.everywhere, one.by, one.expiresAt ? format.date(one.expiresAt) : t.credentials.days(0)]
        }
    }), [view, t, format])
    const acts = (row: Row): ReactNode => <IconPush icon={Trash2} size={15} label={t.credentials.revokeOf(row.name)} onPress={() => setRevoking(view?.credentials.find(({id}: Credential) => id === row.key))}/>
    const add: ReactNode = view ? <Push look="main" icon={Plus} onPress={() => setMaking(true)}>{t.credentials.add}</Push> : null
    return (
        <Page name={t.place.credentials} actions={view?.credentials.length ? add : null}>
            <div className={p.page}>
                <section className={p.part}>
                    <p>{t.credentials.about}</p>
                    {view ? view.credentials.length ? <DataTable label={t.place.credentials} columns={columns} rows={rows} acts={acts} title={t.credentials.purpose} empty={null}/> : (
                        <div className={p.none}><EmptyState icon={KeyRound} title={t.credentials.none}><p>{t.credentials.noneText}</p>{add}</EmptyState></div>
                    ) : reason ? <Refused reason={reason}/> : <p role="status">{t.lists.reading}</p>}
                </section>
            </div>
            {making && view ? <Making view={view} onClose={(made: boolean) => {
                setMaking(false)
                if (made) look()
            }}/> : null}
            {revoking ? <Revoking credential={revoking} onClose={(done: boolean) => {
                setRevoking(undefined)
                if (done) look()
            }}/> : null}
        </Page>
    )
}
