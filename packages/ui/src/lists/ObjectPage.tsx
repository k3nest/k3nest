'use client'

import {lazy, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode} from 'react'
import {Link, useGo} from '../lib/Link'
import {ChevronLeft, Eye, EyeOff, Pencil, RefreshCw, SearchX} from 'lucide-react'
import type {Reason} from 'shared'
import type {KubeObject, NamespaceOverview, PodView, WorkloadGroup, WorkloadView} from 'shared/health'
import {reasonOf} from '../api/http'
import {isSecrets, keyOfKind, kindOfKey, KINDS, pathOfKind, type Kind} from '../data/kinds'
import type {ListState} from '../data/list'
import {orders, useList, useMay, useNamespace} from '../data/store'
import {setQuery, useNamespaceName, useQuery} from '../lib/address'
import {useClock} from '../lib/clock'
import {cx} from '../lib/cx'
import {KeepActions} from '../keep/KeepActions'
import {useScreen} from '../lib/size'
import {useWords, type Words} from '../i18n'
import {EmptyState, Refused} from '../overview/Empty'
import {Age} from '../parts/Age'
import {MiddleText} from '../parts/MiddleText'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {Tabs, type TabView} from '../parts/Tabs'
import {confirmed} from '../session/Confirm'
import {PodDetail, RemovePod} from '../pod/PodDetail'
import {CLUSTER, editHref, hrefOf, listOfKind, nodeHref, workloadHref, type Place} from '../shell/nav'
import {PodLog} from '../pod/PodLog'
import {logOf, readLog} from '../pod/steps'
import {shellOf, useTerminals, type Shell} from '../terminal/choice'
import {Page} from '../shell/Page'
import {EntryActs, ObjectActs} from './ObjectActs'
import {ScalerActs} from './Scalers'
import {Events} from './Events'
import {NotYet} from './KindList'
import s from './ObjectPage.module.css'

const YamlView = lazy(() => import('./YamlView'))
const ContainerTerminal = lazy(() => import('../terminal/ContainerTerminal'))
const LogView = lazy(() => import('../logs/LogView').then(({LogView: view}) => ({default: view})))

/**
 * For how long the values of a Secret stay on the page
 */
const SHOWN: number = 60_000

function Pairs({title, pairs}: { title: string, pairs: Record<string, string> | undefined }) {
    const {t} = useWords()
    const all: [string, string][] = Object.entries(pairs ?? {}).filter(([key]) => key !== 'kubectl.kubernetes.io/last-applied-configuration')
    return <section className={s.box}><h2>{title}<span className="num">{all.length}</span></h2>{all.length ? <dl className={s.pairs}>{all.map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value || '""'}</dd></div>)}</dl> : <p className={s.none}>{t.object.none}</p>}</section>
}

interface Condition {
    type: string
    status: string
    reason?: string
    message?: string
    lastTransitionTime?: string
}

/**
 * What every object has, whatever kind it is
 */
export function About({object, kind, children}: { object: KubeObject, kind: string, children?: ReactNode }) {
    const {t, format} = useWords()
    const {metadata, status} = object
    const owner = metadata.ownerReferences?.find((each) => each.controller) ?? metadata.ownerReferences?.[0]
    const conditions: Condition[] = Array.isArray(status?.conditions) ? status.conditions : []
    return (
        <div className={s.room}>
            <div className={s.about}>
                <div className={s.special}>
                    {children}
                    {conditions.length ? (
                        <section className={s.box}>
                            <h2>{t.object.conditions}</h2>
                            <ul className={s.conditions}>{conditions.map(({type, status: value, reason, message, lastTransitionTime}: Condition) => <li key={type}><b>{type}</b><code>{value}</code><span>{[reason, message].filter(Boolean).join(': ')}</span>{lastTransitionTime ? <Age at={lastTransitionTime}/> : null}</li>)}</ul>
                        </section>
                    ) : null}
                </div>
                <div className={s.plain}>
                    <section className={s.box}>
                        <h2>{t.object.about}</h2>
                        <dl className={s.facts}>
                            <dt>{t.object.kind}</dt><dd>{kind} <code>{object.apiVersion}</code></dd>
                            {metadata.namespace ? <><dt>{t.object.namespace}</dt><dd>{metadata.namespace}</dd></> : null}
                            {metadata.creationTimestamp ? <><dt>{t.object.made}</dt><dd><Age at={metadata.creationTimestamp} form="ago"/> <span>{format.moment(metadata.creationTimestamp)}</span></dd></> : null}
                            {owner ? <><dt>{t.lists.owner}</dt><dd>{owner.kind} <code>{owner.name}</code></dd></> : null}
                        </dl>
                    </section>
                    <Pairs title={t.object.labels} pairs={metadata.labels}/>
                    <Pairs title={t.object.annotations} pairs={metadata.annotations}/>
                </div>
            </div>
        </div>
    )
}

