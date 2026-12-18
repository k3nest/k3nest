'use client'

import {useCallback, useEffect, useState} from 'react'
import {CircleCheck, Clock, Download, FileUp, RotateCw, ServerCog, TriangleAlert} from 'lucide-react'
import {FileTrigger} from 'react-aria-components/FileTrigger'
import type {Operation, Reason} from 'shared'
import {API_KEY, AUTHORITY, CONTROL_URL, TAILNET_NAME, tagOf, tailnetExportOf, type TailnetExport, type TailnetTest, type TailnetView} from 'shared/tailnet'
import {reasonOf} from '../api/http'
import {saveText} from '../carry/file'
import {orders, useOperations, usePermission} from '../data/store'
import {useWords, type Words} from '../i18n'
import {Decide} from '../nodes/Decide'
import {Findings} from '../nodes/Findings'
import {Progress} from '../nodes/NodeCard'
import {isOver} from '../nodes/state'
import {BuildBar, Elapsed} from '../parts/BuildTrack'
import {Choice} from '../parts/Choice'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {Fold} from '../parts/Fold'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {TextCell} from '../parts/TextCell'
import {Refused} from '../session/Card'
import {confirmed} from '../session/Confirm'
import {Refusal, useAgain} from '../session/again'
import {tell} from '../shell/notice'
import {InstallHeadscale} from './InstallHeadscale'
import {inputOf, sameInput, type TailnetApi, type TailnetInput} from './model'
import s from './Tailnet.module.css'

/**
 * How one gets to a control server: a new one, or one there is
 */
type Way = 'install' | 'existing'

const MARKS = {off: 'idle', joining: 'progress', on: 'ok', failed: 'failed'} as const

/**
 * Follow the view: often while the container joins, now and then otherwise
 */
function useTailnet(api: TailnetApi): [TailnetView | undefined, Reason | undefined, () => void] {
    const [view, setView] = useState<TailnetView>()
    const [reason, setReason] = useState<Reason>()
    const [turn, setTurn] = useState<number>(0)
    const again = useCallback(() => setTurn((before: number) => before + 1), [])
    useEffect(() => {
        const stop: AbortController = new AbortController()
        let timer: ReturnType<typeof setTimeout> | undefined
        const look = (): void => {
            api.view(stop.signal).then((next: TailnetView) => {
                setView(next)
                setReason(undefined)
                timer = setTimeout(look, next.state === 'joining' ? 2000 : 15000)
            }, (error: unknown) => {
                if (stop.signal.aborted) return
                setReason(reasonOf(error))
                timer = setTimeout(look, 15000)
            })
        }
        look()
        return () => {
            stop.abort()
            clearTimeout(timer)
        }
    }, [api, turn])
    return [view, reason, again]
}

/**
 * How the network stands: the control server, the router, the ranges it offers and the relays it would use
 */
function Facts({view}: { view: TailnetView }) {
    const words: Words = useWords()
    const {t} = words
    const settings = view.settings!
    const approved: ReadonlySet<string> = new Set(view.routes.approved)
    return (
        <dl className={s.facts}>
            <dt>{t.tailnet.server}</dt>
            <dd><code>{settings.url}</code>{view.server?.version ? <small>{t.tailnet.version} {view.server.version}</small> : null}</dd>
            <dt>{t.tailnet.router}</dt>
            <dd>
                <code>{view.router?.hostname}</code>
                {view.router?.address ? <code>{view.router.address}</code> : null}
                <span className={s.online} data-on={view.router?.online || undefined}>{view.router?.online ? t.tailnet.online : t.tailnet.offline}</span>
                {/* It is the router that offers them */}
                {view.routes.advertised.length ? <div className={s.offered}><small>{t.tailnet.routes}</small><ul className={s.routes}>{view.routes.advertised.map((route: string) => (
                    <li key={route}>
                        <code>{route}</code>
                        {approved.has(route) ? <span className={s.good}><CircleCheck size={13} strokeWidth={2} aria-hidden/>{t.tailnet.approved}</span> : <span className={s.wait}><Clock size={13} strokeWidth={2} aria-hidden/>{t.tailnet.waiting}</span>}
                    </li>
                ))}</ul></div> : null}
            </dd>
            <dt>{t.tailnet.tag}</dt>
            <dd><code>{tagOf(settings.name)}</code></dd>
            <dt>{t.tailnet.relays}</dt>
            <dd>
                {view.relays.length ? <ul className={s.routes}>{view.relays.map(({code, name, official}) => (
                    <li key={code}><span>{name || code}</span>{official ? <span className={s.bad}><TriangleAlert size={13} strokeWidth={2} aria-hidden/>{t.tailnet.official}</span> : null}</li>
                ))}</ul> : <span className={s.dim}>{t.tailnet.noRelays}</span>}
            </dd>
            {view.keyExpires ? <>
                <dt>{t.tailnet.keyExpires}</dt>
                <dd>{view.keyExpires.slice(0, 10)}</dd>
            </> : null}
        </dl>
    )
}

