'use client'

import {useEffect, useRef, useState, type ReactNode} from 'react'
import {Link} from '../lib/Link'
import {Radio, RadioGroup} from 'react-aria-components/RadioGroup'
import type {Reason} from 'shared'
import {DEFAULT_LAYER, type LayerSpec, type Layout, type NamespaceOverview, type WorkloadGroup, type WorkloadView} from 'shared/health'
import {reasonOf} from '../api/http'
import {orders, useKnown, useLayout} from '../data/store'
import {useWords, type Words} from '../i18n'
import {Age} from '../parts/Age'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {PodCells} from '../parts/PodCells'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {Stepper} from '../parts/Stepper'
import {nameOfLayer} from '../overview/layers'
import {serving} from '../overview/Tile'
import {workloadHref} from '../shell/nav'
import {asked, askFor, type Asked} from './asked'
import {Changes, said} from './Changes'
import {outcomeOf, podsOf, type Outcome} from './outcome'
import {RemoveWindow} from './RemoveWindow'
import {ScalerWindow} from './ScalerWindow'
import {changesOf, Conflict, type ImageChange, type Order, type Revision, type Subject} from './orders'
import type {Difference} from './patch'
import s from './ChangeWindow.module.css'

/**
 * So many replicas are a slip of the finger
 */
const MOST: number = 500

/**
 * The changes that have this window: the others have one of their own
 */
type Change = Exclude<Asked['what'], 'autoscale' | 'remove'>

type Draft = { order: Order | undefined, go: string, look?: 'danger' }

/**
 * What the person fills in, for each kind of change
 */
