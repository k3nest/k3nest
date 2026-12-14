'use client'

import {useCallback, useEffect, useMemo, useState, type ReactNode} from 'react'
import {ChevronLeft, SearchX} from 'lucide-react'
import type {Reason} from 'shared'
import type {KubeObject, WorkloadKind} from 'shared/health'
import {reasonOf} from '../api/http'
import {Changes} from '../change/Changes'
import {Conflict, keeperOf, type Keeper, type Target} from '../change/orders'
import {changesBetween, type Difference} from '../change/patch'
import {scalerOf} from '../change/scaler'
import type {ListState} from '../data/list'
import {orders, useList, useMay, useReachable} from '../data/store'
import {useWords, type Words} from '../i18n'
import {setQuery, useQuery} from '../lib/address'
import {cx} from '../lib/cx'
import {Link, useGo} from '../lib/Link'
import {EmptyState, Waiting} from '../overview/Empty'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {Tabs, type TabView} from '../parts/Tabs'
import {workloadHref} from '../shell/nav'
import {tell} from '../shell/notice'
import {Page} from '../shell/Page'
import {AdvancedPart} from './AdvancedPart'
import {BasicPart} from './BasicPart'
import {ContainersPart} from './ContainersPart'
import {draftFrom, problemsIn, restarts, stepsOf, templateIn, type Bundle, type Draft, type Part, type Problems, type SaveStep} from './model'
import {NetworkPart} from './NetworkPart'
import {sayer} from './parts'
import {StoragePart} from './StoragePart'
import s from './EditPage.module.css'

const PARTS: readonly Part[] = ['basic', 'containers', 'storage', 'advanced', 'network']

/**
 * How one step stands: what it comes to once it was tried, and what became of it
 */
interface Standing {
    step: SaveStep
    state: 'trying' | 'ready' | 'saving' | 'saved' | 'refused' | 'conflict' | 'left'
    all: Difference[]
    reason?: Reason
}

/**
 * Whether somebody chose this port. The one of a trial is taken back, and another one is given when it is saved
 */
const asksFor = (step: SaveStep, port: unknown): boolean => step.what === 'change' && !!step.to.spec?.ports?.some((each: { nodePort?: number }) => each.nodePort === port)

const countOf = (step: SaveStep): number => step.what === 'change' ? changesBetween(step.from, step.to).length : 1

/**
 * What saving comes to: each object with its changes, tried by Kubernetes before anything is written. There is no
 * transaction: the first refusal ends it, and what was saved stays
 */
function Review({target, steps, notes, onBack, onSaved, onAgain}: { target: Target, steps: SaveStep[], notes: string[], onBack: () => void, onSaved: () => void, onAgain: () => void }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const [all, setAll] = useState<Standing[]>(() => steps.map((step: SaveStep) => ({step, state: 'trying', all: []})))
    const run = useCallback(async (trial: boolean, stopped: () => boolean): Promise<boolean> => {
        let good: boolean = true
        for (const [i, step] of steps.entries()) {
            if (stopped()) return false
            const put = (next: Partial<Standing>): void => setAll((before: Standing[]) => before.map((each: Standing, n: number) => n === i ? {...each, ...next} : each))
            if (!trial) put({state: 'saving'})
            try {
                const differences: Difference[] = await orders().manager!.save(target, step, trial)
                if (stopped()) return false
                put(trial ? {state: 'ready', all: differences} : {state: 'saved'})
            } catch (error) {
                if (stopped()) return false
                put(error instanceof Conflict ? {state: 'conflict', all: [{path: '', from: error.seen, to: error.found}]} : {state: 'refused', reason: reasonOf(error)})
                good = false
                //All of them are tried, so that everything that is wrong is seen at once; nothing is written after a refusal
                if (trial) continue
                setAll((before: Standing[]) => before.map((each: Standing, n: number) => n > i ? {...each, state: 'left'} : each))
                return false
            }
        }
        return good
    }, [steps, target])
    useEffect(() => {
        let gone: boolean = false
        void run(true, () => gone)
        return () => {
            gone = true
        }
    }, [run])
    const is = (...states: Standing['state'][]): boolean => all.some(({state}: Standing) => states.includes(state))
    const written: boolean = is('saved')
    const bad: boolean = is('refused', 'conflict')
    const save = (): void => void run(false, () => false).then((good: boolean) => good && onSaved())
    const foot: ReactNode = written && bad || is('conflict') ? <Push look="main" onPress={onAgain}>{t.editor.reload}</Push>
        : <><Push isDisabled={is('saving')} onPress={onBack}>{t.editor.back}</Push><Push look="main" isDisabled={is('trying') || bad} isPending={is('saving')} onPress={save}>{t.editor.save}</Push></>
    return (
        <Window open onClose={() => is('saving') || (written ? onAgain() : onBack())} title={t.editor.review} width={760} foot={<div className={s.foot}>{foot}</div>}>
            <div className={s.review}>
                <p className={s.note} role="status">{is('trying') ? t.editor.checking : written && bad ? t.editor.partly : bad ? '' : t.editor.reviewText}</p>
                {notes.map((note: string) => <p key={note} className={s.warn}><StatusMark mark="warning" size={15} silent/>{note}</p>)}
                <ul>
                    {all.map(({step, state, all: places, reason}: Standing) => (
                        <li key={`${step.what}/${step.kind}/${step.name}`}>
                            <p className={s.step}><StatusMark mark={state === 'saved' ? 'ok' : state === 'refused' || state === 'conflict' ? 'failed' : state === 'trying' || state === 'saving' ? 'progress' : 'idle'} size={15} silent/><b>{t.editor.what[step.what]}</b> {step.kind} <code>{step.name}</code></p>
                            {state === 'conflict' ? <p className={s.wrong}>{t.editor.conflict}</p> : null}
                            {reason ? <p className={s.wrong}>{reasons.text(reason, words)}{reason.raw ? <small>{reason.raw}</small> : null}</p> : null}
                            {step.what === 'change' && places.length ? <Changes all={places.map((each: Difference) => step.kind === 'Service' && each.from === undefined && /\.nodePort$/.test(each.path) && !asksFor(step, each.to) ? {...each, to: t.editor.automatic} : each)}/> : null}
                            {step.what === 'create' ? <Changes all={changesBetween({}, step.object.spec ?? {}).map(({steps: way, to}) => ({path: ['spec', ...way].join('.'), to}))}/> : null}
                        </li>
                    ))}
                </ul>
            </div>
        </Window>
    )
}

