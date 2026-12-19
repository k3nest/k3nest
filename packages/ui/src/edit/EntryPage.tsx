'use client'

import {useEffect, useMemo, useState, type ReactNode} from 'react'
import {ChevronLeft, SearchX} from 'lucide-react'
import type {Reason} from 'shared'
import {gatewayView, redirectsFor, ROUTE_KINDS, type KubeObject, type ListenerView, type NamespaceOverview, type RouteKind, type WorkloadGroup, type WorkloadKind, type WorkloadView} from 'shared/health'
import {reasonOf} from '../api/http'
import {templateOf} from '../change/orders'
import {changesBetween, valueAt} from '../change/patch'
import {KIND_OF} from '../change/removal'
import {useNamespaces, usualNamespace} from '../create/where'
import {keyOfKind, KINDS, pathOfKind, ROUTES, type Kind} from '../data/kinds'
import type {ListState} from '../data/list'
import type {Snapshot} from '../data/model'
import {orders, useAnswer, useList, useNamespace, useReachable, useSnapshot} from '../data/store'
import {useWords, type Words} from '../i18n'
import {setQuery, useQuery} from '../lib/address'
import {cx} from '../lib/cx'
import {Link, useGo} from '../lib/Link'
import {EmptyState, Waiting} from '../overview/Empty'
import {Check} from '../parts/Check'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {Select} from '../parts/Select'
import {StatusMark} from '../parts/StatusMark'
import {useGatewayClasses, useGateways, useRouteKinds, useUsualGateway, useWays} from '../network/asking'
import {objectHref} from '../shell/nav'
import {tell} from '../shell/notice'
import {Page} from '../shell/Page'
import {entryFrom, hiddenInEntry, newEntry, portsFor, problemsInEntry, type Entering, type EntryDraft, type IngressEntry, type PathEntry, type ServiceEntry, type ServicePort} from './entries'
import {IngressClass, IngressRedirect, IngressRules, IngressTls, portsOfService, ServicePorts, ServiceType, ServiceWays} from './EntryForms'
import {RouteGateway, RouteHosts, RouteHttps, RouteListener, RouteRules} from './RouteForms'
import {entrySteps} from './secure'
import {emptyRoute, hasHosts, hasMatches, idOfGateway, isRouteKind, type RouteEntry} from './routes'
import {useClashes} from './clash'
import type {SaveStep} from './model'
import {kept, selects, type Pair, type Problems} from './objects'
import {Cell, Group, Pairs, sayer, Wrong} from './parts'
import {Review} from './Review'
import s from './EditPage.module.css'

const KIND: Record<Entering, Kind> = {Service: KINDS.services, Ingress: KINDS.ingresses, ...ROUTES}

const listHref = (kind: Entering, namespace: string | undefined): string => `/services/?${new URLSearchParams({...namespace ? {ns: namespace} : {}, ...kind === 'Service' ? {} : {res: keyOfKind(isRouteKind(kind) ? KINDS.routes : KIND[kind])}})}`

/**
 * The labels of the pods a Service leads to: typed, or taken from a workload. Beside them how many pods there are with these,
 * as a Service that leads nowhere is accepted without a word
 */