function Form({what, version: wanted, subject, kind, namespace, onDraft}: { what: Change, version: number | undefined, subject: Subject, kind: string, namespace: string, onDraft: (draft: Draft) => void }) {
    const words: Words = useWords()
    const {t} = words
    const layout: Layout = useLayout(namespace)
    const known: string[] = layout.layers.map(({id}: LayerSpec) => id).filter((id: string) => id !== DEFAULT_LAYER)
    //One that only the label knows can be kept
    const layers: string[] = subject.layer && !known.includes(subject.layer) ? [...known, subject.layer] : known
    const [count, setCount] = useState<number>(what === 'start' ? subject.before : subject.replicas)
    const [images, setImages] = useState<Record<string, string>>({})
    const older: Revision[] = subject.revisions?.slice(1) ?? []
    const [version, setVersion] = useState<string>(String((older.find(({number}: Revision) => number === wanted) ?? older[0])?.number ?? ''))
    const [layer, setLayer] = useState<string>(subject.layer ?? '')
    const changed: ImageChange[] = subject.containers.flatMap(({name, image, init}) => {
        const next: string = (images[`${init}/${name}`] ?? image).trim()
        return next && next !== image ? [{container: name, init, from: image, to: next}] : []
    })
    const chosen: Revision | undefined = older.find(({number}: Revision) => String(number) === version)
    const differ: Difference[] = chosen ? changesOf(subject.template, chosen.template) : []
    const draft = (): Draft => {
        switch (what) {
            case 'restart': return {order: {what}, go: t.change.goRestart}
            case 'start': return {order: count > 0 ? {what: 'scale', from: subject.replicas, to: count} : undefined, go: t.change.goStart(count)}
            case 'scale': return {order: count === subject.replicas ? undefined : {what, from: subject.replicas, to: count}, go: count ? t.change.goScale(count) : t.change.goStop, ...count || !subject.replicas ? {} : {look: 'danger'}}
            case 'image': return {order: changed.length ? {what, images: changed} : undefined, go: t.change.goImage}
            case 'rollBack': return {order: chosen && differ.length ? {what, from: subject.template, to: chosen} : undefined, go: chosen ? t.change.goRollBack(chosen.number) : t.action.rollback}
            case 'pause': return {order: subject.paused ? undefined : {what: 'pause', to: true}, go: t.change.goPause}
            case 'resume': return {order: subject.paused ? {what: 'pause', to: false} : undefined, go: t.change.goResume}
            case 'layer': return {order: layer === (subject.layer ?? '') ? undefined : {what, to: layer || undefined}, go: t.change.goLayer}
        }
    }
    const now: string = JSON.stringify([count, images, version, layer])
    useEffect(() => onDraft(draft()), [now, t]) // eslint-disable-line react-hooks/exhaustive-deps
    switch (what) {
        case 'pause':
        case 'resume':
            return <p className={s.text}>{what === 'pause' ? t.change.pauseText : t.change.resumeText}</p>
        case 'restart':
            return <p className={s.text}>{kind === 'DaemonSet' ? t.change.restartNodes : t.change.restartText}{kind !== 'DaemonSet' && subject.replicas === 1 ? <b>{t.change.restartOne}</b> : null}</p>
        case 'scale':
        case 'start':
            return (
                <>
                    <div className={s.scale}><Stepper label={t.change.replicas} value={count} onChange={setCount} min={0} max={MOST}/><span className="num">{t.change.now(subject.replicas)}</span></div>
                    {count === 0 && subject.replicas ? <p className={s.warn}><StatusMark mark="warning" size={15} silent/>{t.change.toZero(subject.replicas)}</p> : null}
                </>
            )
        case 'image':
            return (
                <>
                    {subject.containers.map(({name, image, init}, i: number) => (
                        <Field key={`${init}/${name}`} label={t.change.imageOf(name)} code autoFocus={!i} value={images[`${init}/${name}`] ?? image} onChange={(next: string) => setImages((before: Record<string, string>) => ({...before, [`${init}/${name}`]: next}))}
                            note={[init ? t.change.init : '', (images[`${init}/${name}`] ?? image).trim() === image ? '' : `${t.change.present}: ${image}`].filter(Boolean).join(' · ')} onFocus={(event) => toTag(event.target as HTMLInputElement)}/>
                    ))}
                    <p className={s.text}>{t.change.imageText}</p>
                </>
            )
        case 'rollBack':
            if (!older.length) return <p className={s.text}>{t.change.noVersions}</p>
            return (
                <>
                    <RadioGroup className={s.choices} aria-label={t.change.versions} value={version} onChange={setVersion}>
                        {subject.revisions!.map(({number, at, images: used, cause}: Revision, i: number) => (
                            <Radio key={number} value={String(number)} isDisabled={!i} className={s.choice}>
                                <i aria-hidden/>
                                <span><b className="num">{t.change.version(number)}</b>{i ? at ? <Age at={at} form="ago"/> : null : <em>{t.change.present}</em>}<small className="mono">{used.map(tagIn).join(', ')}</small>{cause ? <small>{cause}</small> : null}</span>
                            </Radio>
                        ))}
                    </RadioGroup>
                    {differ.length ? <><p className={s.text}>{t.change.rollBackText}</p><Changes all={differ}/></> : <p className={s.text}>{t.change.same}</p>}
                </>
            )
        case 'layer':
            return (
                <>
                    <RadioGroup className={s.choices} data-even aria-label={t.grouping.layer} value={layer} onChange={setLayer}>
                        {[...layers, ''].map((each: string) => <Radio key={each} value={each} className={s.choice}><i aria-hidden/><span><b>{nameOfLayer(each || DEFAULT_LAYER, layout.layers, t)}</b></span></Radio>)}
                    </RadioGroup>
                    <p className={s.text}>{t.change.layerText}</p>
                </>
            )
    }
}

const workloadOf = (overview: NamespaceOverview | undefined | null, {kind, name}: Asked['target']): WorkloadView | undefined =>
    overview?.groups.flatMap((group: WorkloadGroup) => group.workloads).find((each: WorkloadView) => each.name === name && each.kind === kind)

