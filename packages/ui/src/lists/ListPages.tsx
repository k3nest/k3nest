'use client'

import {useEffect, useMemo, useState, type ReactNode} from 'react'
import {Link} from '../lib/Link'
import {ChevronLeft, Inbox} from 'lucide-react'
import type {Reason} from 'shared'
import type {ClaimView, ClusterOverview, EntryView, NamespaceOverview, NamespaceSummary, PodView, WorkloadGroup, WorkloadKind, WorkloadView} from 'shared/health'
import {reasonOf} from '../api/http'
import {KINDS, keyOfKind, type Kind} from '../data/kinds'
import type {Snapshot, Trouble} from '../data/model'
import {orders, useNamespace, useOverviews, useSnapshot, useTrouble, useWanted} from '../data/store'
import {setQuery, useNamespaceName, useQuery, useRemember} from '../lib/address'
import {cx} from '../lib/cx'
import {CreateMenu} from '../create/CreateMenu'
import {KeepActions, NewKeep, useKeepActs} from '../keep/KeepActions'
import type {Keeping} from '../keep/model'
import {roomy, useScreen} from '../lib/size'
import {useWords, type Words} from '../i18n'
import {EmptyState, Refused, Waiting} from '../overview/Empty'
import {Missing} from '../overview/Header'
import {Choice} from '../parts/Choice'
import {Field} from '../parts/Field'
import {NamespacePicker} from '../shell/NamespacePicker'
import {objectHref, workloadHref} from '../shell/nav'
import {Page} from '../shell/Page'
import {ReadOnly} from '../views/ReadOnly'
import {DataTable, type Column, type Row} from './DataTable'
import {Events} from './Events'
import {judgedKey, KindList, NotYet, type Judged} from './KindList'
import back from '../views/NodePages.module.css'
import s from './Lists.module.css'

function Frame({name, children, makes}: { name: string, children: (namespace: string | undefined) => ReactNode, makes?: (namespace: string | undefined, small: boolean) => ReactNode }) {
    const namespace: string | undefined = useNamespaceName()
    useRemember(namespace)
    const screen = useScreen()
    return <Page name={`${name}${namespace ? ` · ${namespace}` : ''}`} title={<><NamespacePicker form="title"/><ReadOnly namespace={namespace}/></>} actions={makes?.(namespace, !roomy(screen))}><div className={s.page}><h2 className="only-read">{name}</h2>{children(namespace)}</div></Page>
}

/**
 * The overviews a list is made of: the one of a namespace, or those of all
 */
function Judge({namespace, children}: { namespace: string | undefined, children: (overviews: NamespaceOverview[]) => ReactNode }) {
    return namespace ? <OfOne namespace={namespace}>{children}</OfOne> : <OfAll>{children}</OfAll>
}

function OfOne({namespace, children}: { namespace: string, children: (overviews: NamespaceOverview[]) => ReactNode }) {
    const overview: NamespaceOverview | undefined | null = useNamespace(namespace, 'kind')
    const all: NamespaceOverview[] = useMemo(() => overview ? [overview] : [], [overview])
    const {t} = useWords()
    if (overview === null) return <EmptyState icon={Inbox} title={t.empty.noNamespace(namespace)}/>
    return overview ? <><Missing namespace={namespace}/>{children(all)}</> : <Waiting/>
}

const namesOf = (snapshot: Snapshot): ClusterOverview['namespaces'] | undefined => snapshot.cluster?.namespaces

function OfAll({children}: { children: (overviews: NamespaceOverview[]) => ReactNode }) {
    useWanted('all')
    const names: NamespaceSummary[] | undefined = useSnapshot(namesOf)
    const all: NamespaceOverview[] | undefined = useOverviews(names)
    return all ? <>{children(all)}</> : <Waiting/>
}

const workloadsIn = (overviews: NamespaceOverview[]): WorkloadView[] => overviews.flatMap((one: NamespaceOverview) => one.groups.flatMap((group: WorkloadGroup) => group.workloads))