function Selector({draft, namespace, taken, put, wrong, onPorts}: { draft: EntryDraft, namespace: string, taken: readonly string[], put: (next: Partial<EntryDraft>) => void, wrong: (which: string | number, field: string) => string | undefined, onPorts: (ports: string[]) => void }) {
    const words: Words = useWords()
    const {t} = words
    const [chosen, setChosen] = useState<string>('')
    const [reason, setReason] = useState<Reason>()
    const overview: NamespaceOverview | undefined | null = useNamespace(namespace, 'kind')
    const pods: ListState = useList(namespace ? {path: pathOfKind(KINDS.pods, namespace), table: true} : undefined)
    const workloads: WorkloadView[] = useMemo(() => (overview?.groups ?? []).flatMap((group: WorkloadGroup) => group.workloads).filter(({kind}: WorkloadView) => kind === 'Deployment' || kind === 'StatefulSet' || kind === 'DaemonSet'), [overview])
    const {service, selector} = draft
    const labels: Record<string, string> = Object.fromEntries(selector.filter(({name}: Pair) => name.trim()).map(({name, value}: Pair) => [name.trim(), value.trim()]))
    const count: number | undefined = Object.keys(labels).length ? pods.items?.filter(({metadata}: KubeObject) => selects(labels, metadata.labels)).length : undefined
    //What the containers listen on is known only when the workload was read
    const take = (id: string): void => {
        setChosen(id)
        setReason(undefined)
        const [kind, name] = id.split('/') as [WorkloadKind, string]
        if (!name) return
        orders().read(pathOfKind(KIND_OF[kind], namespace, name)).then((object: KubeObject) => {
            const template = valueAt(object, templateOf(kind)) as KubeObject | undefined
            const ports = ((template?.spec?.containers ?? []) as { ports?: { name?: string, protocol?: string, containerPort: number }[] }[]).flatMap(({ports: all = []}) => all).map(({name: called, protocol, containerPort}) => ({name: called, protocol, port: String(containerPort)}))
            const found: Record<string, string> = object.spec?.selector?.matchLabels ?? template?.metadata?.labels ?? {}
            const empty: boolean = !service.ports.some(({port, target}: ServicePort) => port.trim() || target.trim())
            onPorts(ports.flatMap(({name: called, port}) => [called ?? '', port]).filter(Boolean))
            put({
                selector: Object.entries(found).map(([key, value]) => ({name: key, value})),
                //What was typed already stays
                service: {...service, ...service.origin || service.name.trim() || taken.includes(name) ? {} : {name}, ...service.origin || !empty ? {} : {ports: portsFor(ports)}}
            })
        }, (error: unknown) => setReason(reasonOf(error)))
    }
    return (
        <Group title={t.entry.selector} note={t.entry.selectorNote}>
            <Select label={t.entry.from} value={chosen} onChange={take} note={reason ? undefined : t.entry.fromNote} wrong={reason && words.reasons.text(reason, words)}
                options={[{id: '', text: t.editor.none}, ...workloads.map(({kind, name}: WorkloadView) => ({id: `${kind}/${name}`, text: name}))]}/>
            <Pairs value={selector} onChange={(next: Pair[]) => put({selector: next})} wrong={wrong} which="selector"/>
            {count === undefined ? null : <p className={count ? s.note : s.warn} role="status">{count ? t.entry.matches(count) : <><StatusMark mark="warning" size={15} silent/>{t.entry.matchesNone}</>}</p>}
        </Group>
    )
}

const named = ({items}: ListState): string[] => (items ?? []).map(({metadata}: KubeObject) => metadata.name)

/**
 * The form, for a new one and for one that is there
 */
/**
 * @param partner of a route: the one beside it that sends it on to HTTPS
 */
