'use client'

import {useEffect, useMemo, useState, type ReactNode} from 'react'
import {ChevronLeft, SearchX} from 'lucide-react'
import type {Reason} from 'shared'
import type {KubeObject, NamespaceOverview, WorkloadGroup, WorkloadKind, WorkloadView} from 'shared/health'
import {reasonOf} from '../api/http'
import {templateOf} from '../change/orders'
import {changesBetween, same, valueAt} from '../change/patch'
import {KIND_OF} from '../change/removal'
import {useNamespaces, usualNamespace} from '../create/where'
import {keyOfKind, KINDS, pathOfKind, type Kind} from '../data/kinds'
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
import {useGateways, useUsualGateway} from '../network/asking'
import {objectHref} from '../shell/nav'
import {tell} from '../shell/notice'
import {Page} from '../shell/Page'
import {entryFrom, entryOf, hiddenInEntry, newEntry, portsFor, problemsInEntry, type Entering, type EntryDraft, type IngressEntry, type PathEntry, type ServiceEntry, type ServicePort} from './entries'
import {IngressClass, IngressRules, IngressTls, portsOfService, ServicePorts, ServiceType, ServiceWays} from './EntryForms'
import {RouteGateway, RouteHosts, RouteRules} from './RouteForms'
import {idOfGateway, type RouteEntry} from './routes'
import {useClashes} from './clash'
import type {SaveStep} from './model'
import {kept, selects, type Pair, type Problems} from './objects'
import {Cell, Group, Pairs, sayer, Wrong} from './parts'
import {Review} from './Review'
import s from './EditPage.module.css'

const KIND: Record<Entering, Kind> = {Service: KINDS.services, Ingress: KINDS.ingresses, HTTPRoute: KINDS.routes}