type KindFilter = 'all' | WorkloadKind

function Workloads({overviews, spaced}: { overviews: NamespaceOverview[], spaced: boolean }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const kind: KindFilter = (useQuery('kind') as WorkloadKind | undefined) ?? 'all'
    const all: WorkloadView[] = useMemo(() => workloadsIn(overviews), [overviews])
    const described: boolean = all.some((one: WorkloadView) => one.description)
    const columns: Column[] = useMemo(() => [{name: t.object.kind}, {name: t.lists.wanted}, {name: t.lists.serving}, {name: t.lists.image, code: true}, ...described ? [{name: t.lists.description}] : [], {name: t.lists.node, wide: true}, {name: t.lists.layer, wide: true}], [t, described])
    const rows: Row[] = useMemo(() => all.filter((one: WorkloadView) => kind === 'all' || one.kind === kind).map((one: WorkloadView): Row => ({
        key: `${one.namespace}/${one.kind}/${one.name}`, name: one.name, namespace: one.namespace, href: workloadHref(one), mark: one.mark, ...one.reason && one.mark !== 'ok' ? {why: reasons.text(one.reason, words)} : {}, at: one.changedAt,
        cells: [t.kind[one.kind], ...one.kind === 'CronJob' ? ['', ''] : [String(one.wanted), String(one.ready)], one.tag, ...described ? [one.description ?? ''] : [], one.nodes.join(', '), one.layer ? (t.layer as Record<string, string>)[one.layer] ?? one.layer : '']
    })), [all, kind, described, reasons, words, t])
    const kinds: WorkloadKind[] = (['Deployment', 'StatefulSet', 'DaemonSet', 'CronJob', 'Job'] as const).filter((each: WorkloadKind) => all.some((one: WorkloadView) => one.kind === each))
    return <DataTable label={t.place.workloads} columns={columns} rows={rows} spaced={spaced} empty={<EmptyState icon={Inbox} title={t.lists.none(t.place.workloads)}/>}
        tools={kinds.length > 1 ? <Choice<KindFilter> label={t.object.kind} value={kind} onChange={(next: KindFilter) => setQuery({kind: next === 'all' ? undefined : next})} options={[{id: 'all', text: t.overview.all}, ...kinds.map((each: WorkloadKind) => ({id: each, text: t.kindShort[each]}))]}/> : null}/>
}

export function WorkloadsPage() {
    const {t} = useWords()
    return <Frame name={t.place.workloads} makes={(namespace, small) => <CreateMenu namespace={namespace} small={small}/>}>{(namespace) => <Judge namespace={namespace}>{(overviews) => <Workloads overviews={overviews} spaced={!namespace}/>}</Judge>}</Frame>
}

function Pods({overviews, spaced}: { overviews: NamespaceOverview[], spaced: boolean }) {
    const trouble: Trouble = useTrouble(spaced ? undefined : overviews[0]?.namespace)
    const words: Words = useWords()
    const {t, reasons} = words
    const columns: Column[] = useMemo(() => [{name: t.lists.readyContainers}, {name: t.lists.restarts}, {name: t.lists.owner}, {name: t.lists.node}, {name: t.lists.address, code: true}], [t])
    const rows: Row[] = useMemo(() => {
        const row = (pod: PodView, namespace: string, owner: string): Row => ({
            key: `${namespace}/${pod.name}`, name: pod.name, namespace, href: objectHref(keyOfKind(KINDS.pods), namespace, pod.name), mark: pod.mark, ...pod.reason && pod.mark !== 'ok' ? {why: reasons.text(pod.reason, words)} : {},
            at: pod.created, cells: [`${pod.containers.ready}/${pod.containers.total}`, String(pod.restarts), owner, pod.node ?? '', pod.address ?? '']
        })
        return overviews.flatMap((one: NamespaceOverview) => [...workloadsIn([one]).flatMap((workload: WorkloadView) => workload.pods.map((pod: PodView) => row(pod, one.namespace, workload.name))), ...(one.loosePods ?? []).map((pod: PodView) => row(pod, one.namespace, ''))])
    }, [overviews, reasons, words])
    if (!rows.length && overviews.some((one: NamespaceOverview) => one.missing?.includes('pods'))) return trouble.pods ? null : <NotYet state={{}}/>
    return <DataTable label={t.place.pods} columns={columns} rows={rows} spaced={spaced} empty={<EmptyState icon={Inbox} title={t.lists.none(t.place.pods)}/>}/>
}