function Form({kind, namespace, namespaces, base, partner, first: begun, carried, onKind, onAgain}: { kind: Entering, namespace: string, namespaces?: string[], base?: KubeObject, partner?: KubeObject, first?: RouteEntry, carried?: EntryDraft, onKind?: (kind: RouteKind, draft: EntryDraft) => void, onAgain: () => void }) {
    const {t} = useWords()
    const go = useGo()
    const ways = useWays()
    const [before] = useState<EntryDraft>(() => base ? entryFrom(base, kind, partner) : newEntry(begun))
    const [draft, setDraft] = useState<EntryDraft>(() => carried ? asKind(before, carried) : before)
    const [tried, setTried] = useState<boolean>(false)
    const [leaving, setLeaving] = useState<boolean>(false)
    const [reviewing, setReviewing] = useState<SaveStep[]>()
    const [targets, setTargets] = useState<string[]>([])
    const reachable: boolean = useReachable('cluster')
    //An Ingress wants to know the ports of the Services, and all names that are taken
    const services: ListState = useList(namespace ? {path: pathOfKind(KINDS.services, namespace)} : undefined)
    const others: ListState = useList(namespace && kind !== 'Service' ? {path: pathOfKind(KIND[kind], namespace)} : undefined)
    const problems: Problems = useMemo(() => problemsInEntry(kind, draft, before, base ? [] : named(kind === 'Service' ? services : others), new Set(named(services))), [kind, draft, before, base, services, others])
    const {service, ingress, route} = draft
    const own: { name: string } = kind === 'Service' ? service : kind === 'Ingress' ? ingress : route
    const name: string = base?.metadata.name ?? own.name.trim()
    const steps: SaveStep[] = useMemo(() => entrySteps(kind, namespace, draft, before, ways), [kind, namespace, draft, before, ways])
    const clashes = useClashes()
    const faults: string[] = Object.keys(problems)
    const changed: boolean = base ? steps.length > 0 : draft !== before
    useEffect(() => {
        if (!changed) return
        const ask = (event: BeforeUnloadEvent): void => event.preventDefault()
        addEventListener('beforeunload', ask)
        return () => removeEventListener('beforeunload', ask)
    }, [changed])
    const put = (next: Partial<EntryDraft>): void => setDraft((was: EntryDraft) => ({...was, ...next}))
    const putService = (next: Partial<ServiceEntry>): void => setDraft((was: EntryDraft) => ({...was, service: {...was.service, ...next}}))
    const putIngress = (next: Partial<IngressEntry>): void => setDraft((was: EntryDraft) => ({...was, ingress: {...was.ingress, ...next}}))
    const putRoute = (next: Partial<RouteEntry>): void => setDraft((was: EntryDraft) => ({...was, route: {...was.route, ...next}}))
    const wrong = sayer(problems, t.editor.problem, tried)('network')
    const mine = (field: string): string | undefined => wrong('it', field)
    const page: string = objectHref(keyOfKind(KIND[kind]), namespace, name)
    const from: string = base ? page : listHref(kind, namespace)
    const title: string = base ? t.editor.title(name) : t.entry.title[kind]
    const leave = (): void => changed ? setLeaving(true) : go(from)
    const next = (): void => {
        setTried(true)
        if (!faults.length && steps.length) setReviewing(steps)
    }
    const hidden: string[] = base ? hiddenInEntry(base, kind, partner) : []
    const first = (): PathEntry => {
        //Most have one Service, or lead to the one that was named last
        const last: PathEntry | undefined = ingress.rules.at(-1)?.paths.at(-1)
        return {path: '/', type: 'Prefix', service: last?.service ?? '', port: last?.port ?? ''}
    }
    const portsOf = (called: string): string[] => portsOfService(services.items ?? [], called)
    const system: number = base ? kept(base.metadata.labels) + kept(base.metadata.annotations) : 0
    const count: number = steps.reduce((sum: number, step: SaveStep) => sum + (step.what === 'change' ? changesBetween(step.from, step.to).length : 1), 0)
    const ofRoute = {entry: route, put: putRoute, wrong: mine}
    const firstBackend = (): { service: string, port: string } => {
        const last = route.rules.at(-1)?.backends.at(-1)
        return {service: last?.service ?? '', port: last?.port ?? ''}
    }
    const basic: ReactNode = (
        <Group title={t.editor.parts.basic}>
            {isRouteKind(kind) && !base ? <div className={s.two}><KindOfRoute kind={kind} onChange={(next: RouteKind) => onKind?.(next, draft)}/></div> : null}
            {base ? <dl className={s.fixed}><dt>{t.editor.kind}</dt><dd>{kind}</dd><dt>{t.editor.name}</dt><dd><code>{name}</code></dd><dt>{t.editor.namespace}</dt><dd><code>{namespace}</code></dd></dl> : (
                <div className={s.two}>
                    <Field label={t.editor.name} code autoFocus autoComplete="off" value={own.name} onChange={(to: string) => kind === 'Service' ? putService({name: to}) : kind === 'Ingress' ? putIngress({name: to}) : putRoute({name: to})} wrong={problems['network|it|name'] === 'twice' ? t.create.taken : mine('name')} note={t.editor.fixed}/>
                    <Select label={t.editor.namespace} value={namespace} onChange={(to: string) => setQuery({ns: to})} options={(namespaces ?? []).map((id: string) => ({id, text: id}))}/>
                </div>
            )}
            {isRouteKind(kind) ? null : <div className={s.two}>{kind === 'Service' ? <ServiceType entry={service} put={putService}/> : <IngressClass entry={ingress} put={putIngress}/>}</div>}
            {kind === 'Service' ? <ServiceWays entry={service} put={putService}/> : null}
            {kind === 'Service' ? <Check label={t.entry.early} note={t.entry.earlyNote} value={draft.early} onChange={(early: boolean) => put({early})}/> : null}
        </Group>
    )
    return (
        <Page back={<button type="button" className={cx('ctl', s.back)} onClick={leave}><ChevronLeft size={18} aria-hidden/>{base ? name : isRouteKind(kind) ? t.sub.routes : t.removal.kinds[kind]}</button>} name={title} title={null}
            actions={<><Push onPress={leave}>{t.editor.cancel}</Push><Push look="main" isDisabled={!reachable || !changed} onPress={next}>{base ? t.editor.save : t.create.go}</Push></>}>
            <div className={s.page}>
                <header className={s.title}>
                    <h1>{title}</h1>
                    <p role="status" data-bad={tried && faults.length > 0 || undefined}>{tried && faults.length ? (base ? t.editor : t.creation).wrong(faults.length) : base ? count ? t.editor.changed(count) : t.editor.unchanged : t.entry.text[kind]}</p>
                </header>
                {hidden.length ? <p className={s.hidden}>{t.editor.hidden(hidden.join(', '))}</p> : null}
                <div className={s.groups}>
                    {basic}
                    {kind === 'Service' ? (
                        <>
                            <Selector key={namespace} draft={draft} namespace={namespace} taken={named(services)} put={put} wrong={wrong} onPorts={setTargets}/>
                            <Group title={t.edit.port} wide><ServicePorts entry={service} put={putService} wrong={mine} targets={targets}/></Group>
                        </>
                    ) : isRouteKind(kind) ? (
                        <>
                            <Group title={t.route.way}><RouteGateway {...ofRoute} namespace={namespace}/>{hasHosts(kind) ? <RouteHosts {...ofRoute}/> : <RouteListener {...ofRoute}/>}<RouteHttps {...ofRoute} namespace={namespace} ways={ways}/></Group>
                            <Group title={kind === 'HTTPRoute' ? t.route.rules : hasMatches(kind) ? t.entry.rules : t.service.backends} wide note={kind === 'HTTPRoute' ? t.route.rulesNote : kind === 'GRPCRoute' ? t.route.callsNote : undefined}><RouteRules {...ofRoute} namespace={namespace} services={named(services)} first={firstBackend} portsOf={portsOf} redirects/></Group>
                        </>
                    ) : (
                        <>
                            <Group title={t.entry.other} note={t.entry.otherNote}>
                                <div className={s.pair}>
                                    <Cell label={t.editor.services} value={draft.other.service} placeholder={t.editor.none} options={named(services)} wrong={!!mine('other') && mine('other') !== t.editor.problem.port} onChange={(to: string) => put({other: {...draft.other, service: to}})}/>
                                    <Cell label={t.editor.port} value={draft.other.port} options={portsOf(draft.other.service)} wrong={mine('other') === t.editor.problem.port} onChange={(port: string) => put({other: {...draft.other, port}})}/>
                                    <Wrong>{mine('other')}</Wrong>
                                </div>
                            </Group>
                            <Group title={t.entry.rules} wide note={t.entry.rulesNote}><IngressRules entry={ingress} put={putIngress} wrong={mine} services={named(services)} first={first} portsOf={portsOf} namespace={namespace}/><IngressRedirect entry={ingress} put={putIngress} ways={ways}/></Group>
                            {ingress.tls.length ? <Group title={t.editor.tlsOthers}><IngressTls entry={ingress} put={putIngress} namespace={namespace}/></Group> : null}
                        </>
                    )}
                    <Group title={t.editor.labels}><Pairs value={draft.labels} onChange={(labels: Pair[]) => put({labels})} wrong={wrong} which="labels"/></Group>
                    <Group title={t.editor.annotations}><Pairs value={draft.annotations} onChange={(annotations: Pair[]) => put({annotations})} wrong={wrong} which="annotations" system={system}/></Group>
                </div>
            </div>
            {reviewing ? <Review namespace={namespace} main={kind} steps={reviewing} notes={clashes(reviewing.flatMap((step: SaveStep) => step.what === 'create' ? [{...step.object, kind: step.kind}] : step.what === 'change' ? [{...step.to, kind: step.kind}] : []))} onBack={() => setReviewing(undefined)} onAgain={onAgain} onSaved={() => {
                tell(base ? t.editor.saved : t.creation.made(name))
                setDraft(before)
                go(page)
            }} fresh={base ? undefined : {onMade: () => undefined, onOpen: () => go(page)}}/> : null}
            <Window open={leaving} onClose={() => setLeaving(false)} title={title} alert width={420} foot={<div className={s.foot}><Push onPress={() => setLeaving(false)}>{t.editor.back}</Push><Push look="danger" onPress={() => {
                setDraft(before)
                go(from)
            }}>{base ? t.editor.discard : t.creation.discard}</Push></div>}><p>{base ? t.editor.leave : t.creation.leave}</p></Window>
        </Page>
    )
}