function Values({data, binary}: { data: Record<string, string>, binary?: Record<string, string> }) {
    const {t, format} = useWords()
    if (!Object.keys(data).length && !Object.keys(binary ?? {}).length) return <p className={s.none}>{t.object.empty}</p>
    return (
        <dl className={s.values}>
            {Object.entries(data).map(([key, value]) => <div key={key}><dt>{key}</dt><dd><pre>{value}</pre></dd></div>)}
            {Object.entries(binary ?? {}).map(([key, value]) => <div key={key}><dt>{key}</dt><dd className={s.none}>{t.object.binary(format.bytes(Math.floor(value.length * 3 / 4)))}</dd></div>)}
        </dl>
    )
}

/**
 * A value of a Secret as text, where it is one
 */
function plainOf(value: string): string | undefined {
    try {
        const bytes: Uint8Array = Uint8Array.from(atob(value), (letter: string) => letter.charCodeAt(0))
        return new TextDecoder('utf-8', {fatal: true}).decode(bytes)
    } catch {
        return undefined
    }
}

/**
 * A Secret: its type and how many keys it has come from a list without values. The values are read when somebody asks, and
 * leave the page after a minute
 */
function Secret({namespace, name}: { namespace: string, name: string }) {
    const words: Words = useWords()
    const {t, format, reasons} = words
    const [shown, setShown] = useState<{ object: KubeObject, until: number }>()
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const left: string = useClock(() => shown ? format.exact(Math.max(0, shown.until - Date.now())) : '')
    useEffect(() => {
        if (!shown) return
        const timer = setTimeout(() => setShown(undefined), shown.until - Date.now())
        return () => clearTimeout(timer)
    }, [shown])
    const [texts, bytes] = useMemo(() => {
        const texts: Record<string, string> = {}
        const bytes: Record<string, string> = {}
        for (const [key, value] of Object.entries((shown?.object.data ?? {}) as Record<string, string>)) {
            const plain: string | undefined = plainOf(value)
            if (plain === undefined) bytes[key] = value
            else texts[key] = plain
        }
        return [texts, bytes]
    }, [shown])
    const reveal = (): void => {
        setBusy(true)
        setReason(undefined)
        confirmed(() => orders().read(pathOfKind(KINDS.secrets, namespace, name))).then((object: KubeObject | undefined) => object && setShown({object, until: Date.now() + SHOWN}), (error: unknown) => setReason(reasonOf(error))).finally(() => setBusy(false))
    }
    return (
        <section className={s.box}>
            <h2>{t.object.data}{shown ? <Push small look="quiet" icon={EyeOff} onPress={() => setShown(undefined)}>{t.object.hide}</Push> : <Push small icon={Eye} isPending={busy} onPress={reveal}>{t.object.reveal}</Push>}</h2>
            <p className={s.note}>{shown ? t.object.revealText(left) : t.object.secretText}</p>
            {reason ? <p className={s.bad} role="alert">{reasons.text(reason, words)}</p> : null}
            {shown ? <Values data={texts} binary={bytes}/> : null}
        </section>
    )
}

/**
 * A pod: how it is, from the same rules as everywhere, its containers and its logs
 */
function usePod(res: string, namespace: string | undefined, name: string): { pod?: PodView, workload?: WorkloadView } {
    const is: boolean = res === keyOfKind(KINDS.pods)
    const overview: NamespaceOverview | undefined | null = useNamespace(is ? namespace ?? '' : '', 'kind')
    return useMemo(() => {
        for (const workload of overview?.groups.flatMap((group: WorkloadGroup) => group.workloads) ?? []) {
            const pod: PodView | undefined = workload.pods.find((each: PodView) => each.name === name)
            if (pod) return {pod, workload}
        }
        return {pod: overview?.loosePods?.find((each: PodView) => each.name === name)}
    }, [overview, name])
}

/**
 * Any object on a page of its own: what all of them have, what is special for some, its events, and itself as YAML. It is
 * followed, so that nobody looks at what it was an hour ago
 */
