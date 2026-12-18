'use client'

import {useState} from 'react'
import type {Reason} from 'shared'
import type {KubeObject} from 'shared/health'
import {reasonOf} from '../api/http'
import {KINDS, keyOfKind, pathOfKind} from '../data/kinds'
import type {ListState} from '../data/list'
import {orders, useList, useReachable} from '../data/store'
import {useNamespaces} from '../create/where'
import {helmOf, useAsked, type Asked} from '../helm/asking'
import type {HelmOrder, HelmTarget} from '../helm/model'
import {RunWindow} from '../helm/RunWindow'
import {useWords, type Words} from '../i18n'
import {useGo} from '../lib/Link'
import {NotYet} from '../lists/KindList'
import {Check} from '../parts/Check'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {Stepper} from '../parts/Stepper'
import {StatusMark} from '../parts/StatusMark'
import {objectHref} from '../shell/nav'
import {saying, tell} from '../shell/notice'
import {ensureGateway, settleRedirects, useGatewayApi} from './asking'
import {HOME, installOrder, isChangedBeside, newSettings, portProblems, settingOrder, settingsOf, withPorts, type TraefikSettings} from './traefik'
import s from './Network.module.css'

/**
 * The Traefik that is there, for its settings
 */
export interface Former {
    target: HelmTarget
    service: KubeObject | undefined
}

const MOST: number = 10

function Form({former, values, api, onClose, onDone}: { former?: Former, values: string, api: boolean, onClose: () => void, onDone?: () => void }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const go = useGo()
    const [first] = useState<TraefikSettings>(() => former ? settingsOf(values, former.service) : newSettings(api))
    const [draft, setDraft] = useState<TraefikSettings>(first)
    const [tried, setTried] = useState<boolean>(false)
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const [running, setRunning] = useState<HelmOrder>()
    const reachable: boolean = useReachable('cluster')
    const namespaces: string[] = useNamespaces(true)
    const services: ListState = useList({path: pathOfKind(KINDS.services), fieldSelector: 'spec.type=LoadBalancer'})
    const problems = portProblems(draft, services.items ?? [], former?.service)
    const put = (next: Partial<TraefikSettings>): void => setDraft((before: TraefikSettings) => ({...before, ...next}))
    const wrong = (which: 'http' | 'https'): string | undefined => {
        const found = problems[which]
        return !found || !tried && found.what === 'port' ? undefined : found.what === 'taken' ? t.network.portTaken(found.by!) : t.network.portWrong[found.what]
    }
    const changed: boolean = !former || draft.http !== first.http || draft.https !== first.https || draft.replicas !== first.replicas || draft.gateway !== first.gateway
    const next = async (): Promise<void> => {
        setTried(true)
        if (Object.keys(problems).length) return
        if (!former) return setRunning(installOrder(draft, !namespaces.includes(HOME.namespace)))
        setBusy(true)
        setReason(undefined)
        try {
            const {service} = former
            if (service && isChangedBeside(service)) await orders().manager!.alter(KINDS.services, service, withPorts(service, draft))
            setRunning(settingOrder(former.target, values, draft))
        } catch (error: unknown) {
            setReason(reasonOf(error))
        } finally {
            setBusy(false)
        }
    }
    const title: string = former ? t.network.settingsOf : t.network.install
    const done = (): void => {
        //Without its Gateway Traefik works all the same: why there is none is said on its own, and the page Gateways offers to make it
        const target: HelmTarget = former?.target ?? HOME
        //Where requests over HTTP are sent goes with the port of HTTPS
        saying((draft.gateway ? ensureGateway(target) : Promise.resolve(false)).then(() => settleRedirects(target)))
        tell(former ? t.network.settingsSaved : t.network.installed)
        onClose()
        if (former) onDone?.()
        else go(objectHref(keyOfKind(KINDS.ingressClasses), undefined, 'traefik'))
    }
    if (running) return <RunWindow title={title} begin={(force: boolean) => former ? helmOf().upgrade({...running, force}) : helmOf().install({...running, force})} onClose={onClose} onDone={done}/>
    return (
        <Window open firm={busy} onClose={() => busy || onClose()} title={title} width={520}
            foot={<div className={s.foot}><Push onPress={onClose}>{t.action.cancel}</Push><Push look="main" isPending={busy} isDisabled={!reachable || !changed || !services.items} onPress={() => void next()}>{former ? t.editor.save : t.storage.install}</Push></div>}>
            <div className={s.form}>
                {former ? null : <p className={s.text}>{t.network.installText}</p>}
                <div className={s.pair}>
                    <Field label={t.network.httpPort} code inputMode="numeric" autoComplete="off" value={draft.http} onChange={(http: string) => put({http})} wrong={wrong('http')}/>
                    <Field label={t.network.httpsPort} code inputMode="numeric" autoComplete="off" value={draft.https} onChange={(https: string) => put({https})} wrong={wrong('https')}/>
                </div>
                <p className={s.under}>{t.network.portsOpen}</p>
                <Stepper label={t.network.replicas} value={draft.replicas} min={1} max={MOST} onChange={(replicas: number) => put({replicas})}/>
                {api ? <Check label={t.network.gatewayApi} note={t.network.gatewayApiNote} value={draft.gateway} onChange={(gateway: boolean) => put({gateway})}/> : null}
                {reason ? <div className={s.refused} role="alert"><StatusMark mark="failed" size={15} silent/><p>{reasons.text(reason, words)}{reason.raw ? <small>{reason.raw}</small> : null}</p></div> : null}
            </div>
        </Window>
    )
}

/**
 * Install Traefik, or change how it is set: the two ports, how many of it there are, and whether it takes the Gateway API. All else is
 * on the page of its release
 */
export function TraefikWindow({former, onClose, onDone}: { former?: Former, onClose: () => void, onDone?: () => void }) {
    const {t} = useWords()
    const api: boolean | undefined = useGatewayApi()
    const values: Asked<string> = useAsked(former && `values ${former.target.namespace}/${former.target.release}`, (signal: AbortSignal) => helmOf().about('values', former!.target, undefined, signal))
    if (api === undefined || former && values.value === undefined) return <Window open onClose={onClose} title={former ? t.network.settingsOf : t.network.install} width={520}><NotYet state={values.reason ? {reason: values.reason} : {}}/></Window>
    return <Form former={former} values={values.value ?? ''} api={api} onClose={onClose} onDone={onDone}/>
}