export function PodsPage() {
    const {t} = useWords()
    return <Frame name={t.place.pods}>{(namespace) => <Judge namespace={namespace}>{(overviews) => <Pods overviews={overviews} spaced={!namespace}/>}</Judge>}</Frame>
}

/**
 * Pages of two or three kinds that belong together
 */
function Kinds({kinds, namespace, judged, acts}: { kinds: readonly Kind[], namespace: string | undefined, judged?: Partial<Record<string, Judged>>, acts?: Partial<Record<string, (row: Row) => ReactNode>> }) {
    const {t} = useWords()
    const wanted: string | undefined = useQuery('res')
    const kind: Kind = kinds.find((each: Kind) => keyOfKind(each) === wanted) ?? kinds[0]
    return <KindList key={keyOfKind(kind)} kind={kind} namespace={namespace} judged={judged?.[kind.kind]} acts={acts?.[kind.kind]}
        tools={<Choice label={t.object.kind} value={keyOfKind(kind)} onChange={(res: string) => setQuery({res: res === keyOfKind(kinds[0]) ? undefined : res})} options={kinds.map((each: Kind) => ({id: keyOfKind(each), text: each.kind}))}/>}/>
}

const NETWORK: readonly Kind[] = [KINDS.services, KINDS.ingresses]
const CONFIG: readonly Kind[] = [KINDS.configMaps, KINDS.secrets]
const STORAGE: readonly Kind[] = [KINDS.claims, KINDS.volumes, KINDS.storageClasses]

/**
 * What is known of the Services and the claims of the namespace: the rules of their health need more than one object
 */
function useJudged(overview: NamespaceOverview | undefined | null): Partial<Record<string, Judged>> {
    const words: Words = useWords()
    return useMemo(() => {
        const services: Judged = new Map()
        const claims: Judged = new Map()
        for (const {service, mark, reason} of overview?.entries ?? [] as EntryView[]) if (mark !== 'ok') services.set(judgedKey(overview!.namespace, service), {mark, ...reason ? {why: words.reasons.text(reason, words)} : {}})
        for (const {name, mark, reason} of overview?.claims ?? [] as ClaimView[]) claims.set(judgedKey(overview!.namespace, name), {mark, ...reason && mark !== 'ok' ? {why: words.reasons.text(reason, words)} : {}})
        return {Service: services, PersistentVolumeClaim: claims}
    }, [overview, words])
}

function JudgedKinds({kinds, namespace}: { kinds: readonly Kind[], namespace: string | undefined }) {
    const judged = useJudged(useNamespace(namespace ?? '', 'kind'))
    return <Kinds kinds={kinds} namespace={namespace} judged={judged}/>
}

export function ServicesPage() {
    const {t} = useWords()
    return <Frame name={t.place.services}>{(namespace) => <JudgedKinds kinds={NETWORK} namespace={namespace}/>}</Frame>
}

const actsOn = (kind: Keeping) => (row: Row): ReactNode => <KeepActions kind={kind} line object={{metadata: {name: row.name, namespace: row.namespace, uid: row.uid}}}/>

const KEEP_ACTS: Record<Keeping, (row: Row) => ReactNode> = {ConfigMap: actsOn('ConfigMap'), Secret: actsOn('Secret')}