const tagIn = (image: string): string => /[^/]+$/.exec(image)?.[0] ?? image

/**
 * Mostly only the tag changes
 */
function toTag(field: HTMLInputElement): void {
    const tag: RegExpExecArray | null = /:([^:/@]+)$/.exec(field.value)
    if (tag) field.setSelectionRange(tag.index + 1, field.value.length)
}

/**
 * What became of it: the workload as it is, until it has settled
 */
function After({asked: {target, what}, before}: { asked: Asked, before: ReadonlySet<string> }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const overview: NamespaceOverview | undefined | null = useKnown(target.namespace)
    const one: WorkloadView | undefined = workloadOf(overview, target)
    const [waited, setWaited] = useState<boolean>(false)
    useEffect(() => {
        const timer = setTimeout(() => setWaited(true), 2500)
        return () => clearTimeout(timer)
    }, [])
    const {state, reason} = one ? outcomeOf(what, before, one, waited) : {state: 'going'} as Outcome
    const bad: boolean = state === 'failed' || state === 'warning'
    const why: Reason | undefined = reason ?? (state === 'done' && one?.mark !== 'ok' ? one?.reason : undefined)
    return (
        <div className={s.after} role="status">
            <p><StatusMark mark={state === 'going' ? 'progress' : state === 'done' ? 'ok' : state} size={20} silent/><b>{bad ? t.change.failed : state === 'done' ? t.change.done : t.change.sent}</b></p>
            {one ? <p className={s.state}><PodCells workload={one} large/><span>{[why ? reasons.text(why, words) : '', serving(one, words)].filter(Boolean).join(' · ')}</span></p> : null}
            {state === 'going' ? <p className={s.text}>{t.change.background}</p> : null}
            {bad ? <p className={s.ways}><Link href={`${workloadHref(one!)}&tab=logs`} onClick={() => asked.set(undefined)}>{t.action.logs}</Link>{what === 'image' ? <Push small onPress={() => askFor('rollBack', target)}>{t.action.rollback}</Push> : null}</p> : null}
        </div>
    )
}

type Step = { at: 'form' } | { at: 'busy' } | { at: 'surplus', all: Difference[] } | { at: 'conflict', conflict: Conflict } | { at: 'after', before: ReadonlySet<string> }

/**
 * One change of one workload: what it will do, then what became of it
 */