/**
 * The settings: tested first, changing nothing, then saved. The key of the API goes from the field into the request only
 */
function SettingsForm({api, view, onSaved}: { api: TailnetApi, view: TailnetView, onSaved: () => void }) {
    const {t} = useWords()
    const again = useAgain('settings.network')
    const [url, setUrl] = useState<string>(view.settings?.url ?? '')
    const [typed, setName] = useState<string>()
    //With external nodes in it, only the key can be changed
    const held: string | undefined = view.settings && view.nodes.length ? t.tailnet.held(view.nodes.join(', ')) : undefined
    const [key, setKey] = useState<string>('')
    const [authority, setAuthority] = useState<string>(view.settings?.authority ?? '')
    const [tried, setTried] = useState<boolean>(false)
    const [test, setTest] = useState<{ for: TailnetInput, result: TailnetTest }>()
    const [reason, setReason] = useState<Reason>()
    const [testing, setTesting] = useState<boolean>(false)
    const [saving, setSaving] = useState<boolean>(false)
    //The name it has there is worth nothing elsewhere: another k3nest may have it
    const name: string = typed ?? (view.settings?.url === url.trim() ? view.settings.name : '')
    const input: TailnetInput = inputOf(url, name, key, authority)
    const wrong = {
        url: !CONTROL_URL.test(input.url),
        name: !!input.name && !TAILNET_NAME.test(input.name),
        //The key that is kept goes only to the server it was given for
        key: input.key ? !API_KEY.test(input.key) : view.settings?.url !== input.url,
        authority: !!input.authority && !AUTHORITY.test(input.authority)
    }
    const valid: boolean = !wrong.url && !wrong.name && !wrong.key && !wrong.authority
    const load = (files: FileList | null): void => {
        void files?.[0]?.text().then((text: string) => {
            const found: TailnetExport | undefined = tailnetExportOf(text)
            setReason(found ? undefined : {code: 'TAILNET_FILE'})
            if (!found) return
            setUrl(found.headscale)
            setKey(found.key)
            setAuthority(found.certificate ?? '')
        })
    }
    const current: boolean = sameInput(test?.for, input)
    const runTest = (): void => {
        setTried(true)
        if (!valid) return
        setTesting(true)
        setReason(undefined)
        confirmed(() => api.test(input)).then((result: TailnetTest | undefined) => result && setTest({for: input, result}), (error: unknown) => setReason(reasonOf(error))).finally(() => setTesting(false))
    }
    const save = (): void => {
        setSaving(true)
        setReason(undefined)
        again.send(() => api.set(input)).then(() => {
            setKey('')
            setTest(undefined)
            tell(t.tailnet.saved)
            onSaved()
        }, (error: unknown) => {
            if (!(error instanceof Refusal)) setReason(reasonOf(error))
        }).finally(() => setSaving(false))
    }
    return (
        <section className={s.part}>
            {view.settings ? <h2>{t.tailnet.change}</h2> : null}
            <div className={s.form}>
                {view.settings ? null : <div className={s.head}><FileTrigger acceptedFileTypes={['.json']} onSelect={load}><Push icon={FileUp}>{t.tailnet.import}</Push></FileTrigger><span className={s.dim}>{t.tailnet.importNote}</span></div>}
                <Field label={t.tailnet.url} code autoComplete="off" value={url} onChange={setUrl} isReadOnly={!!held} placeholder="https://hs.example.org" note={held ?? t.tailnet.urlNote} wrong={tried && wrong.url ? t.tailnet.wrong.url : undefined}/>
                <Field label={t.tailnet.key} code type="password" autoComplete="new-password" value={key} onChange={setKey} placeholder={view.settings?.url === input.url ? t.tailnet.keyKept : 'hskey-api-…'} note={t.tailnet.keyNote} wrong={tried && wrong.key ? t.tailnet.wrong.key : undefined}/>
                <Fold title={`${t.tailnet.advanced}${input.authority ? ` · ${t.tailnet.authorityThere}` : ''}`} quiet>
                    <Field label={t.tailnet.name} code autoComplete="off" value={name} onChange={setName} isReadOnly={!!held} placeholder={t.tailnet.nameBySelf} note={held ?? t.tailnet.nameNote(wrong.name ? undefined : input.name, view.settings?.url === input.url)} wrong={tried && wrong.name ? t.tailnet.wrong.name : undefined}/>
                    {/* Of one that cannot be changed, it is enough to know that there is one */}
                    {held ? null : <div>
                        <b className={s.label}>{t.tailnet.authority}</b>
                        <TextCell label={t.tailnet.authority} value={authority} onChange={setAuthority} lines placeholder="-----BEGIN CERTIFICATE-----" wrong={tried && wrong.authority}/>
                        <p className={s.dim}>{t.tailnet.authorityNote}</p>
                    </div>}
                </Fold>
                {test ? (
                    <div className={s.tested}>
                        <h3>{t.tailnet.tested}</h3>
                        <Findings findings={test.result.findings} label={t.tailnet.tested}/>
                        {current ? null : <p className={s.dim}>{t.tailnet.stale}</p>}
                    </div>
                ) : null}
                {again.field}
                <Refused reason={reason}/>
                <div className={s.foot}>
                    <Push isPending={testing} onPress={runTest}>{t.tailnet.test}</Push>
                    <Push look="main" isPending={saving} isDisabled={!current || !test?.result.usable || again.missing} onPress={save}>{t.tailnet.save}</Push>
                </div>
            </div>
        </section>
    )
}

