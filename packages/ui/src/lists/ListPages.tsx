'use client'

import {useCallback, useEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {Link, useGo} from '../lib/Link'
import {ChevronLeft, ChevronRight, Ellipsis, FileDown, Image, Inbox, Plus} from 'lucide-react'
import type {Reason} from 'shared'
import {DEFAULT_LAYER, MARKS, podView, surroundings, workloadOf, type ClaimView, type EntryView, type InstanceView, type KubeObject, type Mark, type NamespaceOverview, type PodView, type RouteKind, type Surroundings, type WorkloadGroup, type WorkloadKind, type WorkloadView} from 'shared/health'
import {reasonOf} from '../api/http'
import {KIND_OF} from '../change/removal'
import {useKindActs, useKindRight} from '../change/rights'
import {KINDS, keyOfKind, pathOfKind, ROUTES, type Kind} from '../data/kinds'
import type {ListState} from '../data/list'
import type {Trouble} from '../data/model'
import {orders, useList, useNamespace, usePermission, useReachable, useTrouble} from '../data/store'
import {setQuery, useNamespaceName, useQuery} from '../lib/address'
import {cx} from '../lib/cx'
import {NamespaceMenu} from '../carry/NamespaceMenu'
import {NewWorkload} from '../create/NewWorkload'
import {creating} from '../create/creating'
import {NewClaim} from '../create/NewClaim'
import type {Entering} from '../edit/entries'
import {isRouteKind} from '../edit/routes'
import {useGatewayApi} from '../network/asking'
import {KeepActions, NewKeep} from '../keep/KeepActions'
import type {Keeping} from '../keep/model'
import {now} from '../lib/clock'
import {roomy, useScreen} from '../lib/size'
import {pod as podOf} from '../live/project'
import {useWords, type Words} from '../i18n'
import {Actions} from '../overview/Actions'
import {EmptyState, NoNamespace, Refused, Waiting} from '../overview/Empty'
import {Missing} from '../overview/Header'
import {nameOfLayer} from '../overview/layers'
import {Choice} from '../parts/Choice'
import {Field} from '../parts/Field'
import {IconPush, Push} from '../parts/Push'
import {NamespacePicker} from '../shell/NamespacePicker'
import {entryHref, objectHref, severalHref, workloadHref} from '../shell/nav'
import {Page} from '../shell/Page'
import {SpacePage} from '../shell/SpacePage'
import {useGrounds} from '../storage/asking'
import {ClaimActs} from '../storage/ClaimActs'
import {Orphans, useClaims} from '../storage/ClaimDetail'
import type {Grounds} from '../storage/snapshots'
import {DataTable, type Column, type Row} from './DataTable'
import {Events} from './Events'
import {judgedKey, KindList, NoneFits, NotYet, type Judged} from './KindList'
import {useNarrowed, type Narrowed} from './narrowed'
import {EntryActs, ObjectActs} from './ObjectActs'
import {RemoveChosen} from './RemoveChosen'
import {Routes} from './Routes'
import {NewScaler, Scalers} from './Scalers'
import {Others} from './Others'
import {useSelecting} from './selecting'
import type {Selecting} from './terms'
import {Selectors} from './Selectors'
import back from '../views/NodePages.module.css'
import s from './Lists.module.css'

/**
 * A list of what is in a namespace
 */
function Frame({name, children, makes}: { name: string, children: (namespace: string) => ReactNode, makes?: (namespace: string, small: boolean) => ReactNode }) {
    const screen = useScreen()
    return <SpacePage name={name} actions={makes && ((namespace: string) => makes(namespace, !roomy(screen)))}>{(namespace: string) => <div className={s.page}><h2 className="only-read">{name}</h2>{children(namespace)}</div>}</SpacePage>
}

/**
 * With the overview a list is made of
 */
function Judge({namespace, children}: { namespace: string, children: (overview: NamespaceOverview) => ReactNode }) {
    const overview: NamespaceOverview | undefined | null = useNamespace(namespace, 'kind')
    if (overview === null) return <NoNamespace name={namespace}/>
    return overview ? <><Missing namespace={namespace}/>{children(overview)}</> : <Waiting/>
}

const workloadsIn = (overview: NamespaceOverview): WorkloadView[] => overview.groups.flatMap((group: WorkloadGroup) => group.workloads)

const WORKLOAD_KINDS: readonly WorkloadKind[] = ['Deployment', 'StatefulSet', 'DaemonSet', 'CronJob', 'Job']

/**
 * Other: what runs beside the workloads
 */
type KindShown = WorkloadKind | 'Other'

/**
 * Which workloads the list shows: the sidebar says it in the address, or the switch above the list where there is no sidebar
 */
const useKindShown = (): KindShown => {
    const asked: string | undefined = useQuery('kind')
    return asked === 'Other' ? asked : WORKLOAD_KINDS.find((kind: WorkloadKind) => kind === asked) ?? 'Deployment'
}

function WorkloadKinds({kind}: { kind: KindShown }) {
    const {t} = useWords()
    return <div data-in-menu><Choice<KindShown> label={t.object.kind} value={kind} onChange={(next: KindShown) => setQuery({kind: next, fields: undefined})} options={[...WORKLOAD_KINDS.map((each: WorkloadKind) => ({id: each, text: t.kindShort[each]})), {id: 'Other', text: t.sub.Other}]}/></div>
}

/**
 * What can be done with several workloads
 */
function Several({namespace, rows, clear, may, removes}: { namespace: string, rows: Row[], clear: () => void, may: boolean, removes: boolean }) {
    const {t} = useWords()
    const go = useGo()
    const some = rows.map(({kind, name}: Row) => ({kind: kind!, name}))
    const changeable = some.filter(({kind}) => kind !== 'Job')
    return (
        <>
            {may && changeable.length ? <Push icon={Image} onPress={() => go(severalHref('images', namespace, changeable))}>{t.action.image}</Push> : null}
            <Push icon={FileDown} onPress={() => go(severalHref('export', namespace, some))}>{t.action.export}</Push>
            {removes ? <RemoveChosen rows={rows} kind={(row: Row) => KIND_OF[row.kind!]} clear={clear}/> : null}
        </>
    )
}

function Workloads({overview, kind}: { overview: NamespaceOverview, kind: WorkloadKind }) {
    const [acting, setActing] = useState<{ workload: WorkloadView, at: Element }>()
    const {namespace} = overview
    const may: boolean = useKindRight(KINDS.deployments, namespace, 'update')
    const removes: boolean = useKindRight(KINDS.deployments, namespace, 'delete')
    const words: Words = useWords()
    const {t, reasons} = words
    const all: WorkloadView[] = useMemo(() => workloadsIn(overview).filter((one: WorkloadView) => one.kind === kind), [overview, kind])
    const described: boolean = all.some((one: WorkloadView) => one.description)
    const columns: Column[] = useMemo(() => [...kind === 'CronJob' ? [] : [{name: t.lists.wanted}, {name: t.lists.serving}], {name: t.lists.image, code: true}, ...described ? [{name: t.lists.description}] : [], {name: t.lists.layer, wide: true}, {name: t.lists.node, wide: true}], [t, described, kind])
    const narrowed: Narrowed | undefined = useNarrowed(namespace, kind)
    const fits: ReadonlySet<string> | undefined = narrowed?.fits
    const rows: Row[] = useMemo(() => all.filter((one: WorkloadView) => !narrowed || fits?.has(one.name)).map((one: WorkloadView): Row => ({
        key: `${one.namespace}/${one.kind}/${one.name}`, name: one.name, kind: one.kind, uid: one.uid, labels: one.labels, namespace: one.namespace, href: workloadHref(one), mark: one.mark, ...one.reason && one.mark !== 'ok' ? {why: reasons.text(one.reason, words)} : {}, at: one.changedAt,
        cells: [...kind === 'CronJob' ? [] : [String(one.wanted), String(one.ready)], one.tag, ...described ? [one.description ?? ''] : [], nameOfLayer(one.layer ?? DEFAULT_LAYER, overview.layout.layers, t), one.nodes.join(', ')]
    })), [all, kind, described, reasons, words, t, overview.layout, !narrowed, fits]) // eslint-disable-line react-hooks/exhaustive-deps
    const known = useRef<WorkloadView[]>(all)
    known.current = all
    //The same function for as long as the page is open: thousands of lines hang on it
    const acts = useCallback((row: Row): ReactNode => <IconPush icon={Ellipsis} size={16} label={t.action.moreOf(row.name)} onPress={({target}) => {
        const workload: WorkloadView | undefined = known.current.find((one: WorkloadView) => one.kind === row.kind && one.name === row.name)
        if (workload) setActing({workload, at: target})
    }}/>, [t])
    const none: ReactNode = !narrowed ? <EmptyState icon={Inbox} title={t.lists.none(t.kind[kind])}/> : narrowed.reason ? <Refused reason={narrowed.reason}/> : fits ? <NoneFits/> : <NotYet state={{}}/>
    return <><Actions target={acting} entries={overview.entries ?? []} onClose={() => setActing(undefined)}/><Selectors example="metadata.name=example"/>
        <DataTable key={kind} label={t.kind[kind]} columns={columns} rows={rows} labelled acts={acts} choice={(chosen: Row[], clear: () => void) => <Several namespace={namespace} rows={chosen} clear={clear} may={may} removes={removes}/>} empty={none}
        tools={<WorkloadKinds kind={kind}/>}/></>
}

export function WorkloadsPage() {
    const {t} = useWords()
    const kind: KindShown = useKindShown()
    //The resource of an operator is made on the page of its kind
    const makes = (namespace: string, small: boolean): ReactNode => <><NamespaceMenu namespace={namespace}/>{kind === 'Other' ? null : <NewWorkload namespace={namespace} kind={kind} small={small}/>}</>
    return <Frame name={t.place.workloads} makes={makes}>{(namespace) => <Judge namespace={namespace}>{(overview) => kind === 'Other' ? <Others overview={overview} tools={<WorkloadKinds kind={kind}/>}/> : <Workloads overview={overview} kind={kind}/>}</Judge>}</Frame>
}

function Pods({overview}: { overview: NamespaceOverview }) {
    const {namespace} = overview
    const trouble: Trouble = useTrouble(namespace)
    const words: Words = useWords()
    const {t, reasons} = words
    const columns: Column[] = useMemo(() => [{name: t.lists.readyContainers}, {name: t.lists.restarts}, {name: t.lists.owner}, {name: t.lists.node}, {name: t.lists.address, code: true}], [t])
    const selecting: Selecting = useSelecting()
    const on: boolean = !!(selecting.labelSelector || selecting.fieldSelector)
    const asked: ListState = useList(on ? {path: pathOfKind(KINDS.pods, namespace), project: podOf, ...selecting} : undefined)
    const rows: Row[] = useMemo(() => {
        const row = (pod: PodView, owner: string): Row => ({
            key: `${namespace}/${pod.name}`, name: pod.name, uid: pod.uid, labels: pod.labels, namespace, href: objectHref(keyOfKind(KINDS.pods), namespace, pod.name), mark: pod.mark, ...pod.reason && pod.mark !== 'ok' ? {why: reasons.text(pod.reason, words)} : {},
            at: pod.created, cells: [`${pod.containers.ready}/${pod.containers.total}`, String(pod.restarts), owner, pod.node ?? '', pod.address ?? '']
        })
        const all: Row[] = [...workloadsIn(overview).flatMap((workload: WorkloadView) => workload.pods.map((pod: PodView) => row(pod, workload.name))), ...(overview.instances ?? []).flatMap(({kind, name, pods}: InstanceView) => pods.map((pod: PodView) => row(pod, kind === 'Pod' ? '' : name)))]
        if (!on) return all
        //The overview leaves out pods that have ended. Who asks for them gets them
        const known: ReadonlyMap<string, Row> = new Map(all.map((each: Row) => [each.name, each]))
        const around: Surroundings = surroundings({}, new Date(now()))
        return (asked.items ?? []).map((pod: KubeObject) => known.get(pod.metadata.name) ?? row(podView(pod, around), workloadOf(pod)?.name ?? ''))
    }, [overview, namespace, reasons, words, on, asked.items])
    const removes: boolean = useKindRight(KINDS.pods, namespace, 'delete')
    if (!on && !rows.length && overview.missing?.includes('pods')) return trouble.pods ? null : <NotYet state={{}}/>
    const none: ReactNode = !on ? <EmptyState icon={Inbox} title={t.lists.none(t.place.pods)}/> : asked.items ? <NoneFits/> : <NotYet state={asked}/>
    return <><Selectors example="status.phase=Running"/><DataTable label={t.place.pods} columns={columns} rows={rows} labelled choice={removes ? (chosen: Row[], clear: () => void) => <RemoveChosen rows={chosen} kind={KINDS.pods} clear={clear}/> : undefined} empty={none}/></>
}

export function PodsPage() {
    const {t} = useWords()
    return <Frame name={t.place.pods}>{(namespace) => <Judge namespace={namespace}>{(overview) => <Pods overview={overview}/>}</Judge>}</Frame>
}

/**
 * Kinds that belong together on one page. Those a person looks after can be changed and deleted from here
 * @param namespace nothing for those that belong to none
 */
export function Kinds({kinds, namespace, judged}: { kinds: readonly Kind[], namespace: string | undefined, judged?: Partial<Record<string, Judged>> }) {
    const {t} = useWords()
    const kind: Kind = useKindOf(kinds)
    const acts = useMemo(() => ACTS[keyOfKind(kind)] ?? ((row: Row) => <ObjectActs kind={kind} line object={objectIn(row)}/>), [kind])
    const some: boolean = useKindActs(kind, namespace)
    const removes: boolean = useKindRight(kind, namespace, 'delete')
    return <KindList key={keyOfKind(kind)} kind={kind} namespace={namespace} judged={judged?.[kind.kind]} acts={some ? acts : undefined} choice={removes ? (rows: Row[], clear: () => void) => <RemoveChosen rows={rows} kind={kind} clear={clear}/> : undefined}
        tools={kinds.length < 2 ? null : <KindChoice kinds={kinds}/>}/>
}

/**
 * The switch between the kinds of a page, where there is no menu beside it
 */
function KindChoice({kinds}: { kinds: readonly Kind[] }) {
    const {t} = useWords()
    const kind: Kind = useKindOf(kinds)
    return <div data-in-menu><Choice label={t.object.kind} value={keyOfKind(kind)} onChange={(res: string) => setQuery({res: res === keyOfKind(kinds[0]) ? undefined : res, fields: undefined})}
        options={kinds.map((each: Kind) => ({id: keyOfKind(each), text: each === KINDS.routes ? t.sub.routes : t.removal.kinds[each.kind] ?? each.kind}))}/></div>
}

/**
 * The kind of a page that its address names, or the first one
 */
function useKindOf(kinds: readonly Kind[]): Kind {
    const wanted: string | undefined = useQuery('res')
    return kinds.find((each: Kind) => keyOfKind(each) === wanted) ?? kinds[0]
}

const NETWORK: readonly Kind[] = [KINDS.services, KINDS.routes, KINDS.ingresses, KINDS.policies]
const CONFIG: readonly Kind[] = [KINDS.configMaps, KINDS.secrets]

const OF_THE_WAY: ReadonlySet<string> = new Set(['routeUntaken', 'routeKindUntaken', 'routeRefused', 'noIngressClass', 'redirectMissing'])

const objectIn = ({name, namespace, uid}: Row): Pick<KubeObject, 'metadata'> => ({metadata: {name, namespace, uid}})

/**
 * What can be done with one line of the kinds that have a form or a window of their own. All others can be deleted, and changed as
 * YAML on their page
 */
const ACTS: Partial<Record<string, (row: Row) => ReactNode>> = {
    [keyOfKind(KINDS.configMaps)]: (row: Row) => <KeepActions kind="ConfigMap" line object={objectIn(row)}/>,
    [keyOfKind(KINDS.secrets)]: (row: Row) => <KeepActions kind="Secret" line object={objectIn(row)}/>,
    [keyOfKind(KINDS.services)]: (row: Row) => <EntryActs kind="Service" line object={objectIn(row)}/>,
    [keyOfKind(KINDS.ingresses)]: (row: Row) => <EntryActs kind="Ingress" line object={objectIn(row)}/>
}

/**
 * What is known of the Services, of what leads to them and of the claims of the namespace: the rules of their health need more than one object
 */
function useJudged(overview: NamespaceOverview | undefined | null): Partial<Record<string, Judged>> {
    const words: Words = useWords()
    return useMemo(() => {
        const services: Judged = new Map()
        const claims: Judged = new Map()
        const leading: Record<'Ingress' | RouteKind, Judged> = {Ingress: new Map(), HTTPRoute: new Map(), GRPCRoute: new Map(), TLSRoute: new Map(), TCPRoute: new Map(), UDPRoute: new Map()}
        //One may have several ways, and is as bad as the worst of them
        const worst = (all: Judged, name: string, found: { mark: Mark, why?: string }): void => {
            const key: string = judgedKey(overview!.namespace, name)
            const before = all.get(key)
            if (!before || MARKS.indexOf(found.mark) < MARKS.indexOf(before.mark)) all.set(key, found)
        }
        for (const {service, mark, reason, by} of overview?.entries ?? [] as EntryView[]) {
            const found: { mark: Mark, why?: string } = {mark, ...reason && mark !== 'ok' ? {why: words.reasons.text(reason, words)} : {}}
            if (by) worst(leading[by.kind], by.name, found)
            //That nobody takes the way in is not the fault of the Service
            if (mark !== 'ok' && (!by || !OF_THE_WAY.has(reason?.code ?? ''))) worst(services, service, found)
        }
        for (const {name, mark, reason} of overview?.claims ?? [] as ClaimView[]) claims.set(judgedKey(overview!.namespace, name), {mark, ...reason && mark !== 'ok' ? {why: words.reasons.text(reason, words)} : {}})
        return {Service: services, PersistentVolumeClaim: claims, ...leading}
    }, [overview, words])
}

function JudgedKinds({kinds, namespace}: { kinds: readonly Kind[], namespace: string }) {
    const judged = useJudged(useNamespace(namespace, 'kind'))
    if (useKindOf(kinds) === KINDS.routes) return <Routes namespace={namespace} judged={judged} tools={<KindChoice kinds={kinds}/>}/>
    return <Kinds kinds={kinds} namespace={namespace} judged={judged}/>
}

function NewEntry({kind, namespace, small}: { kind: Entering, namespace: string, small: boolean }) {
    const {t} = useWords()
    const go = useGo()
    const may: boolean = useKindRight({Service: KINDS.services, Ingress: KINDS.ingresses, ...ROUTES}[kind], namespace, 'create')
    //Which kind of route it is, the form asks
    const title: string = isRouteKind(kind) ? t.route.create : t.entry.title[kind]
    const reachable: boolean = useReachable('cluster')
    const open = (): void => go(entryHref(kind, namespace))
    if (!may) return null
    return small ? <IconPush icon={Plus} size={20} label={title} isDisabled={!reachable} onPress={open}/> : <Push look="main" icon={Plus} isDisabled={!reachable} onPress={open}>{title}</Push>
}

/**
 * The pods of a namespace only take requests from each other: what most people begin with
 */
const POLICY: string = `apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: same-namespace-only
spec:
  podSelector: {}
  policyTypes:
    - Ingress
  ingress:
    - from:
        - podSelector: {}
`

/**
 * A policy has no form: it begins as YAML
 */
function NewPolicy({namespace, small}: { namespace: string, small: boolean }) {
    const {t} = useWords()
    const may: boolean = useKindRight(KINDS.policies, namespace, 'create')
    const reachable: boolean = useReachable('cluster')
    const open = (): void => creating.set({what: 'yaml', namespace, text: POLICY})
    if (!may) return null
    return small ? <IconPush icon={Plus} size={20} label={t.network.newPolicy} isDisabled={!reachable} onPress={open}/> : <Push look="main" icon={Plus} isDisabled={!reachable} onPress={open}>{t.network.newPolicy}</Push>
}

/**
 * The cluster has no such kind: not the words of the API, but what is missing
 */
function NoRoutes() {
    const {t} = useWords()
    return (
        <>
            <KindChoice kinds={NETWORK}/>
            <EmptyState icon={Inbox} title={t.network.noApi}><p>{t.network.noDefinitions}</p></EmptyState>
        </>
    )
}

export function ServicesPage() {
    const {t} = useWords()
    const {kind} = useKindOf(NETWORK)
    const none: boolean = useGatewayApi() === false && kind === 'HTTPRoute'
    return <Frame name={t.place.services} makes={none ? undefined : (namespace, small) => kind === 'NetworkPolicy' ? <NewPolicy namespace={namespace} small={small}/> : <NewEntry kind={kind as Entering} namespace={namespace} small={small}/>}>{(namespace) => none ? <NoRoutes/> : <JudgedKinds kinds={NETWORK} namespace={namespace}/>}</Frame>
}

export function ScalersPage() {
    const {t} = useWords()
    return <Frame name={t.place.scalers} makes={(namespace, small) => <NewScaler namespace={namespace} small={small}/>}>{(namespace) => <Scalers key={namespace} namespace={namespace}/>}</Frame>
}

export function ConfigPage() {
    const {t} = useWords()
    const kind = useKindOf(CONFIG).kind as Keeping
    return <Frame name={t.place.config} makes={(namespace, small) => <NewKeep kind={kind} namespace={namespace} small={small}/>}>{(namespace) => <Kinds kinds={CONFIG} namespace={namespace}/>}</Frame>
}

/**
 * The claims of a namespace, each with what its storage can do: snapshots have no list of their own (as Kuboard v3, user's wish, 2026-12-18)
 */
function Claims({namespace}: { namespace: string }) {
    const judged = useJudged(useNamespace(namespace, 'kind'))
    const grounds: Grounds | undefined = useGrounds()
    const {items} = useClaims(namespace)
    const takes: boolean = useKindRight(KINDS.volumeSnapshots, namespace, 'create')
    const moves: boolean = usePermission('volumes.move') && !!orders().volumes
    const some: boolean = useKindActs(KINDS.claims, namespace)
    const removes: boolean = useKindRight(KINDS.claims, namespace, 'delete')
    const acts = useCallback((row: Row): ReactNode => <ClaimActs line object={objectIn(row)} claim={items?.find(({metadata}: KubeObject) => metadata.name === row.name)} grounds={grounds}/>, [items, grounds])
    return (
        <>
            <KindList kind={KINDS.claims} namespace={namespace} judged={judged.PersistentVolumeClaim} acts={some || takes || moves ? acts : undefined} many={moves ? 4 : 3} choice={removes ? (rows: Row[], clear: () => void) => <RemoveChosen rows={rows} kind={KINDS.claims} clear={clear}/> : undefined}/>
            <Orphans namespace={namespace} claims={items} grounds={grounds}/>
        </>
    )
}

export function StoragePage() {
    const {t} = useWords()
    return <Frame name={t.place.storage} makes={(namespace, small) => <NewClaim key={namespace} namespace={namespace} small={small}/>}>{(namespace) => <Claims key={namespace} namespace={namespace}/>}</Frame>
}

/**
 * Where the claims of all namespaces get their volumes from, and the volumes there are
 */
export function EventsPage() {
    const {t} = useWords()
    return <Frame name={t.place.events}>{(namespace) => <Events key={namespace} namespace={namespace}/>}</Frame>
}

/**
 * Every kind the cluster has, also those that somebody added, and the objects of one of them
 */
export function KindsPage() {
    const {t} = useWords()
    const wanted: string | undefined = useQuery('res')
    const namespace: string | undefined = useNamespaceName()
    const [kinds, setKinds] = useState<Kind[]>()
    const [reason, setReason] = useState<Reason>()
    const [text, setText] = useState<string>('')
    //Their definitions are called by the plural and the group: certificates.cert-manager.io
    const definitions: ListState = useList(wanted ? undefined : {path: pathOfKind(KINDS.definitions), table: true})
    const added: ReadonlySet<string> = useMemo(() => new Set(definitions.items?.map(({metadata}: KubeObject) => metadata.name)), [definitions.items])
    useEffect(() => {
        orders().kinds().then(setKinds, (error: unknown) => setReason(reasonOf(error)))
    }, [])
    const kind: Kind | undefined = wanted ? kinds?.find((each: Kind) => keyOfKind(each) === wanted) : undefined
    if (wanted) {
        return (
            <Page name={kind?.kind ?? t.place.kinds} back={<Link href="/kinds/" className={cx('ctl', back.back)}><ChevronLeft size={18} aria-hidden/>{t.place.kinds}</Link>} title={kind?.namespaced ? <NamespacePicker form="title"/> : kind?.kind ?? null}>
                <div className={s.page}>{kind ? <><h2 className={s.heading}>{kind.kind} <code>{[kind.group, kind.version].filter(Boolean).join('/')}</code></h2><Kinds kinds={[kind]} namespace={kind.namespaced ? namespace : undefined}/></> : reason ? <Refused reason={reason}/> : <NotYet state={{...kinds ? {reason: {code: 'K8S_NotFound', params: {name: wanted}}} : {}}}/>}</div>
            </Page>
        )
    }
    const found: Kind[] = (kinds ?? []).filter(({kind: name, group, resource}: Kind) => `${name} ${group} ${resource}`.toLowerCase().includes(text.trim().toLowerCase())).sort((one: Kind, other: Kind) => one.kind.localeCompare(other.kind) || one.group.localeCompare(other.group))
    const isAdded = ({resource, group}: Kind): boolean => added.has(`${resource}.${group}`)
    const part = (title: string, all: Kind[], beside?: ReactNode): ReactNode => all.length ? <><h2 className={s.heading}>{title}{beside}</h2><ul className={s.kinds}>{all.map((each: Kind) => <li key={keyOfKind(each)}><Link href={`/kinds/?res=${encodeURIComponent(keyOfKind(each))}`}><b>{each.kind}</b><span>{each.group || each.version}</span></Link></li>)}</ul></> : null
    return (
        <Page name={t.place.kinds}>
            <div className={s.page}>
                {reason ? <Refused reason={reason}/> : !kinds ? <NotYet state={{}}/> : (
                    <>
                        <Field className={s.find} label={t.lists.allKinds(kinds.length)} value={text} onChange={setText} placeholder={t.overview.filter}/>
                        {found.length ? null : <p className={s.reading}>{t.overview.nothingFits}</p>}
                        {part(t.lists.added, found.filter(isAdded), <Link className={s.way} href={`/kinds/?res=${encodeURIComponent(keyOfKind(KINDS.definitions))}`}>{t.lists.definitions}<ChevronRight size={15} aria-hidden/></Link>)}
                        {part(t.lists.ofCluster, found.filter((each: Kind) => !each.namespaced && !isAdded(each)))}
                        {part(t.lists.ofNamespaces, found.filter((each: Kind) => each.namespaced && !isAdded(each)))}
                    </>
                )}
            </div>
        </Page>
    )
}