function Asking({asked: one, what, onClose}: { asked: Asked, what: Change, onClose: () => void }) {
    const words: Words = useWords()
    const {t} = words
    const {target} = one
    const overview: NamespaceOverview | undefined | null = useKnown(target.namespace)
    const [subject, setSubject] = useState<Subject>()
    const [reason, setReason] = useState<Reason>()
    const [draft, setDraft] = useState<Draft>()
    const [step, setStep] = useState<Step>({at: 'form'})
    const [turn, setTurn] = useState<number>(0)
    const there = useRef<boolean>(true)
    useEffect(() => {
        there.current = true
        return () => {
            there.current = false
        }
    }, [])
    useEffect(() => {
        let wanted: boolean = true
        orders().look(target, what === 'rollBack' ? 'revisions' : what === 'scale' || what === 'start' ? 'scale' : undefined).then((found: Subject) => wanted && setSubject(found), (error: unknown) => wanted && setReason(reasonOf(error)))
        return () => {
            wanted = false
        }
    }, [target, what, turn])
    const go = (accepted: boolean): void => {
        if (!draft?.order) return
        //What was wrong with these is not the fault of the change
        const before: ReadonlySet<string> = podsOf(workloadOf(overview, target))
        setStep({at: 'busy'})
        setReason(undefined)
        orders().change(target, draft.order, accepted).then((surplus: Difference[] | undefined) => {
            if (!there.current) return
            if (surplus) setStep({at: 'surplus', all: surplus})
            else if (what === 'layer' || what === 'pause') onClose()
            else setStep({at: 'after', before: before})
        }, (error: unknown) => {
            if (!there.current) return
            if (error instanceof Conflict) return setStep({at: 'conflict', conflict: error})
            setReason(reasonOf(error))
            setStep({at: 'form'})
        })
    }
    const again = (): void => {
        setSubject(undefined)
        setDraft(undefined)
        setReason(undefined)
        setStep({at: 'form'})
        setTurn(turn + 1)
    }
    const foot = (): ReactNode => {
        if (step.at === 'after') return <div className={s.foot}><Push look="main" onPress={onClose}>{t.action.close}</Push></div>
        if (step.at === 'conflict') return <div className={s.foot}><Push onPress={onClose}>{t.action.cancel}</Push><Push look="main" onPress={again}>{t.change.again}</Push></div>
        return (
            <div className={s.foot}>
                <Push onPress={onClose}>{t.action.cancel}</Push>
                {step.at === 'surplus' ? <Push look="main" onPress={() => go(true)}>{t.change.anyway}</Push>
                    : <Push look={draft?.look ?? 'main'} isDisabled={!draft?.order} isPending={step.at === 'busy'} onPress={() => go(false)}>{draft?.go ?? t.change[what](target.name)}</Push>}
            </div>
        )
    }
    const notes: string[] = subject && step.at !== 'after' ? [
        ...subject.paused && what !== 'scale' && what !== 'start' && what !== 'layer' && what !== 'resume' ? [t.change.paused] : [],
        ...subject.keeper && what !== 'restart' ? [t.change.keeper[subject.keeper.by](subject.keeper.name)] : []
    ] : []
    return (
        <Window open onClose={onClose} title={t.change[what](target.name)} width={what === 'layer' || what === 'restart' || what === 'pause' || what === 'resume' ? 440 : 540} foot={foot()}>
            <div className={s.body}>
                {step.at === 'after' ? <After asked={one} before={step.before}/> : step.at === 'conflict' ? (
                    <>
                        <p className={s.warn}><StatusMark mark="warning" size={15} silent/>{t.change.conflict}</p>
                        {typeof step.conflict.seen === 'object' ? <Changes all={changesOf(step.conflict.seen as Subject['template'], step.conflict.found as Subject['template'])}/>
                            : <dl className={s.both}><dt>{t.change.seen}</dt><dd><code>{said(step.conflict.seen, words)}</code></dd><dt>{t.change.found}</dt><dd><code>{said(step.conflict.found, words)}</code></dd></dl>}
                    </>
                ) : !subject ? reason ? null : <p className={s.text} role="status">{t.change.reading}</p> : (
                    <>
                        {step.at === 'surplus' ? <><p className={s.warn}><StatusMark mark="warning" size={15} silent/>{t.change.surplus}</p><Changes all={step.all}/></> : <Form key={turn} what={what} version={one.version} subject={subject} kind={target.kind} namespace={target.namespace} onDraft={setDraft}/>}
                        {notes.map((note: string) => <p key={note} className={s.warn}><StatusMark mark="warning" size={15} silent/>{note}</p>)}
                    </>
                )}
                {reason ? <div className={s.refused} role="alert"><StatusMark mark="failed" size={15} silent/><p>{words.reasons.text(reason, words)}{reason.raw ? <small>{reason.raw}</small> : null}</p></div> : null}
            </div>
        </Window>
    )
}

export default function ChangeWindow() {
    const one: Asked | undefined = asked.use()
    if (!one) return null
    const {what, target} = one
    const key: string = `${what}/${target.namespace}/${target.kind}/${target.name}`
    const close = (): void => asked.set(undefined)
    if (what === 'autoscale') return <ScalerWindow key={key} target={target} onClose={close}/>
    return what === 'remove' ? <RemoveWindow key={key} target={target} onClose={close}/> : <Asking key={key} asked={one} what={what} onClose={close}/>
}
