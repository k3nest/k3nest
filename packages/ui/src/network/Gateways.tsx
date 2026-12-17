'use client'

import {useMemo, useState, type ReactNode} from 'react'
import {Inbox, Plus, Trash2} from 'lucide-react'
import type {Reason} from 'shared'
import {gatewayView, type GatewayView, type KubeObject, type ListenerView, type RouteKind, type SecretName} from 'shared/health'
import {reasonOf} from '../api/http'
import {useKindRight} from '../change/rights'
import {useNamespaces} from '../create/where'
import {keyOfKind, KINDS, pathOfKind} from '../data/kinds'
import type {ListState} from '../data/list'
import {orders, useList, useReachable} from '../data/store'
import {useWords, type Words} from '../i18n'
import {useNamespaceName} from '../lib/address'
import {Link, useGo} from '../lib/Link'
import {DataTable, type Column, type Row} from '../lists/DataTable'
import {NotYet} from '../lists/KindList'
import {EmptyState} from '../overview/Empty'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {Select} from '../parts/Select'
import {StatusMark} from '../parts/StatusMark'
import {idOfGateway} from '../edit/routes'
import {entryHref, objectHref} from '../shell/nav'
import {saying, tell} from '../shell/notice'
import {ensureGateway, isOfTraefik, knows, useDoors, useGatewayApi, useRoutes, useRunning} from './asking'
import {Leads} from './Leads'
import {leadsOf, textOf, type Lead} from './lead'
import {grantFor, hostProblem, isOver, releaseOf, TRAEFIK_CONTROLLER, withHost, withoutListener, type Door, type HostDraft, type HostWay} from './traefik'
import s from './Network.module.css'

const CLASSES: string = keyOfKind(KINDS.ingressClasses)

const WAYS: readonly HostWay[] = ['https', 'terminate', 'passthrough']

const idOf = ({namespace, name}: SecretName): string => `${namespace}/${name}`

/**
 * HTTPS or TLS for one more host: its name, and the Secret with the certificate. One of another namespace is allowed to this Gateway with it
 * @param tls whether its controller knows TLS routes
 */
function HostWindow({gateway, port, tls, onClose}: { gateway: KubeObject, port: number, tls: boolean, onClose: () => void }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const namespaces: string[] = useNamespaces(true)
    const here: string | undefined = useNamespaceName()
    const [chosen, setChosen] = useState<string>()
    const space: string = chosen ?? (here && namespaces.includes(here) ? here : gateway.metadata.namespace ?? '')
    //Only within one namespace: the names of all Secrets of the cluster at once are told to nobody. The one of the API server is for nothing else
    const secrets: ListState = useList(space ? {path: pathOfKind(KINDS.secrets, space), table: true, fieldSelector: 'type=kubernetes.io/tls'} : undefined)
    const names: string[] = useMemo(() => (secrets.items ?? []).map(({metadata}: KubeObject) => metadata.name).filter((name: string) => name !== 'k3s-serving').sort(), [secrets.items])
    const [draft, setDraft] = useState<HostDraft>({host: ''})
    const [tried, setTried] = useState<boolean>(false)
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const problem = hostProblem(draft, gateway, port)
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
                <Field label={t.editor.host} code autoFocus autoComplete="off" value={draft.host} onChange={(host: string) => setDraft({...draft, host})} note={way === 'https' ? t.network.hostNote : t.network.hostNoteTls} wrong={problem && (tried || problem === 'twice') ? t.network.hostWrong[problem] : undefined}/>
                {passes ? null : <div className={s.pair}>
                    <Select label={t.network.certificateIn} value={space} onChange={(next: string) => {
                        setChosen(next)
                        setDraft({...draft, secret: undefined})
                    }} options={namespaces.map((id: string) => ({id, text: id}))}/>
                    <Select label={t.network.certificate} value={draft.secret?.name ?? ''} onChange={(name: string) => setDraft({...draft, secret: {namespace: space, name}})} disabled={!names.length} note={t.network.certificateNote}
                        wrong={tried && !draft.secret ? t.editor.problem.required : undefined} options={names.map((id: string) => ({id, text: id}))}/>
                </div>}
                {passes ? null : secrets.items && !names.length ? <p className={s.text} role="status">{t.network.noCertificates}</p> : secrets.reason ? <p className={s.warn} role="alert">{reasons.text(secrets.reason, words)}</p> : null}
                {reason ? <div className={s.refused} role="alert"><StatusMark mark="failed" size={15} silent/><p>{reasons.text(reason, words)}{reason.raw ? <small>{reason.raw}</small> : null}</p></div> : null}
            </div>
        </Window>
    )
}

/**
 * The words of the controller go behind ours, in the punctuation of the language
 */
const useSaid = (): (text: string, raw?: string) => string => {
    const {language} = useWords()
    return (text, raw) => raw ? `${text}${language === 'zh' ? '：' : ': '}${raw}` : text
}