/**
 * What connects another k3nest to the same network. It holds a key of its own, which is shown this once
 */
function Export({api, onClose}: { api: TailnetApi, onClose: () => void }) {
    const {t} = useWords()
    const again = useAgain('settings.network')
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const go = (): void => {
        setBusy(true)
        setReason(undefined)
        again.send(() => api.export()).then((made: TailnetExport) => {
            saveText('k3nest-headscale.json', `${JSON.stringify(made, undefined, 2)}\n`)
            tell(t.tailnet.exported)
            onClose()
        }, (error: unknown) => {
            setBusy(false)
            if (!(error instanceof Refusal)) setReason(reasonOf(error))
        })
    }
    return (
        <Window open firm onClose={() => busy || onClose()} title={t.tailnet.exportTitle} width={500} foot={
            <div className={s.foot}>
                <Push isDisabled={busy} onPress={onClose}>{t.action.cancel}</Push>
                <Push look="main" icon={Download} isPending={busy} isDisabled={again.missing} onPress={go}>{t.tailnet.exportGo}</Push>
            </div>
        }>
            <div className={s.form}>
                <p>{t.tailnet.exportText}</p>
                {again.field}
                <Refused reason={reason}/>
            </div>
        </Window>
    )
}

function Forget({api, onClose}: { api: TailnetApi, onClose: (done: boolean) => void }) {
    const {t} = useWords()
    const again = useAgain('settings.network')
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const go = (): void => {
        setBusy(true)
        setReason(undefined)
        again.send(() => api.forget()).then(() => {
            tell(t.tailnet.forgotten)
            onClose(true)
        }, (error: unknown) => {
            setBusy(false)
            if (!(error instanceof Refusal)) setReason(reasonOf(error))
        })
    }
    return (
        <Window open firm onClose={() => busy || onClose(false)} title={t.tailnet.forgetTitle} width={480} foot={
            <div className={s.foot}>
                <Push isDisabled={busy} onPress={() => onClose(false)}>{t.action.cancel}</Push>
                <Push look="danger" isPending={busy} isDisabled={again.missing} onPress={go}>{t.tailnet.forgetSubmit}</Push>
            </div>
        }>
            <div className={s.form}>
                <p>{t.tailnet.forgetText}</p>
                {again.field}
                <Refused reason={reason}/>
            </div>
        </Window>
    )
}

/**
 * The network of the external nodes: how it stands, and its settings for who may change them
 */
export function TailnetPart() {
    const words: Words = useWords()
    const {t} = words
    const api: TailnetApi | undefined = orders().tailnet
    const may: boolean = usePermission('settings.network')
    if (!api) return null
    return <Tailnet api={api} may={may} words={words} t={t}/>
}

