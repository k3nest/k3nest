'use client'

import {lazy, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode} from 'react'
import {Link, useGo} from '../lib/Link'
import {ChevronLeft, Eye, EyeOff, Pencil, RefreshCw, SearchX} from 'lucide-react'
import type {Operation, Reason} from 'shared'
import type {InstanceView, KubeObject, NamespaceOverview, PodView, WorkloadGroup, WorkloadView} from 'shared/health'
import {reasonOf} from '../api/http'
import {isCustom, isSecrets, keyOfKind, kindOfKey, KINDS, pathOfKind, routeKindOf, type Kind} from '../data/kinds'
import type {ListState} from '../data/list'
import {orders, useList, useMay, useNamespace} from '../data/store'
import {useUsage} from '../data/usage'
import {setQuery, useNamespaceName, useQuery} from '../lib/address'
import {useClock} from '../lib/clock'
import {cx} from '../lib/cx'
import {KeepActions} from '../keep/KeepActions'
import {belowHere} from '../lib/room'
import {roomy, useScreen, type Screen} from '../lib/size'
import {useWords, type Words} from '../i18n'
import {EmptyState, Refused} from '../overview/Empty'
import {Age} from '../parts/Age'
import {Filled} from '../parts/Filled'
import {MiddleText} from '../parts/MiddleText'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {Tabs, type TabView} from '../parts/Tabs'
import {confirmed} from '../session/Confirm'
import {PodDetail, RemovePod} from '../pod/PodDetail'
import {editHref, hrefOf, instanceHref, listOfKind, nodeHref, PLACES, workloadHref, partOf, subHref, type Place, type SubPlace} from '../shell/nav'
import {PodLog} from '../pod/PodLog'
import {logOf, readLog} from '../pod/steps'
import {shellOf, useTerminals, type Shell} from '../terminal/choice'
import {Page} from '../shell/Page'
import {kindNamed} from '../overview/layering'
import {PodCells} from '../parts/PodCells'
import {PodsBeside} from '../pod/PodsBeside'
import {Controller, ControllerActs, ControllerMark} from '../network/Controller'
import {ServiceDetail, ServiceMark} from '../network/ServiceDetail'
import {useMoving} from '../storage/ClaimActs'
import {ClaimDetail, ClaimPageActs, MoveProgress} from '../storage/ClaimDetail'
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
 * A route has them once for each Gateway it names
 */
const conditionsOf = ({status}: KubeObject): Condition[] => Array.isArray(status?.conditions) ? status.conditions : Array.isArray(status?.parents) ? (status.parents as { parentRef?: { name?: string }, conditions?: Condition[] }[]).flatMap(({parentRef, conditions = []}, _, all) => all.length < 2 ? conditions : conditions.map((one: Condition) => ({...one, type: `${parentRef?.name ?? ''} ${one.type}`}))) : []

/**
 * What every object has, whatever kind it is
 */