function Editor({target, bundle, onAgain}: { target: Target, bundle: Bundle, onAgain: () => void }) {
    const words: Words = useWords()
    const {t} = words
    const go = useGo()
    const {namespace, kind, name} = target
    const given: string | undefined = useQuery('part')
    const part: Part = PARTS.find((each: Part) => each === given) ?? 'containers'
    const [before] = useState<Draft>(() => draftFrom(bundle, kind))
    const [draft, setDraft] = useState<Draft>(before)
    const [tried, setTried] = useState<boolean>(false)
    const [reviewing, setReviewing] = useState<SaveStep[]>()
    const reachable: boolean = useReachable('cluster')
    const scalers: ListState = useList(kind === 'Deployment' || kind === 'StatefulSet' ? {path: `/apis/autoscaling/v2/namespaces/${encodeURIComponent(namespace)}/horizontalpodautoscalers`} : undefined)
    const problems: Problems = useMemo(() => problemsIn(draft, before, bundle, kind), [draft, before, bundle, kind])
    const steps: SaveStep[] = useMemo(() => stepsOf(bundle, kind, draft, before), [draft, before, bundle, kind])
    const changed: number = steps.reduce((sum: number, step: SaveStep) => sum + countOf(step), 0)
    const faults: string[] = Object.keys(problems)
    const change = useCallback((next: Partial<Draft>) => setDraft((was: Draft) => ({...was, ...next})), [])
    const href: string = workloadHref(target)
    //What was typed is gone with the page
    useEffect(() => {
        if (!changed) return
        const ask = (event: BeforeUnloadEvent): void => event.preventDefault()
        addEventListener('beforeunload', ask)
        return () => removeEventListener('beforeunload', ask)
    }, [changed])
    const [leaving, setLeaving] = useState<boolean>(false)
    const leave = (): void => changed ? setLeaving(true) : go(href)
    const save = (): void => {
        setTried(true)
        if (faults.length) return setQuery({part: faults[0].split('|')[0]})
        if (steps.length) setReviewing(steps)
    }
    const says = sayer(problems, t.editor.problem, tried)
    const props = (which: Part) => ({draft, change, namespace, wrong: says(which)})
    const template: KubeObject = templateIn(bundle.workload, kind)
    const bodies: Record<Part, ReactNode> = {
        basic: <BasicPart {...props('basic')} kind={kind} bundle={bundle} scaled={!!scalerOf(scalers.items, target)}/>,
        containers: <ContainersPart {...props('containers')} problems={tried ? problems : Object.fromEntries(Object.entries(problems).filter(([, problem]) => problem !== 'required'))}/>,
        storage: <StoragePart {...props('storage')} workload={{name, kind}}/>,
        advanced: <AdvancedPart {...props('advanced')} kind={kind} template={template}/>,
        network: <NetworkPart {...props('network')} name={name} bundle={bundle}/>
    }
    //Nobody calls what runs by the clock
    const parts: readonly Part[] = kind === 'CronJob' && !before.services.length ? PARTS.filter((each: Part) => each !== 'network') : PARTS
    const tabs: TabView[] = parts.map((id: Part) => ({id, text: t.editor.parts[id], body: bodies[id], ...tried && faults.some((field: string) => field.startsWith(`${id}|`)) ? {bad: true as const} : {}}))
    const keeper: Keeper | undefined = keeperOf(bundle.workload)
    const anew: boolean = !!reviewing?.some((step: SaveStep) => restarts(step, kind))
    const notes: string[] = [
        ...anew ? [draft.advanced.strategy === 'Recreate' && kind === 'Deployment' ? t.editor.recreates : t.editor.restarts] : [],
        ...anew && bundle.workload.spec?.paused ? [t.change.paused] : [],
        ...keeper ? [t.change.keeper[keeper.by](keeper.name)] : []
    ]
    return (
        <Page back={<button type="button" className={cx('ctl', s.back)} onClick={leave}><ChevronLeft size={18} aria-hidden/>{name}</button>} name={t.editor.title(name)} title={null} actions={<><Push onPress={leave}>{t.editor.cancel}</Push><Push look="main" isDisabled={!changed || !reachable} onPress={save}>{t.editor.save}</Push></>}>
            <div className={s.page}>
                <header className={s.title}>
                    <h1>{t.editor.title(name)}</h1>
                    <p role="status" data-bad={tried && faults.length > 0 || undefined}>{tried && faults.length ? t.editor.wrong(faults.length) : changed ? t.editor.changed(changed) : t.editor.unchanged}</p>
                </header>
                <Tabs label={t.editor.title(name)} tabs={tabs} open={part} onOpen={(id: string) => setQuery({part: id === 'containers' ? undefined : id})}/>
            </div>
            {reviewing ? <Review target={target} steps={reviewing} notes={notes} onBack={() => setReviewing(undefined)} onAgain={onAgain} onSaved={() => {
                tell(t.editor.saved)
                //Nothing is left to ask for
                setDraft(before)
                go(href)
            }}/> : null}
            <Window open={leaving} onClose={() => setLeaving(false)} title={t.editor.title(name)} alert width={420} foot={<div className={s.foot}><Push onPress={() => setLeaving(false)}>{t.editor.back}</Push><Push look="danger" onPress={() => {
                setDraft(before)
                go(href)
            }}>{t.editor.discard}</Push></div>}><p>{t.editor.leave}</p></Window>
        </Page>
    )
}