export function ObjectPage() {
    const res: string = useQuery('res') ?? ''
    const name: string = useQuery('name') ?? ''
    const given: string | undefined = useQuery('ns')
    //Another object is another page, though the address is the same: no terminal of the first may stay in the second
    return <One key={`${res}/${given}/${name}`} res={res} name={name} given={given}/>
}

function One({res, name, given}: { res: string, name: string, given: string | undefined }) {
    const words: Words = useWords()
    const {t} = words
    const go = useGo()
    const scope: string | undefined = useNamespaceName()
    const tab: string = useQuery('tab') ?? 'about'
    const {size, short} = useScreen()
    const large: boolean = size === 'ultra' && !short
    const log: string | undefined = useQuery('log')
    const shell: string | undefined = useQuery('shell')
    const may: boolean = useMay(res === keyOfKind(KINDS.pods) ? given : undefined)(given) === true && !!orders().manager
    const terminals: boolean = useTerminals(res === keyOfKind(KINDS.pods) ? given ?? '' : '')
    const kind = useMemo(() => kindOfKey(res), [res])
    const secret: boolean = !!kind && isSecrets(kind)
    const path: string | undefined = kind && pathOfKind({...kind, namespaced: !!given}, given)
    const list: ListState = useList(path && name ? {path, fieldSelector: `metadata.name=${name}`, ...secret ? {table: true as const} : {}} : undefined)
    const found: KubeObject | undefined = list.items?.[0]
    const [kinds, setKinds] = useState<Kind[]>()
    useEffect(() => {
        orders().kinds().then(setKinds, () => undefined)
    }, [])
    const title: string = found?.kind ?? kinds?.find((each: Kind) => keyOfKind(each) === res)?.kind ?? ({[keyOfKind(KINDS.secrets)]: 'Secret'}[res] ?? kind?.resource ?? '')
    //A list does not say of its objects what they are
    const object: KubeObject | undefined = useMemo(() => found && (found.kind ? found : {apiVersion: [kind?.group, kind?.version].filter(Boolean).join('/'), kind: title, ...found}), [found, kind, title])
    const {pod, workload} = usePod(res, given, name)
    const place: Place = CLUSTER.find((each: Place) => each.name === listOfKind(res))!
    //The first kind of a list needs no name in its address, and is not disturbed by one
    const query: string | undefined = res === keyOfKind(KINDS.pods) ? undefined : res
    const href: string = hrefOf(place, scope)
    const back: ReactNode = <Link href={query ? `${href}${href.includes('?') ? '&' : '?'}res=${encodeURIComponent(query)}` : href} className={cx('ctl', s.back)}><ChevronLeft size={18} aria-hidden/>{t.place[place.name]}</Link>
    const isAbout = useCallback((each: string, other: string) => other === name && (!title || each === title), [name, title])
    if (!kind || !name) return <Page back={back} name={name} title={null}><EmptyState icon={SearchX} title={t.pages.gone}><p>{t.pages.goneText}</p></EmptyState></Page>
    if (!object) {
        return (
            <Page back={back} name={name} title={null}>
                {list.reason ? <Refused reason={list.reason}/> : !list.items ? <NotYet state={list}/> : <EmptyState icon={SearchX} title={t.object.gone}><p><code>{name}</code></p><Push onPress={() => go(hrefOf(place, scope))}>{t.place[place.name]}</Push></EmptyState>}
            </Page>
        )
    }
    const special: ReactNode = secret ? <Secret key={name} namespace={given ?? ''} name={name}/>
        : title === 'ConfigMap' ? <section className={s.box}><h2>{t.object.data}</h2><Values data={object.data ?? {}} binary={object.binaryData}/></section>
            : title === 'Pod' ? <PodDetail object={object} view={pod} onLogs={(container: string, previous: boolean) => setQuery({...large ? {} : {tab: 'logs'}, log: logOf({pod: name, container, previous})})} onEvents={() => setQuery({tab: 'events'})}
                onTerminal={terminals ? (container: string) => setQuery({tab: 'terminal', shell: `${name}/${container}`}) : undefined}/> : null
    const away = (): void => go(query ? `${href}${href.includes('?') ? '&' : '?'}res=${encodeURIComponent(query)}` : href)
    const yaml: ReactNode = <Suspense fallback={<p className={s.none}>{t.lists.reading}</p>}><YamlView object={object} name={name} kind={title === 'Pod' ? undefined : {...kind, kind: title, namespaced: !!given}}/></Suspense>
    const owner: string | undefined = workload && `${t.kind[workload.kind]} ${workload.name}`
    const tabs: TabView[] = [
        {id: 'about', text: title === 'Pod' ? t.workload.tab.run : t.object.about, body: (
            <div className={s.halves} data-two={large && (!!pod || !secret) || undefined}>
                <About object={object} kind={title}>{special}</About>
                {/* A large screen has room for what one would open next: the log of a pod, the YAML of everything else */}
                {large ? pod ? <PodLog namespace={given ?? ''} pod={pod} object={object}/> : secret ? null : yaml : null}
            </div>
        )},
        ...pod ? [{id: 'logs', text: t.workload.tab.logs, body: <Suspense fallback={null}><LogView key={log} namespace={given ?? ''} pods={[pod]} name={name} first={readLog(log)}/></Suspense>}] : [],
        ...pod && terminals ? [{id: 'terminal', text: t.workload.tab.terminal, stays: true as const, body: <Suspense fallback={null}><ContainerTerminal namespace={given ?? ''} pods={[pod]} objects={[object]} wanted={shellOf(shell)} onChoose={({pod, container}: Shell) => setQuery({shell: `${pod}/${container}`})}/></Suspense>}] : [],
        {id: 'events', text: t.object.events, body: <Events namespace={given} about={isAbout}/>},
        //The YAML of a Secret is its values
        ...secret ? [] : [{id: 'yaml', text: t.object.yaml, body: yaml}]
    ]
    return (
        <Page back={back} name={name} title={null} actions={title === 'Pod' ? <>{workload && may && workload.kind !== 'Job' ? <Push icon={Pencil} onPress={() => go(editHref(workload))}>{t.action.edit}</Push> : null}<RemovePod object={object} owner={owner}/></> : title === 'ConfigMap' || title === 'Secret' && secret ? <KeepActions kind={title} object={object} fixed={!!object.immutable} onRemoved={away}/>
            : res === keyOfKind(KINDS.services) || res === keyOfKind(KINDS.ingresses) ? <EntryActs kind={res === keyOfKind(KINDS.services) ? 'Service' : 'Ingress'} object={object} onRemoved={away}/>
                : res === keyOfKind(KINDS.claims) ? <ObjectActs kind={KINDS.claims} object={object} onRemoved={away}/> : res === keyOfKind(KINDS.scalers) ? <ScalerActs object={object} onRemoved={away}/> : null}>
            <div className={s.page}>
                <header className={s.head}>
                    <span className={s.name}>{pod ? <StatusMark mark={pod.mark} size={22}/> : null}<h1><MiddleText text={name}/></h1></span>
                    <span className={s.kind}>
                        {title}
                        {workload ? <Link href={workloadHref(workload)}>{workload.name}</Link> : null}
                        {pod?.node ? <Link href={nodeHref(pod.node)}>{pod.node}</Link> : null}
                    </span>
                </header>
                {pod?.reason && pod.mark !== 'ok' ? <p className={s.said} data-state={pod.mark}><b>{words.reasons.text(pod.reason, words)}</b>{pod.reason.raw ? <small>{pod.reason.raw}</small> : null}</p> : null}
                <Tabs label={name} open={tabs.some(({id}: TabView) => id === tab) ? tab : 'about'} onOpen={(id: string) => setQuery({tab: id === 'about' ? undefined : id})} tabs={tabs}/>
            </div>
        </Page>
    )
}

/**
 * The YAML of an object that another page is about
 */
export function YamlOf({kind, namespace, name}: { kind: Kind, namespace: string, name: string }) {
    const words: Words = useWords()
    const {t} = words
    const [object, setObject] = useState<KubeObject>()
    const [reason, setReason] = useState<Reason>()
    const [turn, setTurn] = useState<number>(0)
    const path: string = pathOfKind(kind, namespace, name)
    useEffect(() => {
        let wanted: boolean = true
        orders().read(path).then((found: KubeObject) => wanted && setObject(found), (error: unknown) => wanted && setReason(reasonOf(error)))
        return () => {
            wanted = false
        }
    }, [path, turn])
    if (reason) return <Refused reason={reason}/>
    return object ? <Suspense fallback={<p className={s.none}>{t.lists.reading}</p>}><YamlView object={object} name={name} kind={kind} onSaved={() => setTurn(turn + 1)} above={<Push small look="quiet" icon={RefreshCw} onPress={() => setTurn(turn + 1)}>{t.object.again}</Push>}/></Suspense> : <p className={s.none}>{t.lists.reading}</p>
}