const isSecure = (protocol: string): boolean => protocol === 'HTTPS' || protocol === 'TLS'

function Listeners({gateway, all, classes, doors}: { gateway: KubeObject, all: readonly KubeObject[], classes: readonly KubeObject[], doors: readonly Door[] }) {
    const {t, language} = useWords()
    const saidOf = useSaid()
    const go = useGo()
    const may: boolean = useKindRight(KINDS.gateways, gateway.metadata.namespace, 'update')
    const reachable: boolean = useReachable('cluster')
    const view: GatewayView = useMemo(() => gatewayView(gateway, classes), [gateway, classes])
    //Only Traefik has other ports inside than it is open at. All others take the ones of the listeners
    const ours: boolean = isOfTraefik(gateway, classes)
    const tls: boolean = view.listeners.some(({kinds}: ListenerView) => kinds.includes('TLSRoute')) || classes.some((one: KubeObject) => one.metadata.name === view.className && knows(one, 'TLSRoute'))
    const [adding, setAdding] = useState<boolean>(false)
    const [dropping, setDropping] = useState<ListenerView>()
    const [busy, setBusy] = useState<boolean>(false)
    const portOf = (wanted: string): number | undefined => view.listeners.find(({protocol}: ListenerView) => protocol === wanted)?.port
    //A TLS listener may have a port of its own, for another purpose
    const secure: number | undefined = portOf('HTTPS') ?? (ours ? doors.find(({name}) => name === 'websecure')?.inner : 443) ?? portOf('TLS')
    const here: string | undefined = useNamespaceName()
    const makes: boolean = useKindRight(KINDS.routes, here, 'create')
    const routes: readonly KubeObject[] | undefined = useRoutes()
    const services: ListState = useList({path: pathOfKind(KINDS.services)})
    const running: readonly KubeObject[] = useRunning()
    const leads: ReadonlyMap<string, Lead[]> = useMemo(() => new Map(view.listeners.map((one: ListenerView) => [one.name, leadsOf(gateway, one, routes ?? [], services.items, running)])), [gateway, view, routes, services.items, running])
    //The namespace is the one that is open: the form asks for it
    const makeHref = ({host, kinds, protocol}: ListenerView): string | undefined => {
        const kind: RouteKind | undefined = protocol === 'TLS' ? 'TLSRoute' : protocol === 'TCP' ? 'TCPRoute' : protocol === 'UDP' ? 'UDPRoute' : 'HTTPRoute'
        return kinds.includes(kind) ? `${entryHref(kind, here ?? '')}&${new URLSearchParams({gateway: idOfGateway(gateway), ...host ? {host} : {}})}` : undefined
    }
    const columns: Column[] = useMemo(() => [{name: t.editor.protocol}, {name: t.network.port}, {name: t.network.certificate, code: true}, {
        name: t.network.routes, draw: (row: Row) => {
            const one: ListenerView = view.listeners.find(({name}: ListenerView) => name === row.key)!
            return <Leads leads={leads.get(row.key) ?? []} makeHref={makes && view.state !== 'orphaned' ? makeHref(one) : undefined}/>
        }
    }], [t, view, leads, makes, here]) // eslint-disable-line react-hooks/exhaustive-deps
    const rows: Row[] = useMemo(() => view.listeners.map(({name, protocol, port, host, passes, certificates, mark, state, raw}: ListenerView): Row => ({
        //A port without encryption knows no hosts
        key: name, name: host ?? (protocol === 'TCP' || protocol === 'UDP' ? name : t.network.anyHost), mark: view.state === 'ready' ? mark : view.mark, ...view.state !== 'ready' || state === 'ready' ? {} : {why: saidOf(t.network.gatewayState[state], state === 'refused' ? raw : undefined)},
        //The one inside the controller says nothing to anybody
        cells: [protocol === 'TLS' ? t.network.wayOf[passes ? 'passthrough' : 'terminate'] : protocol, view.state === 'orphaned' ? '' : String((ours ? doors.find(({inner}) => inner === port)?.outer : undefined) ?? port), certificates.map((one: SecretName) => one.namespace === gateway.metadata.namespace ? one.name : idOf(one)).join(', '), (leads.get(name) ?? []).map(textOf).join(' ')]
    })), [view, doors, gateway, leads, t]) // eslint-disable-line react-hooks/exhaustive-deps
    const drop = async (): Promise<void> => {
        const {alter, removeEach} = orders().manager!
        const next: KubeObject = withoutListener(gateway, dropping!.name)
        setBusy(true)
        try {
            await alter(KINDS.gateways, gateway, next)
            setDropping(undefined)
            for (const {namespace} of dropping!.certificates.filter((one: SecretName) => one.namespace !== gateway.metadata.namespace)) {
                const grants = ((await orders().read(pathOfKind(KINDS.grants, namespace))) as unknown as { items?: KubeObject[] }).items ?? []
                const over: KubeObject[] = grants.filter((grant: KubeObject) => isOver(grant, all.map((one: KubeObject) => one.metadata.uid === next.metadata.uid ? next : one)))
                if (over.length) await removeEach(over.map(({metadata}: KubeObject) => ({kind: KINDS.grants, name: metadata.name, namespace: metadata.namespace, uid: metadata.uid})), () => undefined)
            }
        } finally {
            setBusy(false)
        }
    }
    const acts = (row: Row): ReactNode => {
        const one: ListenerView | undefined = view.listeners.find(({name}: ListenerView) => name === row.key)
        const href: string | undefined = one && makes && view.state !== 'orphaned' && leads.get(row.key)?.length ? makeHref(one) : undefined
        return (
            <>
                {href ? <IconPush icon={Plus} size={16} label={t.network.createRouteFor(row.name)} isDisabled={!reachable} onPress={() => go(href)}/> : null}
                {may && one && isSecure(one.protocol) && view.listeners.length > 1 ? <IconPush icon={Trash2} size={15} label={t.network.dropHost(row.name)} isDisabled={!reachable} onPress={() => setDropping(one)}/> : null}
            </>
        )
    }
    return (
        <section className={s.panel}>
            <div className={s.head}>
                <h3><Link href={objectHref(keyOfKind(KINDS.gateways), view.namespace, view.name)}>{view.name}</Link><span className={s.faint}>{t.editor.namespace} {view.namespace}</span></h3>
                {may && secure ? <Push icon={Plus} look="main" isDisabled={!reachable} onPress={() => setAdding(true)}>{t.network.addHost}</Push> : null}
            </div>
            {view.state === 'ready' ? null : <p className={s.warn} role="status"><StatusMark mark={view.mark} size={15} silent/>{saidOf(t.network.gatewayState[view.state], view.raw)}</p>}
            <DataTable label={view.name} bare columns={columns} rows={rows} acts={acts} aged={false} title={t.editor.host} empty={null}/>
            {adding ? <HostWindow gateway={gateway} port={secure!} tls={tls} onClose={() => setAdding(false)}/> : null}
            {dropping ? <Window open alert firm={busy} onClose={() => busy || setDropping(undefined)} title={t.network.dropHost(dropping.host ?? t.network.anyHost)} width={440}
                foot={<div className={s.foot}><Push onPress={() => setDropping(undefined)}>{t.action.cancel}</Push><Push look="danger" isPending={busy} onPress={() => saying(drop())}>{t.editor.drop}</Push></div>}><p>{t.network.dropHostText}{dropping.certificates.length ? `${language === 'zh' ? '' : ' '}${t.network.dropHostKept}` : null}</p></Window> : null}
        </section>
    )
}