const listHref = (kind: Entering, namespace: string | undefined): string => `/services/?${new URLSearchParams({...namespace ? {ns: namespace} : {}, ...kind === 'Service' ? {} : {res: keyOfKind(KIND[kind])}})}`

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
function Form({kind, namespace, namespaces, base, gateway, onAgain}: { kind: Entering, namespace: string, namespaces?: string[], base?: KubeObject, gateway?: string, onAgain: () => void }) {
    const {t} = useWords()
    const go = useGo()
    const [before] = useState<EntryDraft>(() => base ? entryFrom(base, kind) : newEntry(gateway))
    const [draft, setDraft] = useState<EntryDraft>(before)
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
    const steps: SaveStep[] = useMemo(() => {
        const object: KubeObject = entryOf(kind, namespace, draft, before)
        return base ? same(base, object) ? [] : [{what: 'change', kind, name, from: base, to: object}] : [{what: 'create', kind, name, object}]
    }, [kind, namespace, draft, before, base, name])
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
    const hidden: string[] = base ? hiddenInEntry(base, kind) : []
    const first = (): PathEntry => {
        //Most have one Service, or lead to the one that was named last
        const last: PathEntry | undefined = ingress.rules.at(-1)?.paths.at(-1)
        return {path: '/', type: 'Prefix', service: last?.service ?? '', port: last?.port ?? ''}
    }
    const portsOf = (called: string): string[] => portsOfService(services.items ?? [], called)
    const system: number = base ? kept(base.metadata.labels) + kept(base.metadata.annotations) : 0
    const count: number = base && steps[0]?.what === 'change' ? changesBetween(steps[0].from, steps[0].to).length : 0
    const ofRoute = {entry: route, put: putRoute, wrong: mine}
    const firstBackend = (): { service: string, port: string } => {
        const last = route.rules.at(-1)?.backends.at(-1)
        return {service: last?.service ?? '', port: last?.port ?? ''}
    }
    const basic: ReactNode = (
        <Group title={t.editor.parts.basic}>
            {base ? <dl className={s.fixed}><dt>{t.editor.kind}</dt><dd>{kind}</dd><dt>{t.editor.name}</dt><dd><code>{name}</code></dd><dt>{t.editor.namespace}</dt><dd><code>{namespace}</code></dd></dl> : (
                <div className={s.two}>
                    <Field label={t.editor.name} code autoFocus autoComplete="off" value={own.name} onChange={(to: string) => kind === 'Service' ? putService({name: to}) : kind === 'Ingress' ? putIngress({name: to}) : putRoute({name: to})} wrong={problems['network|it|name'] === 'twice' ? t.create.taken : mine('name')} note={t.editor.fixed}/>
                    <Select label={t.editor.namespace} value={namespace} onChange={(to: string) => setQuery({ns: to})} options={(namespaces ?? []).map((id: string) => ({id, text: id}))}/>
                </div>
            )}
            {kind === 'HTTPRoute' ? null : <div className={s.two}>{kind === 'Service' ? <ServiceType entry={service} put={putService}/> : <IngressClass entry={ingress} put={putIngress}/>}</div>}
            {kind === 'Service' ? <ServiceWays entry={service} put={putService}/> : null}
            {kind === 'Service' ? <Check label={t.entry.early} note={t.entry.earlyNote} value={draft.early} onChange={(early: boolean) => put({early})}/> : null}
        </Group>
    )
    return (
        <Page back={<button type="button" className={cx('ctl', s.back)} onClick={leave}><ChevronLeft size={18} aria-hidden/>{base ? name : t.removal.kinds[kind]}</button>} name={title} title={null}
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
                    ) : kind === 'HTTPRoute' ? (
                        <>
                            <Group title={t.route.way}><RouteGateway {...ofRoute} namespace={namespace}/><RouteHosts {...ofRoute}/></Group>
                            <Group title={t.entry.rules} wide note={t.route.rulesNote}><RouteRules {...ofRoute} namespace={namespace} services={named(services)} first={firstBackend} portsOf={portsOf}/></Group>
                        </>
                    ) : (
                        <>
                            <Group title={t.editor.tls}><IngressTls entry={ingress} put={putIngress} namespace={namespace}/></Group>
                            <Group title={t.entry.rules} wide note={t.entry.rulesNote}><IngressRules entry={ingress} put={putIngress} wrong={mine} services={named(services)} first={first} portsOf={portsOf}/></Group>
                            <Group title={t.entry.other} note={t.entry.otherNote}>
                                <div className={s.pair}>
                                    <Cell label={t.editor.services} value={draft.other.service} placeholder={t.editor.none} options={named(services)} wrong={!!mine('other') && mine('other') !== t.editor.problem.port} onChange={(to: string) => put({other: {...draft.other, service: to}})}/>
                                    <Cell label={t.editor.port} value={draft.other.port} options={portsOf(draft.other.service)} wrong={mine('other') === t.editor.problem.port} onChange={(port: string) => put({other: {...draft.other, port}})}/>
                                    <Wrong>{mine('other')}</Wrong>
                                </div>
                            </Group>
                        </>
                    )}
                    <Group title={t.editor.labels}><Pairs value={draft.labels} onChange={(labels: Pair[]) => put({labels})} wrong={wrong} which="labels"/></Group>
                    <Group title={t.editor.annotations}><Pairs value={draft.annotations} onChange={(annotations: Pair[]) => put({annotations})} wrong={wrong} which="annotations" system={system}/></Group>
                </div>
            </div>
            {reviewing ? <Review namespace={namespace} main={kind} steps={reviewing} notes={clashes(reviewing.flatMap((step: SaveStep) => step.what === 'create' ? [step.object] : step.what === 'change' ? [step.to] : []).map((object: KubeObject) => ({...object, kind})))} onBack={() => setReviewing(undefined)} onAgain={onAgain} onSaved={() => {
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

function Making({kind}: { kind: Entering }) {
    const {t} = useWords()
    const asked: string | undefined = useQuery('ns')
    const namespaces: string[] = useNamespaces(false)
    const known: boolean = useSnapshot(hasCluster)
    const [turn, setTurn] = useState<number>(0)
    const gateways: readonly KubeObject[] | undefined = useGateways()
    const usual: KubeObject | undefined = useUsualGateway(usualNamespace(asked, namespaces))
    if (kind === 'HTTPRoute' && !gateways) return <Page name={t.entry.title[kind]}><Waiting/></Page>
    if (namespaces.length) return <Form key={turn} kind={kind} gateway={usual && idOfGateway(usual)} namespace={usualNamespace(asked, namespaces)} namespaces={namespaces} onAgain={() => setTurn(turn + 1)}/>
    return <Page name={t.entry.title[kind]}>{known ? <EmptyState icon={SearchX} title={t.change.readOnly}><p>{t.change.readOnlyText}</p></EmptyState> : <Waiting/>}</Page>
}

function Opening({kind, namespace, name}: { kind: Entering, namespace: string, name: string }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const [object, setObject] = useState<KubeObject>()
    const [reason, setReason] = useState<Reason>()
    const [turn, setTurn] = useState<number>(0)
    const may: boolean | undefined = useAnswer(namespace, `update:${KIND[kind].group}/${KIND[kind].resource}`)
    useEffect(() => {
        let wanted: boolean = true
        setObject(undefined)
        setReason(undefined)
        orders().read(pathOfKind(KIND[kind], namespace, name)).then((found: KubeObject) => wanted && setObject(found), (error: unknown) => wanted && setReason(reasonOf(error)))
        return () => {
            wanted = false
        }
    }, [kind, namespace, name, turn])
    const back: ReactNode = <Link href={objectHref(keyOfKind(KIND[kind]), namespace, name)} className={cx('ctl', s.back)}><ChevronLeft size={18} aria-hidden/>{name}</Link>
    if (reason) return <Page back={back} name={name} title={null}><EmptyState icon={SearchX} title={t.object.gone}><p>{reasons.text(reason, words)}</p></EmptyState></Page>
    if (!object || may === undefined) return <Page back={back} name={name} title={null}><Waiting/></Page>
    if (!may) return <Page back={back} name={name} title={null}><EmptyState icon={SearchX} title={t.change.readOnly}><p>{t.change.readOnlyText}</p></EmptyState></Page>
    return <Form key={`${turn}/${object.metadata.uid}`} kind={kind} namespace={namespace} base={object} onAgain={() => setTurn(turn + 1)}/>
}

/**
 * A Service, an Ingress or an HTTPRoute on a page of its own: a new one, or with a name the one that is changed
 */
export function EntryPage() {
    const {t} = useWords()
    const kind: string | undefined = useQuery('kind')
    const namespace: string | undefined = useQuery('ns')
    const name: string | undefined = useQuery('name')
    if (!orders().manager || kind !== 'Service' && kind !== 'Ingress' && kind !== 'HTTPRoute' || name && !namespace) return <Page name={t.pages.gone}><EmptyState icon={SearchX} title={t.pages.gone}><p>{t.pages.goneText}</p></EmptyState></Page>
    return name ? <Opening key={`${kind}/${namespace}/${name}`} kind={kind} namespace={namespace!} name={name}/> : <Making key={kind} kind={kind}/>
}
