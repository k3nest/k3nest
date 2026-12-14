'use client'

import {useCallback, useEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {ChevronLeft, SearchX} from 'lucide-react'
import type {KubeObject, WorkloadKind} from 'shared/health'
import type {Target} from '../change/orders'
import {drafts} from '../create/creating'
import {useNamespaces, usualNamespace} from '../create/where'
import {KINDS} from '../data/kinds'
import type {Snapshot} from '../data/model'
import {orders, useReachable, useSnapshot} from '../data/store'
import {useWords} from '../i18n'
import {setQuery, useQuery} from '../lib/address'
import {cx} from '../lib/cx'
import {useGo} from '../lib/Link'
import {EmptyState, Waiting} from '../overview/Empty'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {workloadHref} from '../shell/nav'
import {tell} from '../shell/notice'
import {Page} from '../shell/Page'
import {CREATABLE, creationOf, fitted, newDraft, problemsInNew, skeletonOf, type Bundle, type Draft, type Problems, type SaveStep} from './model'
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
}

const keyOf = ({kind, name}: Pick<SaveStep, 'kind' | 'name'>): string => `${kind}/${name}`

const named = (names: string[]): KubeObject[] => names.map((name: string) => ({metadata: {name}} as KubeObject))

function Form({namespace, namespaces}: { namespace: string, namespaces: string[] }) {
    const {t} = useWords()
    const go = useGo()
    const asked: string | undefined = useQuery('kind')
    const [begun, setBegun] = useState<Beginning>(() => drafts.workload ?? {kind: CREATABLE.find((each: WorkloadKind) => each === asked) ?? 'Deployment', name: '', draft: newDraft()})
    const [tried, setTried] = useState<boolean>(false)
    const [leaving, setLeaving] = useState<boolean>(false)
    const [reviewing, setReviewing] = useState<SaveStep[]>()
    //What was made before something else was refused: it is there, and is not made again
    const made = useRef<Set<string>>(new Set())
    const reachable: boolean = useReachable('cluster')
    const {kind, name} = begun
    const services: string[] = useNames(KINDS.services, namespace || undefined)
    const ingresses: string[] = useNames(KINDS.ingresses, namespace || undefined)
    const bundle: Bundle = useMemo(() => {
        const taken = (of: string, names: string[]): KubeObject[] => named(namespace ? names.filter((each: string) => !made.current.has(`${of}/${each}`)) : [])
        return {workload: skeletonOf(kind, namespace), services: taken('Service', services), ingresses: taken('Ingress', ingresses)}
    }, [kind, namespace, services, ingresses])
    const draft: Draft = useMemo(() => fitted(begun.draft, kind), [begun.draft, kind])
    const problems: Problems = useMemo(() => problemsInNew(begun.draft, bundle, kind, name), [begun.draft, bundle, kind, name])
    const faults: string[] = Object.keys(problems)
    const target: Target = useMemo(() => ({namespace, kind, name: name.trim()}), [namespace, kind, name])
    const put = useCallback((next: Partial<Beginning>): void => setBegun((was: Beginning) => ({...was, ...next})), [])
    const change = useCallback((next: Partial<Draft>): void => setBegun((was: Beginning) => ({...was, draft: {...fitted(was.draft, was.kind), ...next}})), [])
    const first = useRef<Beginning>(begun)
    const typed: boolean = begun !== first.current || begun === drafts.workload
    //Who looks something up on another page finds here again what was typed. In memory only: there may be passwords in it
    useEffect(() => {
        if (!typed) return
        drafts.workload = begun
        const ask = (event: BeforeUnloadEvent): void => event.preventDefault()
        addEventListener('beforeunload', ask)
        return () => removeEventListener('beforeunload', ask)
    }, [begun, typed])
    const done = (href: string): void => {
        delete drafts.workload
        go(href)
    }
    const from: string = `/workloads/?ns=${encodeURIComponent(namespace)}`
    const leave = (): void => typed ? setLeaving(true) : go(from)
    const next = (): void => {
        setTried(true)
        //From left to right, as one fills it in
        const bad: string | undefined = ['basic', 'containers', 'storage', 'advanced', 'network'].find((part: string) => faults.some((field: string) => field.startsWith(`${part}|`)))
        if (bad) return setQuery({part: bad === 'basic' ? undefined : bad})
        setReviewing(creationOf(kind, namespace, name, begun.draft).filter((step: SaveStep) => !made.current.has(keyOf(step))))
    }
    const actions: ReactNode = <><Push onPress={leave}>{t.editor.cancel}</Push><Push look="main" isDisabled={!reachable} onPress={next}>{t.create.go}</Push></>
    return (
        <Page back={<button type="button" className={cx('ctl', s.back)} onClick={leave}><ChevronLeft size={18} aria-hidden/>{t.place.workloads}</button>} name={t.creation.title} title={null} actions={actions}>
            <div className={s.page}>
                <header className={s.title}>
                    <h1>{t.creation.title}</h1>
                    <p role="status" data-bad={tried && faults.length > 0 || undefined}>{tried && faults.length ? t.creation.wrong(faults.length) : t.creation.text}</p>
                </header>
                <Sections first="basic" target={target} bundle={bundle} draft={draft} change={change} problems={problems} tried={tried} making={{
                    name, namespaces, onKind: (to: WorkloadKind) => put({kind: to}), onName: (to: string) => put({name: to}), onNamespace: (to: string) => setQuery({ns: to})
                }}/>
            </div>
            {reviewing ? <Review target={target} steps={reviewing} notes={[]} onBack={() => setReviewing(undefined)} onAgain={() => setReviewing(undefined)} onSaved={() => {
                tell(t.creation.made(name.trim()))
                done(workloadHref(target))
            }} fresh={{onMade: (step: SaveStep) => void made.current.add(keyOf(step)), onOpen: () => done(workloadHref(target))}}/> : null}
            <Window open={leaving} onClose={() => setLeaving(false)} title={t.creation.title} alert width={420} foot={<div className={s.foot}><Push onPress={() => setLeaving(false)}>{t.editor.back}</Push><Push look="danger" onPress={() => done(from)}>{t.creation.discard}</Push></div>}><p>{t.creation.leave}</p></Window>
        </Page>
    )
}

const hasCluster = (snapshot: Snapshot): boolean => !!snapshot.cluster

/**
 * A new workload: the same five parts as in the editor, on a page of its own
 */
export function CreatePage() {
    const {t} = useWords()
    const asked: string | undefined = useQuery('ns')
    const namespaces: string[] = useNamespaces(false)
    const namespace: string = usualNamespace(asked, namespaces)
    const known: boolean = useSnapshot(hasCluster)
    if (!orders().manager) return <Page name={t.creation.title}><EmptyState icon={SearchX} title={t.pages.gone}><p>{t.pages.goneText}</p></EmptyState></Page>
    if (namespaces.length) return <Form namespace={namespace} namespaces={namespaces}/>
    return <Page name={t.creation.title}>{known ? <EmptyState icon={SearchX} title={t.change.readOnly}><p>{t.change.readOnlyText}</p></EmptyState> : <Waiting/>}</Page>
}