/**
 * The Gateways there are, with the hosts and certificates of each
 */
export function Gateways({classes}: { classes: readonly KubeObject[] }) {
    const {t} = useWords()
    const api: boolean | undefined = useGatewayApi()
    const gateways: ListState = useList(api ? {path: pathOfKind(KINDS.gateways)} : undefined)
    const kinds: ListState = useList(api ? {path: pathOfKind(KINDS.gatewayClasses)} : undefined)
    const traefik: KubeObject | undefined = classes.find(({spec}: KubeObject) => spec?.controller === TRAEFIK_CONTROLLER)
    const release = traefik && releaseOf(traefik)
    const doors: readonly Door[] = useDoors()
    const may: boolean = useKindRight(KINDS.gateways, release?.namespace, 'create')
    const reachable: boolean = useReachable('cluster')
    const [busy, setBusy] = useState<boolean>(false)
    if (api === undefined || api && (!gateways.items || !kinds.items)) return <NotYet state={gateways}/>
    const none = (title: string, text: string, action?: ReactNode): ReactNode => <div className={s.none}><EmptyState icon={Inbox} title={title}><p>{text}</p>{action}</EmptyState></div>
    if (!api) return none(t.network.noApi, t.network.noDefinitions)
    if (gateways.items!.length) return <>{gateways.items!.map((gateway: KubeObject) => <Listeners key={gateway.metadata.uid} gateway={gateway} all={gateways.items!} classes={kinds.items!} doors={doors}/>)}</>
    if (!kinds.items!.length) return none(t.network.noApi, traefik ? t.network.noApiText : t.network.noControllerGateway, traefik ? <Link href={objectHref(CLASSES, undefined, traefik.metadata.name)} className={s.link}>{t.network.toSettings}</Link> : undefined)
    return none(t.network.noGateway, t.network.noGatewayText, may && release ? <Push look="main" icon={Plus} isPending={busy} isDisabled={!reachable} onPress={() => {
        setBusy(true)
        saying(ensureGateway(release).then((made: boolean) => void (made && tell(t.network.gatewayMade))).finally(() => setBusy(false)))
    }}>{t.network.makeGateway}</Push> : undefined)
}