function Tailnet({api, may, words, t}: { api: TailnetApi, may: boolean, words: Words, t: Words['t'] }) {
    const [view, reason, again] = useTailnet(api)
    const [forgetting, setForgetting] = useState<boolean>(false)
    const [exporting, setExporting] = useState<boolean>(false)
    const [placing, setPlacing] = useState<boolean>(false)
    const [way, setWay] = useState<Way>('install')
    const installing: Operation | undefined = useOperations().find((operation: Operation) => operation.kind === 'headscale.install' && !isOver(operation))
    //What came of it is looked up as soon as it is over
    const busy: boolean = !!installing
    useEffect(() => {
        if (!busy) again()
    }, [busy, again])
    const [retrying, setRetrying] = useState<boolean>(false)
    const [failure, setFailure] = useState<Reason>()
    const retry = (): void => {
        setRetrying(true)
        setFailure(undefined)
        confirmed(() => api.retry().then(() => true)).then((done: boolean | undefined) => {
            if (!done) return
            tell(t.tailnet.retried)
            again()
        }, (error: unknown) => setFailure(reasonOf(error))).finally(() => setRetrying(false))
    }
    return (
        <div className={s.page}>
            <section className={s.part}>
                <div className={s.head}>
                    <h2>{t.tailnet.status}</h2>
                    {view ? <span className={s.state}><StatusMark mark={MARKS[view.state]} size={14} silent/>{t.tailnet.state[view.state]}</span> : null}
                </div>
                <p>{t.tailnet.intro}</p>
                {reason ? <Refused reason={reason}/> : null}
                {view && !view.routing ? <p className={s.dim}>{t.tailnet.notHere}</p> : null}
                {view?.failure ? (
                    <div className={s.failure} role="alert">
                        <TriangleAlert size={16} strokeWidth={2} aria-hidden/>
                        <div>
                            <b>{words.reasons.text(view.failure, words)}</b>
                            {view.failure.raw ? <small>{view.failure.raw}</small> : null}
                        </div>
                        {may ? <Push icon={RotateCw} isPending={retrying} onPress={retry}>{t.tailnet.retry}</Push> : null}
                    </div>
                ) : null}
                <Refused reason={failure}/>
                {view?.settings ? <Facts view={view}/> : null}
                {view?.settings && may ? <div className={s.foot}><Push icon={Download} onPress={() => setExporting(true)}>{t.tailnet.export}</Push><Push look={view.nodes.length ? 'plain' : 'danger'} off={view.nodes.length > 0} onPress={() => setForgetting(true)}>{t.tailnet.forget}</Push></div> : null}
            </section>
            {installing ? (
                <section className={s.part}>
                    <h2>{t.operation['headscale.install']}</h2>
                    <div className={s.form}><BuildBar operation={installing}><Progress operation={installing}/><Elapsed operation={installing}/></BuildBar><Decide operation={installing}/></div>
                </section>
            ) : null}
            {view && may && !view.settings && !installing ? (
                <section className={s.part}>
                    <h2>{t.tailnet.settings}</h2>
                    <Choice<Way> label={t.tailnet.settings} value={way} onChange={setWay} options={[{id: 'install', text: t.tailnet.ways.install}, {id: 'existing', text: t.tailnet.ways.existing}]}/>
                    {way === 'install' ? <><p>{t.tailnet.installText}</p><div><Push look="main" icon={ServerCog} isDisabled={!view.routing} onPress={() => setPlacing(true)}>{t.tailnet.installTitle}</Push></div></> : null}
                </section>
            ) : null}
            {view && may && !installing && (view.settings || way === 'existing') ? <SettingsForm key={JSON.stringify(view.settings)} api={api} view={view} onSaved={again}/> : null}
            {placing ? <InstallHeadscale api={api} onClose={() => {
                setPlacing(false)
                again()
            }}/> : null}
            {exporting ? <Export api={api} onClose={() => setExporting(false)}/> : null}
            {forgetting && view?.nodes.length ? (
                <Window open onClose={() => setForgetting(false)} title={t.tailnet.forgetTitle} width={480} foot={<div className={s.foot}><Push onPress={() => setForgetting(false)}>{t.action.close}</Push></div>}>
                    <p>{words.reasons.text({code: 'E_TAILNET_IN_USE', params: {nodes: view.nodes.join(', ')}}, words)}</p>
                </Window>
            ) : forgetting ? <Forget api={api} onClose={(done: boolean) => {
                setForgetting(false)
                if (done) again()
            }}/> : null}
        </div>
    )
}