const EDITABLE: ReadonlySet<string> = new Set<WorkloadKind>(['Deployment', 'StatefulSet', 'DaemonSet', 'CronJob'])

function Opening({target}: { target: Target }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const [bundle, setBundle] = useState<Bundle>()
    const [reason, setReason] = useState<Reason>()
    const [turn, setTurn] = useState<number>(0)
    const may: boolean | undefined = useMay(target.namespace)(target.namespace)
    useEffect(() => {
        let wanted: boolean = true
        setBundle(undefined)
        setReason(undefined)
        orders().manager?.open(target).then((found: Bundle) => wanted && setBundle(found), (error: unknown) => wanted && setReason(reasonOf(error)))
        return () => {
            wanted = false
        }
    }, [target, turn])
    const back: ReactNode = <Link href={workloadHref(target)} className={cx('ctl', s.back)}><ChevronLeft size={18} aria-hidden/>{target.name}</Link>
    if (may === false || !orders().manager) return <Page back={back} name={target.name} title={null}><EmptyState icon={SearchX} title={t.change.readOnly}><p>{t.change.readOnlyText}</p></EmptyState></Page>
    if (reason) return <Page back={back} name={target.name} title={null}><EmptyState icon={SearchX} title={t.workload.gone}><p>{reasons.text(reason, words)}</p></EmptyState></Page>
    if (!bundle) return <Page back={back} name={target.name} title={null}><Waiting/></Page>
    return <Editor key={turn} target={target} bundle={bundle} onAgain={() => setTurn(turn + 1)}/>
}

/**
 * The editor of a workload, a page of its own: what it is, its containers, its storage, how it runs and how it is reached
 */
export function EditPage() {
    const {t} = useWords()
    const namespace: string = useQuery('ns') ?? ''
    const kind: string = useQuery('kind') ?? ''
    const name: string = useQuery('name') ?? ''
    const target: Target = useMemo(() => ({namespace, kind: kind as WorkloadKind, name}), [namespace, kind, name])
    if (!namespace || !name || !EDITABLE.has(kind)) return <Page name={t.pages.gone}><EmptyState icon={SearchX} title={t.pages.gone}><p>{t.pages.goneText}</p></EmptyState></Page>
    return <Opening key={`${namespace}/${kind}/${name}`} target={target}/>
}
