'use client'

import {useCallback, useEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {ChevronLeft, SearchX} from 'lucide-react'
import type {Reason} from 'shared'
import type {KubeObject, WorkloadKind} from 'shared/health'
import {reasonOf} from '../api/http'
import type {Target} from '../change/orders'
import {drafts} from '../create/creating'
import {useNamespaces, usualNamespace} from '../create/where'
import {KINDS, pathOfKind} from '../data/kinds'
import type {Snapshot} from '../data/model'
import {orders, useReachable, useSnapshot} from '../data/store'
import {useWords, type Words} from '../i18n'
import {setQuery, useQuery} from '../lib/address'
import {cx} from '../lib/cx'
import {Link, useGo} from '../lib/Link'
import {EmptyState, Waiting} from '../overview/Empty'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {listOfWorkloads, workloadHref} from '../shell/nav'
import {tell} from '../shell/notice'
import {Page} from '../shell/Page'
import {useWays} from '../network/asking'
import {useClashes} from './clash'
import {claimsOf, copyOf, type Copy, type Told} from './copy'
import {useMissing} from './missing'
import {CREATABLE, creationOf, fitted, newDraft, problemsInNew, skeletonOf, type Bundle, type Draft, type SaveStep} from './model'
import type {Problems} from './objects'
import {useNames} from './parts'
import {Review} from './Review'
import {Sections} from './Sections'
import s from './EditPage.module.css'

/**
 * A new workload as far as it was filled in
 */
export interface Beginning {
    kind: WorkloadKind
    name: string
    draft: Draft
    /**
     * What it is made after
     */
    copy?: Pick<Copy, 'source' | 'base' | 'told'>
}

const isSame = (one: Target | undefined, other: Target | undefined): boolean => one?.namespace === other?.namespace && one?.kind === other?.kind && one?.name === other?.name

const keyOf = ({kind, name}: Pick<SaveStep, 'kind' | 'name'>): string => `${kind}/${name}`

const named = (names: string[]): KubeObject[] => names.map((name: string) => ({metadata: {name}} as KubeObject))

/**
 * What a copy does not share with its original, and why
 */
function Apart({told: {labels, claims, ingresses, routes}, name}: { told: Told, name: string }) {
    const {t} = useWords()
    const pairs: string = Object.entries(labels).map(([key, value]) => `${key}=${value}`).join(', ')
    const all: string[] = [...pairs ? [t.copying.labels(pairs, name || t.creation.nameOf)] : [], ...claims.length ? [t.copying.claims(claims.join(', '))] : [], ...routes.length ? [t.copying.routes(routes.join(', '))] : [], ...ingresses.length ? [t.copying.ingresses(ingresses.join(', '))] : []]
    return all.length ? <ul className={s.apart}>{all.map((text: string) => <li key={text}><StatusMark mark="idle" size={13} silent/>{text}</li>)}</ul> : null
}

function Form({namespace, namespaces, first: given}: { namespace: string, namespaces: string[], first?: Beginning }) {
    const {t} = useWords()
    const go = useGo()
    //Who comes from the list of one kind makes one of it. Elsewhere the form asks
    const wanted: string | undefined = useQuery('kind')
    const asked: WorkloadKind | undefined = given ? undefined : CREATABLE.find((each: WorkloadKind) => each === wanted)
    const slot: 'copy' | 'workload' = given ? 'copy' : 'workload'
    const [begun, setBegun] = useState<Beginning>(() => {
        //What was typed for another kind is not meant here
        const kept: Beginning | undefined = given ?? (!asked || drafts.workload?.kind === asked ? drafts.workload : undefined)
        return kept ?? {kind: asked ?? 'Deployment', name: '', draft: newDraft()}
    })
    const [tried, setTried] = useState<boolean>(false)
    const [leaving, setLeaving] = useState<boolean>(false)
    const [reviewing, setReviewing] = useState<SaveStep[]>()
    //What was made before something else was refused: it is there, and is not made again
    const made = useRef<Set<string>>(new Set())
    const reachable: boolean = useReachable('cluster')
    const {kind, name, copy} = begun
    const services: string[] = useNames(KINDS.services, namespace || undefined)
    const ingresses: string[] = useNames(KINDS.ingresses, namespace || undefined)
    const routes: string[] = useNames(KINDS.routes, namespace || undefined)
    const bundle: Bundle = useMemo(() => {
        const taken = (of: string, names: string[]): KubeObject[] => named(namespace ? names.filter((each: string) => !made.current.has(`${of}/${each}`)) : [])
        return {workload: copy ? {...copy.base, metadata: {...copy.base.metadata, namespace}} : skeletonOf(kind, namespace), services: taken('Service', services), ingresses: taken('Ingress', ingresses), routes: taken('HTTPRoute', routes)}
    }, [kind, namespace, services, ingresses, routes, copy])
    const draft: Draft = useMemo(() => fitted(begun.draft, kind), [begun.draft, kind])
    const problems: Problems = useMemo(() => problemsInNew(begun.draft, bundle, kind, name), [begun.draft, bundle, kind, name])
    const faults: string[] = Object.keys(problems)
    const target: Target = useMemo(() => ({namespace, kind, name: name.trim()}), [namespace, kind, name])
    const put = useCallback((next: Partial<Beginning>): void => setBegun((was: Beginning) => ({...was, ...next})), [])
    const change = useCallback((next: Partial<Draft>): void => setBegun((was: Beginning) => ({...was, draft: {...fitted(was.draft, was.kind), ...next}})), [])
    const first = useRef<Beginning>(begun)
    const typed: boolean = begun !== first.current || begun === drafts[slot]
    const missing = useMissing(namespace)
    const clashes = useClashes()
    const ways = useWays()
    //Who looks something up on another page finds here again what was typed. In memory only: there may be passwords in it
    useEffect(() => {
        if (!typed) return
        drafts[slot] = begun
        const ask = (event: BeforeUnloadEvent): void => event.preventDefault()
        addEventListener('beforeunload', ask)
        return () => removeEventListener('beforeunload', ask)
    }, [begun, typed, slot])
    const done = (href: string): void => {
        delete drafts[slot]
        go(href)
    }
    const from: string = copy ? workloadHref(copy.source) : listOfWorkloads(namespace, asked)
    const leave = (): void => typed ? setLeaving(true) : go(from)
    const next = (): void => {
        setTried(true)
        //From left to right, as one fills it in
        const bad: string | undefined = ['basic', 'containers', 'storage', 'advanced', 'network'].find((part: string) => faults.some((field: string) => field.startsWith(`${part}|`)))
        if (bad) return setQuery({part: bad === 'basic' ? undefined : bad})
        setReviewing(creationOf(kind, namespace, name, begun.draft, copy?.base, ways).filter((step: SaveStep) => !made.current.has(keyOf(step))))
    }
    const title: string = copy ? t.copying.title(copy.source.name) : asked ? t.creation.titleOf(t.kind[asked]) : t.creation.title
    const actions: ReactNode = <><Push onPress={leave}>{t.editor.cancel}</Push><Push look="main" isDisabled={!reachable} onPress={next}>{t.create.go}</Push></>
    return (
        <Page back={<button type="button" className={cx('ctl', s.back)} onClick={leave}><ChevronLeft size={18} aria-hidden/>{copy ? copy.source.name : asked ? t.kind[asked] : t.place.workloads}</button>} name={title} title={null} actions={actions}>
            <div className={s.page}>
                <header className={s.title}>
                    <h1>{title}</h1>
                    <p role="status" data-bad={tried && faults.length > 0 || undefined}>{tried && faults.length ? t.creation.wrong(faults.length) : copy ? t.copying.text(`${copy.source.namespace} / ${copy.source.name}`) : t.creation.text}</p>
                </header>
                {copy ? <Apart told={copy.told} name={name.trim()}/> : null}
                <Sections first="basic" target={target} bundle={bundle} draft={draft} change={change} problems={problems} tried={tried} making={{
                    name, namespaces, fixed: !!copy || !!asked, onKind: (to: WorkloadKind) => put({kind: to}), onName: (to: string) => put({name: to}), onNamespace: (to: string) => setQuery({ns: to})
                }}/>
            </div>
            {reviewing ? <Review namespace={namespace} main={kind} steps={reviewing} notes={[...missing(creationOf(kind, namespace, name, begun.draft, copy?.base, ways), kind).map(({kind: of, names}) => t.copying.missing(`${of} ${names.join(', ')}`)), ...clashes(reviewing.flatMap((step: SaveStep) => step.what === 'create' ? [step.object] : []))]} onBack={() => setReviewing(undefined)} onAgain={() => setReviewing(undefined)} onSaved={() => {
                tell(t.creation.made(name.trim()))
                done(workloadHref(target))
            }} fresh={{onMade: (step: SaveStep) => void made.current.add(keyOf(step)), onOpen: () => done(workloadHref(target))}}/> : null}
            <Window open={leaving} onClose={() => setLeaving(false)} title={title} alert width={420} foot={<div className={s.foot}><Push onPress={() => setLeaving(false)}>{t.editor.back}</Push><Push look="danger" onPress={() => done(from)}>{t.creation.discard}</Push></div>}><p>{t.creation.leave}</p></Window>
        </Page>
    )
}

const hasCluster = (snapshot: Snapshot): boolean => !!snapshot.cluster

/**
 * Read the original of a copy, and the claims its pods use
 */
function Copying({source, namespace, namespaces}: { source: Target, namespace: string, namespaces: string[] }) {
    const words: Words = useWords()
    const {t, reasons} = words
    //What was typed for this copy before is taken up again, for another one it is not
    const [found, setFound] = useState<Beginning | undefined>(() => isSame(drafts.copy?.copy?.source, source) ? drafts.copy : undefined)
    const [reason, setReason] = useState<Reason>()
    useEffect(() => {
        let wanted: boolean = true
        if (found) return
        const load = async (): Promise<void> => {
            const bundle: Bundle = await orders().manager!.open(source)
            //One that is not there is said where it counts: a new one is made in its place
            const claims: PromiseSettledResult<KubeObject>[] = await Promise.allSettled(claimsOf(bundle.workload, source.kind).map((name: string) => orders().read(pathOfKind(KINDS.claims, source.namespace, name))))
            const {draft, ...copy}: Copy = copyOf(source, bundle, claims.flatMap((one) => one.status === 'fulfilled' ? [one.value] : []))
            if (wanted) setFound({kind: source.kind, name: '', draft, copy})
        }
        load().catch((error: unknown) => wanted && setReason(reasonOf(error)))
        return () => {
            wanted = false
        }
    }, []) // eslint-disable-line react-hooks/exhaustive-deps
    const back: ReactNode = <Link href={workloadHref(source)} className={cx('ctl', s.back)}><ChevronLeft size={18} aria-hidden/>{source.name}</Link>
    if (reason) return <Page back={back} name={t.copying.title(source.name)} title={null}><EmptyState icon={SearchX} title={t.workload.gone}><p>{reasons.text(reason, words)}</p></EmptyState></Page>
    return found ? <Form namespace={namespace} namespaces={namespaces} first={found}/> : <Page back={back} name={t.copying.title(source.name)} title={null}><Waiting/></Page>
}

/**
 * A new workload: the same five parts as in the editor, on a page of its own
 */
export function CreatePage() {
    const {t} = useWords()
    const asked: string | undefined = useQuery('ns')
    const namespaces: string[] = useNamespaces(false)
    const namespace: string = usualNamespace(asked, namespaces)
    const known: boolean = useSnapshot(hasCluster)
    const from: string | undefined = useQuery('from')
    const of: string | undefined = useQuery('of')
    const source: Target | undefined = useMemo(() => {
        const [kind, name] = from?.split('/') ?? []
        return of && name && (CREATABLE as readonly string[]).includes(kind) ? {namespace: of, kind: kind as WorkloadKind, name} : undefined
    }, [from, of])
    if (!orders().manager) return <Page name={t.creation.title}><EmptyState icon={SearchX} title={t.pages.gone}><p>{t.pages.goneText}</p></EmptyState></Page>
    if (namespaces.length && source) return <Copying key={`${source.namespace}/${source.kind}/${source.name}`} source={source} namespace={namespace} namespaces={namespaces}/>
    if (namespaces.length) return <Form namespace={namespace} namespaces={namespaces}/>
    return <Page name={t.creation.title}>{known ? <EmptyState icon={SearchX} title={t.change.readOnly}><p>{t.change.readOnlyText}</p></EmptyState> : <Waiting/>}</Page>
}