function Keeps({kind, namespace}: { kind: Keeping, namespace: string | undefined }) {
    return <Kinds kinds={CONFIG} namespace={namespace} acts={useKeepActs(kind, namespace) ? KEEP_ACTS : undefined}/>
}

export function ConfigPage() {
    const {t} = useWords()
    const kind: Keeping = useQuery('res') === keyOfKind(KINDS.secrets) ? 'Secret' : 'ConfigMap'
    return <Frame name={t.place.config} makes={(namespace, small) => <NewKeep kind={kind} namespace={namespace} small={small}/>}>{(namespace) => <Keeps kind={kind} namespace={namespace}/>}</Frame>
}

export function StoragePage() {
    const {t} = useWords()
    return <Frame name={t.place.storage}>{(namespace) => <JudgedKinds kinds={STORAGE} namespace={namespace}/>}</Frame>
}

export function EventsPage() {
    const {t} = useWords()
    return <Frame name={t.place.events}>{(namespace) => <Events key={namespace} namespace={namespace}/>}</Frame>
}

/**
 * Every kind the cluster has, also those that somebody added, and the objects of one of them
 */
export function ClusterPage() {
    const {t} = useWords()
    const wanted: string | undefined = useQuery('res')
    const namespace: string | undefined = useNamespaceName()
    const [kinds, setKinds] = useState<Kind[]>()
    const [reason, setReason] = useState<Reason>()
    const [text, setText] = useState<string>('')
    useEffect(() => {
        orders().kinds().then(setKinds, (error: unknown) => setReason(reasonOf(error)))
    }, [])
    const kind: Kind | undefined = wanted ? kinds?.find((each: Kind) => keyOfKind(each) === wanted) : undefined
    if (wanted) {
        return (
            <Page name={kind?.kind ?? t.place.cluster} back={<Link href="/cluster/" className={cx('ctl', back.back)}><ChevronLeft size={18} aria-hidden/>{t.place.cluster}</Link>} title={kind?.namespaced ? <NamespacePicker form="title"/> : kind?.kind ?? null}>
                <div className={s.page}>{kind ? <><h2 className={s.heading}>{kind.kind} <code>{[kind.group, kind.version].filter(Boolean).join('/')}</code></h2><KindList kind={kind} namespace={kind.namespaced ? namespace : undefined}/></> : reason ? <Refused reason={reason}/> : <NotYet state={{...kinds ? {reason: {code: 'K8S_NotFound', params: {name: wanted}}} : {}}}/>}</div>
            </Page>
        )
    }
    const found: Kind[] = (kinds ?? []).filter(({kind: name, group, resource}: Kind) => `${name} ${group} ${resource}`.toLowerCase().includes(text.trim().toLowerCase())).sort((one: Kind, other: Kind) => one.kind.localeCompare(other.kind) || one.group.localeCompare(other.group))
    const part = (title: string, all: Kind[]): ReactNode => all.length ? <><h2 className={s.heading}>{title}</h2><ul className={s.kinds}>{all.map((each: Kind) => <li key={keyOfKind(each)}><Link href={`/cluster/?res=${encodeURIComponent(keyOfKind(each))}`}><b>{each.kind}</b><span>{each.group || each.version}</span></Link></li>)}</ul></> : null
    return (
        <Page name={t.place.cluster}>
            <div className={s.page}>
                {reason ? <Refused reason={reason}/> : !kinds ? <NotYet state={{}}/> : (
                    <>
                        <Field className={s.find} label={t.lists.allKinds(kinds.length)} value={text} onChange={setText} placeholder={t.overview.filter}/>
                        {found.length ? null : <p className={s.reading}>{t.overview.nothingFits}</p>}
                        {part(t.lists.ofCluster, found.filter(({namespaced}: Kind) => !namespaced))}
                        {part(t.lists.ofNamespaces, found.filter(({namespaced}: Kind) => namespaced))}
                    </>
                )}
            </div>
        </Page>
    )
}