export function About({object, kind, scrolls, children}: { object: KubeObject, kind: string, scrolls?: boolean, children?: ReactNode }) {
    const {t, format} = useWords()
    const {metadata} = object
    const owner = metadata.ownerReferences?.find((each) => each.controller) ?? metadata.ownerReferences?.[0]
    const conditions: Condition[] = conditionsOf(object)
    return (
        <div className={s.room}>
            <div className={s.about}>
                <div className={s.special} tabIndex={scrolls ? 0 : undefined}>
                    {children}
                    {conditions.length ? (
                        <section className={s.box}>
                            <h2>{t.object.conditions}</h2>
                            <ul className={s.conditions}>{conditions.map(({type, status: value, reason, message, lastTransitionTime}: Condition, i: number) => <li key={`${i}/${type}`}><b>{type}</b><code>{value}</code><span>{[reason, message].filter(Boolean).join(': ')}</span>{lastTransitionTime ? <Age at={lastTransitionTime}/> : null}</li>)}</ul>
                        </section>
                    ) : null}
                </div>
                <div className={s.plain} tabIndex={scrolls ? 0 : undefined}>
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

interface Judged {
    /**
     * A pod, with the workload or the resource it belongs to
     */
    pod?: PodView
    workload?: WorkloadView
    /**
     * A resource of an operator that has pods of its own, or the one of a pod
     */
    instance?: InstanceView
}

/**
 * How an object is, from the same rules as everywhere: a pod, or the resource of an operator that looks after pods
 */
function useJudged(res: string, namespace: string | undefined, name: string): Judged {
    const is: boolean = res === keyOfKind(KINDS.pods)
    const kind = kindOfKey(res)
    const overview: NamespaceOverview | undefined | null = useNamespace(is || isCustom(kind) ? namespace ?? '' : '', 'kind')
    const title: string | undefined = useKindOfKey(is ? '' : res)?.kind
    return useMemo(() => {
        if (!is) return {instance: overview?.instances?.find((each: InstanceView) => each.kind === title && each.name === name && each.apiVersion.split('/')[0] === kind?.group)}
        for (const workload of overview?.groups.flatMap((group: WorkloadGroup) => group.workloads) ?? []) {
            const pod: PodView | undefined = workload.pods.find((each: PodView) => each.name === name)
            if (pod) return {pod, workload}
        }
        const instance: InstanceView | undefined = overview?.instances?.find(({pods}: InstanceView) => pods.some((each: PodView) => each.name === name))
        return {pod: instance?.pods.find((each: PodView) => each.name === name), ...instance?.kind === 'Pod' ? {} : {instance}}
    }, [overview, name, title]) // eslint-disable-line react-hooks/exhaustive-deps
}

/**
 * Any object on a page of its own: what all of them have, what is special for some, its events, and itself as YAML. It is
 * followed, so that nobody looks at what it was an hour ago
 */
export function ObjectPage() {
    const res: string = useQuery('res') ?? ''
    const name: string = useQuery('name') ?? ''
    const given: string | undefined = useQuery('ns')
    const of: string | undefined = useQuery('of')
    if (of && !res) return <Found of={of} name={name}/>
    //Another object is another page, though the address is the same: no terminal of the first may stay in the second
    return <One key={`${res}/${given}/${name}`} res={res} name={name} given={given}/>
}

/**
 * An object of which only the kind is known, as the owner of a pod tells it: the address gets where the API has it
 */
function Found({of, name}: { of: string, name: string }) {
    const {t} = useWords()
    const [gone, setGone] = useState<Reason | true>()
    useEffect(() => {
        const at: number = of.lastIndexOf('/')
        kindNamed(of.slice(0, at), of.slice(at + 1)).then((kind: Kind | undefined) => kind ? setQuery({of: undefined, res: keyOfKind(kind)}) : setGone(true), (error: unknown) => setGone(reasonOf(error)))
    }, [of])
    return <Page name={name} title={null}>{gone === true ? <EmptyState icon={SearchX} title={t.object.gone}><p><code>{name}</code></p></EmptyState> : gone ? <Refused reason={gone}/> : <NotYet state={{}}/>}</Page>
}

/**
 * The kind an address names, once the API has said which there are
 */
function useKindOfKey(res: string): Kind | undefined {
    const [kinds, setKinds] = useState<Kind[]>()
    useEffect(() => {
        if (res) orders().kinds().then(setKinds, () => undefined)
    }, [res])
    return kinds?.find((each: Kind) => keyOfKind(each) === res)
}

function One({res, name, given}: { res: string, name: string, given: string | undefined }) {
    const words: Words = useWords()
    const {t} = words
    const go = useGo()
    const scope: string | undefined = useNamespaceName()
    const tab: string | undefined = useQuery('tab')
    const screen: Screen = useScreen()
    const {size, short} = screen
    const large: boolean = size === 'ultra' && !short
    const log: string | undefined = useQuery('log')
    const shell: string | undefined = useQuery('shell')
    const may: boolean = useMay(res === keyOfKind(KINDS.pods) ? given : undefined)(given) === true && !!orders().manager
    const kind = useMemo(() => kindOfKey(res), [res])
    const terminals: boolean = useTerminals(res === keyOfKind(KINDS.pods) || isCustom(kind) ? given ?? '' : '')
    const secret: boolean = !!kind && isSecrets(kind)
    const path: string | undefined = kind && pathOfKind({...kind, namespaced: !!given}, given)
    const list: ListState = useList(path && name ? {path, fieldSelector: `metadata.name=${name}`, ...secret ? {table: true as const} : {}} : undefined)
    const found: KubeObject | undefined = list.items?.[0]
    const named: Kind | undefined = useKindOfKey(res)
    const title: string = found?.kind ?? named?.kind ?? ({[keyOfKind(KINDS.secrets)]: 'Secret'}[res] ?? kind?.resource ?? '')
    //A list does not say of its objects what they are
    const {pod, workload, instance} = useJudged(res, given, name)
    const running: InstanceView | undefined = pod ? undefined : instance
    const moving: Operation | undefined = useMoving(given, name ?? '')
    //Who may see the pods but not what they belong to sees at least those
    const hidden: boolean = !found && !!list.reason && !!running
    const object: KubeObject | undefined = useMemo(() => found ? found.kind ? found : {apiVersion: [kind?.group, kind?.version].filter(Boolean).join('/'), kind: title, ...found}
        : hidden ? {apiVersion: running!.apiVersion, kind: title, metadata: {name, namespace: given}} : undefined, [found, kind, title, hidden]) // eslint-disable-line react-hooks/exhaustive-deps
    const usage = useUsage(running ? given ?? '' : '')
    const place: Place = PLACES.find((each: Place) => each.name === listOfKind(res, !!given))!
    //The first kind of a list needs no name in its address, and is not disturbed by one
    const query: string | undefined = res === keyOfKind(KINDS.pods) || place.name === 'storage' ? undefined : res
    const part: SubPlace | undefined = partOf(place, res)
    const href: string = part ? subHref(place, part, scope) : hrefOf(place, scope)
    const above: string = part || !query ? href : `${href}${href.includes('?') ? '&' : '?'}res=${encodeURIComponent(query)}`
    const back: ReactNode = <Link href={above} className={cx('ctl', s.back)}><ChevronLeft size={18} aria-hidden/>{part ? t.sub[part.name] : t.place[place.name]}</Link>
    const isAbout = useCallback((each: string, other: string) => other === name && (!title || each === title), [name, title])
    if (!kind || !name) return <Page back={back} name={name} title={null}><EmptyState icon={SearchX} title={t.pages.gone}><p>{t.pages.goneText}</p></EmptyState></Page>
    if (!object) {
        return (
            <Page back={back} name={name} title={null}>
                {list.reason ? <Refused reason={list.reason}/> : !list.items ? <NotYet state={list}/> : moving && res === keyOfKind(KINDS.claims) ? <div className={s.page}><header className={s.head}><span className={s.name}><h1><MiddleText text={name}/></h1></span></header><MoveProgress operation={moving}/></div> : <EmptyState icon={SearchX} title={t.object.gone}><p><code>{name}</code></p><Push onPress={() => go(hrefOf(place, scope))}>{t.place[place.name]}</Push></EmptyState>}
            </Page>
        )
    }
    const special: ReactNode = secret ? <Secret key={name} namespace={given ?? ''} name={name}/>
        : res === keyOfKind(KINDS.ingressClasses) ? <Controller object={object}/> : res === keyOfKind(KINDS.services) ? <ServiceDetail object={object}/> : res === keyOfKind(KINDS.claims) ? <ClaimDetail object={object}/> : title === 'ConfigMap' ? <section className={s.box}><h2>{t.object.data}</h2><Values data={object.data ?? {}} binary={object.binaryData}/></section>
            : title === 'Pod' ? <PodDetail object={object} view={pod} onLogs={(container: string, previous: boolean) => setQuery({...large ? {} : {tab: 'logs'}, log: logOf({pod: name, container, previous})})} onEvents={() => setQuery({tab: 'events'})}
                onTerminal={terminals ? (container: string) => setQuery({tab: 'terminal', shell: `${name}/${container}`}) : undefined}/> : null
    const away = (): void => go(above)
    const yaml = (fill: boolean): ReactNode => <Suspense fallback={<p className={s.none}>{t.lists.reading}</p>}><YamlView object={object} name={name} fill={fill} kind={title === 'Pod' ? undefined : {...kind, kind: title, namespaced: !!given}}/></Suspense>
    const owner: string | undefined = workload ? `${t.kind[workload.kind]} ${workload.name}` : instance && `${instance.kind} ${instance.name}`
    const pods: PodView[] = pod ? [pod] : running?.pods ?? []
    const first: string = running ? 'run' : 'about'
    const said: PodView | InstanceView | undefined = pod ?? running
    //As high as the window has room, and scrolling by itself: beside a log or YAML, and a pod with its events
    const room: boolean = large && !secret || !!pod && roomy(screen)
    const tabs: TabView[] = [
        ...running ? [{id: 'run', text: t.workload.tab.run, body: (
            <PodsBeside namespace={given ?? ''} name={name} owner={owner!} pods={pods} usage={usage} terminals={terminals} title={<>{t.workload.pods}<span className="num">{t.running.ready(running.ready, running.wanted)}</span><PodCells workload={running} large/></>}/>
        )}] : [],
        ...hidden ? [] : [{id: 'about', text: title === 'Pod' ? t.workload.tab.run : t.object.about, body: (
            <div ref={belowHere} className={s.halves} data-room={room || undefined} data-two={!large || !pod && secret ? undefined : special || conditionsOf(object).length ? 'both' : 'plain'}>
                <About object={object} kind={title} scrolls={room}>{special}</About>
                {/* A large screen has room for what one would open next: the log of a pod, the YAML of everything else */}
                {large ? pod ? <PodLog namespace={given ?? ''} pod={pod} object={object}/> : secret ? null : <Filled>{yaml(true)}</Filled> : null}
            </div>
        )}],
        ...pods.length ? [{id: 'logs', text: t.workload.tab.logs, body: <Suspense fallback={null}><LogView key={log} namespace={given ?? ''} pods={pods} name={name} first={readLog(log)}/></Suspense>}] : [],
        ...pods.length && terminals ? [{id: 'terminal', text: t.workload.tab.terminal, stays: true as const, body: <Suspense fallback={null}><ContainerTerminal namespace={given ?? ''} pods={pods} {...pod ? {objects: [object]} : {}} wanted={shellOf(shell)} onChoose={({pod, container}: Shell) => setQuery({shell: `${pod}/${container}`})}/></Suspense>}] : [],
        {id: 'events', text: t.object.events, body: <Events namespace={given} about={isAbout}/>},
        //The YAML of a Secret is its values
        ...secret || hidden ? [] : [{id: 'yaml', text: t.object.yaml, body: yaml(false)}]
    ]
    return (
        <Page back={back} name={name} title={null} actions={title === 'Pod' ? <>{workload && may && workload.kind !== 'Job' ? <Push icon={Pencil} onPress={() => go(editHref(workload))}>{t.action.edit}</Push> : null}<RemovePod object={object} owner={owner}/></> : title === 'ConfigMap' || title === 'Secret' && secret ? <KeepActions kind={title} object={object} fixed={!!object.immutable} onRemoved={away}/>
            : res === keyOfKind(KINDS.services) || res === keyOfKind(KINDS.ingresses) || routeKindOf(res) ? <EntryActs kind={res === keyOfKind(KINDS.services) ? 'Service' : res === keyOfKind(KINDS.ingresses) ? 'Ingress' : routeKindOf(res)!} object={object} onRemoved={away}/>
                : hidden ? null : res === keyOfKind(KINDS.ingressClasses) ? <ControllerActs object={object} onRemoved={away}/> : res === keyOfKind(KINDS.scalers) ? <ScalerActs object={object} onRemoved={away}/> : res === keyOfKind(KINDS.claims) ? <ClaimPageActs object={object} onRemoved={away}/> : <ObjectActs kind={{...kind, kind: title, namespaced: !!given}} object={object} onRemoved={away}/>}>
            <div className={s.page}>
                <header className={s.head}>
                    <span className={s.name}>{pod ?? running ? <StatusMark mark={(pod ?? running)!.mark} size={22}/> : res === keyOfKind(KINDS.services) ? <ServiceMark object={object}/> : res === keyOfKind(KINDS.ingressClasses) ? <ControllerMark object={object}/> : null}<h1><MiddleText text={name}/></h1></span>
                    <span className={s.kind}>
                        {running?.description ? <b>{running.description}</b> : null}
                        {title}
                        {pod && instance ? <Link href={instanceHref(instance)}>{instance.name}</Link> : null}
                        {running ? <span className="mono">{running.tag}</span> : null}
                        {workload ? <Link href={workloadHref(workload)}>{workload.name}</Link> : null}
                        {pod?.node ? <Link href={nodeHref(pod.node)}>{pod.node}</Link> : null}
                    </span>
                </header>
                {hidden ? <p className={s.none}>{t.custom.hidden}</p> : null}
                {said?.reason && said.mark !== 'ok' ? <p className={s.said} data-state={said.mark}><b>{words.reasons.text(said.reason, words)}</b>{said.reason.raw ? <small>{said.reason.raw}</small> : null}</p> : null}
                <Tabs label={name} open={tabs.some(({id}: TabView) => id === tab) ? tab! : first} onOpen={(id: string) => setQuery({tab: id === first ? undefined : id})} tabs={tabs}/>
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