const hasCluster = (snapshot: Snapshot): boolean => !!snapshot.cluster

/**
 * A new route of another kind, with what both kinds have of what was typed already
 */
const asKind = (next: EntryDraft, {route: {name, hosts, rules: [rule]}, labels, annotations}: EntryDraft): EntryDraft =>
    ({...next, labels, annotations, route: {...next.route, name, hosts, rules: rule ? [{...next.route.rules[0], backends: rule.backends}] : next.route.rules}})

/**
 * The kinds of routes that can come to something here. The form is another one for each
 */
function KindOfRoute({kind, onChange}: { kind: RouteKind, onChange: (kind: RouteKind) => void }) {
    const {t} = useWords()
    const kinds: readonly RouteKind[] = useRouteKinds() ?? []
    return <Select label={t.object.kind} value={kind} onChange={(next: string) => onChange(next as RouteKind)} options={ROUTE_KINDS.filter((one: RouteKind) => one === kind || kinds.includes(one)).map((id: RouteKind) => ({id, text: t.route.kinds[id]}))}/>
}

function Making({kind}: { kind: Entering }) {
    const {t} = useWords()
    const asked: string | undefined = useQuery('ns')
    const namespaces: string[] = useNamespaces(false)
    const known: boolean = useSnapshot(hasCluster)
    const [turn, setTurn] = useState<number>(0)
    const [carried, setCarried] = useState<EntryDraft>()
    const gateways: readonly KubeObject[] | undefined = useGateways()
    const classes: readonly KubeObject[] | undefined = useGatewayClasses()
    const route: RouteKind | undefined = isRouteKind(kind) ? kind : undefined
    const space: string = usualNamespace(asked, namespaces)
    const fitting: KubeObject | undefined = useUsualGateway(space, route)
    const other: KubeObject | undefined = useUsualGateway(space)
    //One that has no listener for it yet, if need be: the form says what is missing
    const wanted: string | undefined = useQuery('gateway')
    const host: string = useQuery('host') ?? ''
    const usual: KubeObject | undefined = gateways?.find((one: KubeObject) => idOfGateway(one) === wanted) ?? fitting ?? other
    if (route && (!gateways || !classes)) return <Page name={t.entry.title[kind]}><Waiting/></Page>
    const listeners: string[] = route && usual ? gatewayView(usual, classes).listeners.filter(({kinds}: ListenerView) => kinds.includes(route)).map(({name}: ListenerView) => name) : []
    if (namespaces.length) return <Form key={`${turn}/${kind}`} kind={kind} carried={carried} onKind={(next: RouteKind, draft: EntryDraft) => {
        setCarried(draft)
        setQuery({kind: next})
    }} first={route && {...emptyRoute(route, usual && idOfGateway(usual), hasHosts(route) || listeners.length !== 1 ? '' : listeners[0]), hosts: host}} namespace={usualNamespace(asked, namespaces)} namespaces={namespaces} onAgain={() => {
        setCarried(undefined)
        setTurn(turn + 1)
    }}/>
    return <Page name={t.entry.title[kind]}>{known ? <EmptyState icon={SearchX} title={t.change.readOnly}><p>{t.change.readOnlyText}</p></EmptyState> : <Waiting/>}</Page>
}

