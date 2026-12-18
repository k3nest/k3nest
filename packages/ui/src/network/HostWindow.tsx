'use client'

import {lazy, Suspense, useMemo, useState} from 'react'
import {Plus} from 'lucide-react'
import type {Reason} from 'shared'
import {gatewayView, type KubeObject, type ListenerView} from 'shared/health'
import {reasonOf} from '../api/http'
import {useKindRight} from '../change/rights'
import {useNamespaces} from '../create/where'
import {KINDS, pathOfKind} from '../data/kinds'
import type {ListState} from '../data/list'
import {orders, useList} from '../data/store'
import {useWords, type Words} from '../i18n'
import type {Keep} from '../keep/keeping'
import {useNamespaceName} from '../lib/address'
import {useScreen} from '../lib/size'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {Select} from '../parts/Select'
import {StatusMark} from '../parts/StatusMark'
import {tell} from '../shell/notice'
import {isOfTraefik} from './asking'
import {grantFor, hostProblem, withHost, type Door, type HostDraft, type HostWay} from './traefik'
import s from './Network.module.css'

const KeepNew = lazy(() => import('../keep/KeepWindow').then(({New}) => ({default: New})))

/**
 * The port a new host of a Gateway gets, inside its controller: that of the other hosts over HTTPS, or that of Traefik for it
 */
export function securePortOf(gateway: KubeObject, classes: readonly KubeObject[] | undefined, doors: readonly Door[]): number | undefined {
    const {listeners} = gatewayView(gateway, classes)
    const portOf = (wanted: string): number | undefined => listeners.find(({protocol}: ListenerView) => protocol === wanted)?.port
    //A TLS listener may have a port of its own, for another purpose
    return portOf('HTTPS') ?? (isOfTraefik(gateway, classes) ? doors.find(({name}) => name === 'websecure')?.inner : 443) ?? portOf('TLS')
}

const WAYS: readonly HostWay[] = ['https', 'terminate', 'passthrough']

/**
 * HTTPS or TLS for one more host: its name, and the Secret with the certificate. One of another namespace is allowed to this Gateway with it
 * @param tls whether its controller knows TLS routes
 */
/**
 * @param host the one that is wanted, of a route: it cannot be changed then
 * @param space the namespace whose certificates come first, that of the route
 */
export function HostWindow({gateway, port, tls, onClose, host, space: wanted}: { gateway: KubeObject, port: number, tls: boolean, onClose: () => void, host?: string, space?: string }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const namespaces: string[] = useNamespaces(true)
    const here: string | undefined = useNamespaceName()
    const [chosen, setChosen] = useState<string>()
    const first: string | undefined = wanted ?? here
    const space: string = chosen ?? (first && namespaces.includes(first) ? first : gateway.metadata.namespace ?? '')
    //Only within one namespace: the names of all Secrets of the cluster at once are told to nobody. The one of the API server is for nothing else
    const secrets: ListState = useList(space ? {path: pathOfKind(KINDS.secrets, space), table: true, fieldSelector: 'type=kubernetes.io/tls'} : undefined)
    const names: string[] = useMemo(() => (secrets.items ?? []).map(({metadata}: KubeObject) => metadata.name).filter((name: string) => name !== 'k3s-serving').sort(), [secrets.items])
    const [draft, setDraft] = useState<HostDraft>({host: host ?? ''})
    const [tried, setTried] = useState<boolean>(false)
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const problem = hostProblem(draft, gateway, port)
    const may: boolean = useKindRight(KINDS.secrets, space, 'create')
    //A window inside this one. On a phone the two fight for the focus, inside each other or not, in the built pages (seen): there the
    //certificate is made before, under Config
    const {size, short} = useScreen()
    const makes: boolean = may && size !== 'compact' && !short
    const [making, setMaking] = useState<Keep>()
    const make = (): void => setMaking({kind: 'Secret', namespace: space, form: 'tls', onMade: (name: string) => setDraft((was: HostDraft) => ({...was, secret: {namespace: space, name}}))})
    const {way = 'https'} = draft
    const passes: boolean = way === 'passthrough'
    const add = async (): Promise<void> => {
        setTried(true)
        const {secret} = draft
        if (problem || !secret && !passes) return
        setBusy(true)
        setReason(undefined)
        const {alter, make} = orders().manager!
        try {
            //The one that is there already allows the same
            if (secret && !passes && secret.namespace !== gateway.metadata.namespace) await make(KINDS.grants, grantFor(gateway, secret)).catch((error: unknown) => {
                if (reasonOf(error).code !== 'K8S_AlreadyExists') throw error
            })
            await alter(KINDS.gateways, gateway, withHost(gateway, draft, port))
            tell(t.network.hostAdded(draft.host.trim() || t.network.anyHost))
            onClose()
        } catch (error: unknown) {
            setReason(reasonOf(error))
        } finally {
            setBusy(false)
        }
    }
    return (
        <Window open firm={busy} onClose={() => busy || onClose()} title={t.network.addHost} width={480}
            foot={<div className={s.foot}><Push onPress={onClose}>{t.action.cancel}</Push><Push look="main" isPending={busy} onPress={() => void add()}>{t.helm.add}</Push></div>}>
            <div className={s.form}>
                {tls ? <Select label={t.editor.protocol} value={way} onChange={(next: string) => setDraft({...draft, way: next as HostWay})} note={t.network.wayNote[way]} options={WAYS.map((id: HostWay) => ({id, text: t.network.wayOf[id]}))}/> : null}
                <Field label={t.editor.host} code autoFocus={host === undefined} isReadOnly={host !== undefined} autoComplete="off" value={draft.host || (host === '' ? t.network.anyHost : '')} onChange={(host: string) => setDraft({...draft, host})} note={host !== undefined ? undefined : way === 'https' ? t.network.hostNote : t.network.hostNoteTls} wrong={problem && (tried || problem === 'twice') ? t.network.hostWrong[problem] : undefined}/>
                {passes ? null : <div className={s.pair}>
                    <Select label={t.network.certificateIn} value={space} onChange={(next: string) => {
                        setChosen(next)
                        setDraft({...draft, secret: undefined})
                    }} options={namespaces.map((id: string) => ({id, text: id}))}/>
                    <Select label={t.network.certificate} value={draft.secret?.name ?? ''} onChange={(name: string) => setDraft({...draft, secret: {namespace: space, name}})} disabled={!names.length} placeholder={t.network.chooseCertificate} note={t.network.certificateNote}
                        wrong={tried && !draft.secret ? t.editor.problem.required : undefined} options={names.map((id: string) => ({id, text: id}))}/>
                </div>}
                {passes || !makes ? null : <div><Push small look="quiet" icon={Plus} onPress={make}>{t.network.newCertificate}</Push></div>}
                {passes ? null : secrets.items && !names.length ? <p className={s.text} role="status">{makes ? t.network.noCertificatesMake : t.network.noCertificates}</p> : secrets.reason ? <p className={s.warn} role="alert">{reasons.text(secrets.reason, words)}</p> : null}
                {reason ? <div className={s.refused} role="alert"><StatusMark mark="failed" size={15} silent/><p>{reasons.text(reason, words)}{reason.raw ? <small>{reason.raw}</small> : null}</p></div> : null}
            </div>
            {making ? <Suspense><KeepNew keep={making} onClose={() => setMaking(undefined)}/></Suspense> : null}
        </Window>
    )
}
