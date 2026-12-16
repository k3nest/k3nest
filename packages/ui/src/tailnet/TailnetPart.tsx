'use client'

import {useCallback, useEffect, useState} from 'react'
import {CircleCheck, Clock, RotateCw, TriangleAlert} from 'lucide-react'
import type {Reason} from 'shared'
import {API_KEY, CONTROL_URL, TAILNET_NAME, tagOf, type TailnetTest, type TailnetView} from 'shared/tailnet'
import {reasonOf} from '../api/http'
import {orders, usePermission} from '../data/store'
import {useWords, type Words} from '../i18n'
import {Findings} from '../nodes/Findings'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {Refused} from '../session/Card'
import {confirmed} from '../session/Confirm'
import {Refusal, useAgain} from '../session/again'
import {tell} from '../shell/notice'
import {inputOf, sameInput, type TailnetApi, type TailnetInput} from './model'
import s from './Tailnet.module.css'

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
            <dt>{t.tailnet.tag}</dt>
            <dd><code>{tagOf(settings.name)}</code></dd>
            <dt>{t.tailnet.router}</dt>
            <dd>
                <code>{view.router?.hostname}</code>
                {view.router?.address ? <code>{view.router.address}</code> : null}
                <span className={s.online} data-on={view.router?.online || undefined}>{view.router?.online ? t.tailnet.online : t.tailnet.offline}</span>
            </dd>
            <dt>{t.tailnet.routes}</dt>
            <dd>
                {view.routes.advertised.length ? <ul className={s.routes}>{view.routes.advertised.map((route: string) => (
                    <li key={route}>
                        <code>{route}</code>
                        {approved.has(route) ? <span className={s.good}><CircleCheck size={13} strokeWidth={2} aria-hidden/>{t.tailnet.approved}</span> : <span className={s.wait}><Clock size={13} strokeWidth={2} aria-hidden/>{t.tailnet.waiting}</span>}
                    </li>
                ))}</ul> : '—'}
            </dd>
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
    const [name, setName] = useState<string>(view.settings?.name ?? 'k3nest')
    const [key, setKey] = useState<string>('')
    const [tried, setTried] = useState<boolean>(false)
    const [test, setTest] = useState<{ for: TailnetInput, result: TailnetTest }>()
    const [reason, setReason] = useState<Reason>()
    const [testing, setTesting] = useState<boolean>(false)
    const [saving, setSaving] = useState<boolean>(false)
    const input: TailnetInput = inputOf(url, name, key)
    const wrong = {
        url: !CONTROL_URL.test(input.url),
        name: !TAILNET_NAME.test(input.name),
        //The key that is kept goes only to the server it was given for
        key: input.key ? !API_KEY.test(input.key) : view.settings?.url !== input.url
    }
    const valid: boolean = !wrong.url && !wrong.name && !wrong.key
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
            <h2>{view.settings ? t.tailnet.change : t.tailnet.settings}</h2>
            <div className={s.form}>
                <Field label={t.tailnet.url} code autoComplete="off" value={url} onChange={setUrl} placeholder="https://hs.example.org" note={t.tailnet.urlNote} wrong={tried && wrong.url ? t.tailnet.wrong.url : undefined}/>
                <Field label={t.tailnet.name} code autoComplete="off" value={name} onChange={setName} note={t.tailnet.nameNote(TAILNET_NAME.test(input.name) ? input.name : 'k3nest')} wrong={tried && wrong.name ? t.tailnet.wrong.name : undefined}/>
                <Field label={t.tailnet.key} code type="password" autoComplete="new-password" value={key} onChange={setKey} placeholder={view.settings?.url === input.url ? t.tailnet.keyKept : 'hskey-api-…'} note={t.tailnet.keyNote} wrong={tried && wrong.key ? t.tailnet.wrong.key : undefined}/>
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
                {view?.settings && may ? <div className={s.foot}><Push look="danger" onPress={() => setForgetting(true)}>{t.tailnet.forget}</Push></div> : null}
            </section>
            {view && may ? <SettingsForm key={JSON.stringify(view.settings)} api={api} view={view} onSaved={again}/> : null}
            {forgetting ? <Forget api={api} onClose={(done: boolean) => {
                setForgetting(false)
                if (done) again()
            }}/> : null}
        </div>
    )
}
