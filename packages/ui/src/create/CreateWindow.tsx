'use client'

import {lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {ChevronRight} from 'lucide-react'
import type {Reason} from 'shared'
import type {ClusterOverview, KubeObject, Mark, NamespaceOverview, NamespaceSummary, WorkloadGroup, WorkloadKind, WorkloadView} from 'shared/health'
import {reasonOf} from '../api/http'
import {outcomeOf, type Outcome} from '../change/outcome'
import {keyOfKind} from '../data/kinds'
import type {Creator, Snapshot, Trial} from '../data/model'
import {orders, useMay, useNamespace, useSnapshot} from '../data/store'
import {useWords, type Words} from '../i18n'
import {Link, useGo} from '../lib/Link'
import {serving} from '../overview/Tile'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {PodCells} from '../parts/PodCells'
import {Push} from '../parts/Push'
import {Select} from '../parts/Select'
import {StatusMark} from '../parts/StatusMark'
import {objectHref, overviewHref, workloadHref} from '../shell/nav'
import {AppForm} from './AppForm'
import {namespaceObject, NAMESPACE, newApp, objectsOf, problemsOf, type AppDraft, type Problem} from './app'
import {creating, drafts, type Creating} from './creating'
import {pieceFrom, piecesOf, type Fault, type Piece} from './pieces'
import s from './CreateWindow.module.css'

//The editor is large, and a form does without it
const YamlEditor = lazy(() => import('./YamlEditor').then(({YamlEditor: all}) => ({default: all})))
const YamlView = lazy(() => import('../lists/YamlView'))

const WORKLOADS: ReadonlySet<string> = new Set<WorkloadKind>(['Deployment', 'StatefulSet', 'DaemonSet', 'CronJob', 'Job'])

/**
 * In the list of the namespaces: a new one. No namespace can have this name
 */
const NEW: string = '+'

type Step = { at: 'fill' } | { at: 'trying' } | { at: 'review', trials: Trial[] } | { at: 'making', trials: Trial[], busy: number } | { at: 'after', trials: Trial[] }

const bad = ({state}: Trial): boolean => state === 'refused' || state === 'unknown'
const open = ({state}: Trial): boolean => state === 'new' || state === 'later'

function hrefOfMade({piece, kind, namespace}: Trial): string | undefined {
    if (piece.kind === 'Namespace') return overviewHref(piece.name)
    if (WORKLOADS.has(piece.kind) && namespace) return workloadHref({namespace, kind: piece.kind as WorkloadKind, name: piece.name})
    return kind && objectHref(keyOfKind(kind), namespace, piece.name)
}

/**
 * One object: what will become of it, or what became of it
 */
function Line({trial, busy, over, strict, preview}: { trial: Trial, busy?: boolean, over?: boolean, strict: boolean, preview: boolean }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const [shown, setShown] = useState<boolean>(false)
    const {piece, namespace, state, reason} = trial
    const taken: boolean = strict && state === 'exists'
    const mark: Mark = busy ? 'progress' : state === 'made' ? 'ok' : bad(trial) || taken ? 'failed' : 'idle'
    const href: string | undefined = state === 'made' || state === 'exists' ? hrefOfMade(trial) : undefined
    const said: string = busy ? t.create.making : over && open(trial) ? t.create.notMade : state === 'unknown' ? t.create.unknownKind(`${piece.apiVersion} ${piece.kind}`) : taken ? t.create.taken
        : state === 'refused' ? !reason ? '' : reason.code === 'K8S_NotFound' && namespace ? t.empty.noNamespace(namespace) : reasons.text(reason, words) : t.create.state[state]
    return (
        <li className={s.line} data-state={mark}>
            <StatusMark mark={mark} size={16} silent/>
            <div>
                <p className={s.what}><span>{piece.kind}</span>{href ? <Link href={href} onClick={() => creating.set(undefined)}>{piece.name}</Link> : <b>{piece.name}</b>}{namespace ? <small>{namespace}</small> : null}</p>
                <p className={s.said}>{said}</p>
                {bad(trial) && reason?.raw ? <p className={s.raw}>{reason.raw}</p> : null}
                {preview ? <button type="button" className={s.show} aria-expanded={shown} onClick={() => setShown(!shown)}><ChevronRight size={14} strokeWidth={2} aria-hidden/>YAML</button> : null}
                {preview && shown ? <Suspense><YamlView object={piece.object} name={piece.name}/></Suspense> : null}
            </div>
        </li>
    )
}

/**
 * How the new application does, until it has settled
 */
function Became({namespace, name}: { namespace: string, name: string }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const overview: NamespaceOverview | undefined | null = useNamespace(namespace)
    const one: WorkloadView | undefined = overview?.groups.flatMap((group: WorkloadGroup) => group.workloads).find((each: WorkloadView) => each.kind === 'Deployment' && each.name === name)
    const [waited, setWaited] = useState<boolean>(false)
    useEffect(() => {
        const timer = setTimeout(() => setWaited(true), 2500)
        return () => clearTimeout(timer)
    }, [])
    const {state, reason}: Outcome = one ? outcomeOf('start', new Set(), one, waited) : {state: 'going'}
    const href: string = workloadHref({namespace, kind: 'Deployment', name})
    const wrong: boolean = state === 'failed' || state === 'warning'
    return (
        <div className={s.became} role="status">
            <p><StatusMark mark={state === 'going' ? 'progress' : state === 'done' ? 'ok' : state} size={20} silent/><b>{wrong ? t.create.unhealthy : state === 'done' ? t.create.running : t.create.starting}</b></p>
            {one ? <p className={s.pods}><PodCells workload={one} large/><span>{[reason ? reasons.text(reason, words) : '', serving(one, words)].filter(Boolean).join(' · ')}</span></p> : null}
            <p className={s.ways}><Link href={href} onClick={() => creating.set(undefined)}>{t.action.open}</Link>{wrong ? <Link href={`${href}&tab=events`} onClick={() => creating.set(undefined)}>{t.action.events}</Link> : null}</p>
        </div>
    )
}

const clusterOf = (snapshot: Snapshot): ClusterOverview | undefined => snapshot.cluster
const isAdministrator = (snapshot: Snapshot): boolean => snapshot.person?.role === 'administrator'

/**
 * The namespaces in which this person may make something. Those of Kubernetes itself only on request
 */
function useNamespaces(system: boolean): string[] {
    const cluster: ClusterOverview | undefined = useSnapshot(clusterOf)
    const names: string[] = useMemo(() => (cluster?.namespaces ?? []).filter((one: NamespaceSummary) => system || !one.system).map((one: NamespaceSummary) => one.name), [cluster, system])
    const may = useMay(...names)
    return names.filter((name: string) => may(name) !== false)
}

function Making({asked, creator, onClose}: { asked: Creating, creator: Creator, onClose: () => void }) {
    const words: Words = useWords()
    const {t} = words
    const go = useGo()
    const {what} = asked
    const administrator: boolean = useSnapshot(isAdministrator)
    const namespaces: string[] = useNamespaces(what === 'yaml' && administrator)
    const here: string = asked.namespace && namespaces.includes(asked.namespace) ? asked.namespace : namespaces.includes('default') ? 'default' : namespaces[0] ?? ''
    const [app, setApp] = useState<AppDraft>(() => drafts.app ?? newApp(asked.namespace ?? ''))
    const [yaml, setYaml] = useState<string>(() => drafts.yaml ?? '')
    const [target, setTarget] = useState<string>(asked.namespace ?? '')
    const [fresh, setFresh] = useState<string>('')
    const [pressed, setPressed] = useState<boolean>(false)
    const [faults, setFaults] = useState<Fault[]>([])
    const [reason, setReason] = useState<Reason>()
    const [refused, setRefused] = useState<Trial>()
    const [step, setStep] = useState<Step>({at: 'fill'})
    const there = useRef<boolean>(true)
    useEffect(() => {
        there.current = true
        return () => {
            there.current = false
        }
    }, [])
    const chosen: string = target === NEW ? NEW : namespaces.includes(target) ? target : here
    const namespace: string = what === 'namespace' || chosen === NEW ? fresh.trim() : chosen
    const draft: AppDraft = {...app, namespace}
    const problems: Record<string, Problem> = what === 'app' ? problemsOf(draft) : what === 'namespace' ? NAMESPACE.test(fresh.trim()) ? {} : {namespace: fresh.trim() ? 'name' : 'required'} : {}
    const step1 = (next: Step): void => {
        if (there.current) setStep(next)
    }

    /**
     * Make what can still be made, one after the other. The first refusal ends it: what comes after may need it. It goes on when
     * the window is closed
     */
    const make = async (trials: Trial[]): Promise<Trial[]> => {
        let all: Trial[] = trials
        for (const [i, trial] of trials.entries()) {
            if (trial.state === 'made' || trial.state === 'exists') continue
            step1({at: 'making', trials: all, busy: i})
            const made: Trial = await creator.make(trial)
            all = all.with(i, made)
            if (bad(made) || what !== 'yaml' && made.state === 'exists') break
        }
        if (!all.some((trial: Trial) => bad(trial) || open(trial))) delete drafts[what === 'yaml' ? 'yaml' : 'app']
        step1({at: 'after', trials: all})
        return all
    }
    const attempt = (pieces: Piece[]): void => {
        setReason(undefined)
        setStep({at: 'trying'})
        creator.attempt(pieces, namespace).then((trials: Trial[]) => step1({at: 'review', trials}), (error: unknown) => {
            if (!there.current) return
            setReason(reasonOf(error))
            setStep({at: 'fill'})
        })
    }
    const next = (): void => {
        setPressed(true)
        if (what === 'yaml') {
            const found = piecesOf(yaml)
            setFaults(found.faults)
            if (!found.faults.length) attempt(found.pieces)
            return
        }
        if (Object.keys(problems).length) return
        if (what === 'namespace') {
            const piece: Piece = pieceFrom(namespaceObject(namespace))
            return void make([{piece, kind: {group: '', version: 'v1', resource: 'namespaces', kind: 'Namespace', namespaced: false}, state: 'new'}]).then(([trial]: Trial[]) => {
                if (!there.current) return
                if (trial.state !== 'made') {
                    //The name can be changed at once
                    setRefused(trial)
                    return setStep({at: 'fill'})
                }
                onClose()
                go(overviewHref(namespace))
            })
        }
        const objects: KubeObject[] = [...chosen === NEW ? [namespaceObject(namespace)] : [], ...objectsOf(draft)]
        attempt(objects.map(pieceFrom))
    }
    const trials: Trial[] = 'trials' in step ? step.trials : []
    const strict: boolean = what !== 'yaml'
    const count: number = trials.filter(open).length
    const stuck: boolean = trials.some((trial: Trial) => bad(trial) || strict && trial.state === 'exists')
    const left: boolean = step.at === 'after' && trials.some((trial: Trial) => bad(trial) || open(trial))
    const foot = (): ReactNode => {
        switch (step.at) {
            case 'fill':
            case 'trying':
                return <><Push onPress={onClose}>{t.action.cancel}</Push><Push look="main" isPending={step.at === 'trying'} onPress={next}>{step.at === 'trying' ? t.create.checking : what === 'namespace' ? t.create.go : t.create.next}</Push></>
            case 'review':
                return <><Push onPress={() => setStep({at: 'fill'})}>{t.create.back}</Push>{count || stuck ? <Push look="main" isDisabled={stuck} onPress={() => void make(trials)}>{count ? t.create.goAll(count) : t.create.go}</Push> : <Push look="main" onPress={onClose}>{t.action.close}</Push>}</>
            case 'making':
                return <Push look="main" isPending>{t.create.making}</Push>
            case 'after':
                return <>{left ? <Push onPress={() => setStep({at: 'fill'})}>{t.create.back}</Push> : null}{left ? <Push onPress={() => void make(trials)}>{t.create.again}</Push> : null}<Push look="main" onPress={onClose}>{t.action.close}</Push></>
        }
    }
    const picker: ReactNode = (
        <div className={s.form}>
            <Select label={what === 'yaml' ? t.create.defaultNamespace : t.namespaces.title} value={chosen} onChange={setTarget} note={what === 'yaml' ? t.create.defaultNamespaceNote : undefined}
                options={[...namespaces.map((name: string) => ({id: name, text: name})), ...administrator && what === 'app' ? [{id: NEW, text: t.create.newNamespace}] : []]}/>
            {chosen === NEW ? <Field label={t.create.namespaceName} code value={fresh} onChange={setFresh} autoComplete="off" wrong={problems.namespace && (pressed || problems.namespace !== 'required' && fresh.length > 2) ? t.create.problem[problems.namespace] : undefined}/> : null}
        </div>
    )
    const filling: boolean = step.at === 'fill' || step.at === 'trying' || what === 'namespace'
    const deployed: Trial | undefined = what === 'app' && step.at === 'after' ? trials.find(({piece, state}: Trial) => piece.kind === 'Deployment' && state === 'made') : undefined
    return (
        <Window open onClose={onClose} title={t.create.title[what]} width={what === 'yaml' ? 820 : what === 'namespace' ? 440 : 640} tall={what !== 'namespace'} foot={<div className={s.foot}>{foot()}</div>}>
            {/* Enter in a field goes on, as in any form */}
            <form className={s.body} noValidate onSubmit={(event) => {
                event.preventDefault()
                if (step.at === 'fill') next()
            }}>
                <button type="submit" hidden aria-hidden tabIndex={-1}/>
                {filling ? (
                    <div className={s.fill} inert={step.at === 'trying' || step.at === 'making'}>
                        {what === 'app' ? <AppForm draft={draft} all={pressed} problems={problems} namespaces={picker} onChange={(changed: AppDraft) => {
                            setApp(changed)
                            drafts.app = changed
                        }}/> : what === 'yaml' ? (
                            <>
                                {picker}
                                <Suspense fallback={<div className={s.editor}/>}><YamlEditor value={yaml} label={t.create.title.yaml} onChange={(text: string) => {
                                    setYaml(text)
                                    drafts.yaml = text
                                    if (faults.length) setFaults([])
                                }}/></Suspense>
                                {faults.length ? <ul className={s.faults} role="alert">{faults.slice(0, 5).map(({line, what: fault, text}: Fault, i: number) => <li key={i}><StatusMark mark="failed" size={14} silent/><span>{line ? t.create.line(line) : ''}{t.create.fault[fault]}{text && fault === 'syntax' ? <small>{text}</small> : null}</span></li>)}</ul> : null}
                            </>
                        ) : <Field label={t.create.namespaceName} code autoFocus autoComplete="off" value={fresh} onChange={(text: string) => {
                            setFresh(text)
                            setPressed(false)
                            setRefused(undefined)
                        }} wrong={pressed && problems.namespace ? t.create.problem[problems.namespace] : refused ? refused.state === 'exists' ? t.create.taken : refused.reason && words.reasons.text(refused.reason, words) : undefined}/>}
                    </div>
                ) : (
                    <>
                        {deployed ? <Became namespace={deployed.namespace!} name={deployed.piece.name}/> : null}
                        {step.at === 'review' ? <p className={s.text}>{stuck ? t.create.stuck : count ? t.create.reviewed : t.create.nothingNew}</p> : left ? <p className={s.text}>{t.create.partly}</p> : null}
                        <ul className={s.lines}>{trials.map((trial: Trial, i: number) => <Line key={`${i}/${trial.piece.name}`} trial={trial} busy={step.at === 'making' && step.busy === i} over={step.at === 'after'} strict={strict} preview={what === 'app' && step.at === 'review'}/>)}</ul>
                    </>
                )}
                {reason ? <div className={s.refused} role="alert"><StatusMark mark="failed" size={15} silent/><p>{words.reasons.text(reason, words)}{reason.raw ? <small>{reason.raw}</small> : null}</p></div> : null}
            </form>
        </Window>
    )
}

export default function CreateWindow() {
    const asked: Creating | undefined = creating.use()
    const {creator} = orders()
    return asked && creator ? <Making key={asked.what} asked={asked} creator={creator} onClose={() => creating.set(undefined)}/> : null
}