function Opening({kind, namespace, name}: { kind: Entering, namespace: string, name: string }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const [object, setObject] = useState<KubeObject>()
    const [partner, setPartner] = useState<KubeObject>()
    const [reason, setReason] = useState<Reason>()
    const [turn, setTurn] = useState<number>(0)
    const may: boolean | undefined = useAnswer(namespace, `update:${KIND[kind].group}/${KIND[kind].resource}`)
    useEffect(() => {
        let wanted: boolean = true
        setObject(undefined)
        setReason(undefined)
        //Of an HTTPRoute, the one beside it that sends it on to HTTPS: it is changed with it
        const beside: Promise<KubeObject | undefined> = kind === 'HTTPRoute' ? orders().read(pathOfKind(KINDS.routes, namespace)).then((all) => ((all as unknown as { items?: KubeObject[] }).items ?? []).find((one: KubeObject) => redirectsFor(one) === name)) : Promise.resolve(undefined)
        Promise.all([orders().read(pathOfKind(KIND[kind], namespace, name)), beside]).then(([found, other]: [KubeObject, KubeObject | undefined]) => {
            if (!wanted) return
            setPartner(other && {apiVersion: 'gateway.networking.k8s.io/v1', kind: 'HTTPRoute', ...other})
            setObject(found)
        }, (error: unknown) => wanted && setReason(reasonOf(error)))
        return () => {
            wanted = false
        }
    }, [kind, namespace, name, turn])
    const back: ReactNode = <Link href={objectHref(keyOfKind(KIND[kind]), namespace, name)} className={cx('ctl', s.back)}><ChevronLeft size={18} aria-hidden/>{name}</Link>
    if (reason) return <Page back={back} name={name} title={null}><EmptyState icon={SearchX} title={t.object.gone}><p>{reasons.text(reason, words)}</p></EmptyState></Page>
    if (!object || may === undefined) return <Page back={back} name={name} title={null}><Waiting/></Page>
    if (!may) return <Page back={back} name={name} title={null}><EmptyState icon={SearchX} title={t.change.readOnly}><p>{t.change.readOnlyText}</p></EmptyState></Page>
    return <Form key={`${turn}/${object.metadata.uid}`} kind={kind} namespace={namespace} base={object} partner={partner} onAgain={() => setTurn(turn + 1)}/>
}

/**
 * A Service, an Ingress or a route on a page of its own: a new one, or with a name the one that is changed
 */
export function EntryPage() {
    const {t} = useWords()
    const kind: string | undefined = useQuery('kind')
    const namespace: string | undefined = useQuery('ns')
    const name: string | undefined = useQuery('name')
    if (!orders().manager || kind !== 'Service' && kind !== 'Ingress' && !isRouteKind(kind) || name && !namespace) return <Page name={t.pages.gone}><EmptyState icon={SearchX} title={t.pages.gone}><p>{t.pages.goneText}</p></EmptyState></Page>
    return name ? <Opening key={`${kind}/${namespace}/${name}`} kind={kind} namespace={namespace!} name={name}/> : <Making key={isRouteKind(kind) ? 'route' : kind} kind={kind}/>
}
