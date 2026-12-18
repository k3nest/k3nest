'use client'

import {lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode} from 'react'
import type {Reason} from 'shared'
import {reasonOf} from '../api/http'
import {Changes} from '../change/Changes'
import {Conflict} from '../change/orders'
import {changesBetween, type Difference} from '../change/patch'
import {orders} from '../data/store'
import {useWords, type Words} from '../i18n'
import {Fold} from '../parts/Fold'
import {Window} from '../parts/Float'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import type {SaveStep} from './model'
import s from './EditPage.module.css'

const YamlView = lazy(() => import('../lists/YamlView'))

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

/**
 * What saving comes to: each object with its changes, tried by Kubernetes before anything is written. There is no
 * transaction: the first refusal ends it, and what was saved stays
 * @param main the kind that all of it is about
 * @param fresh everything is made anew: what was made already is not made again when the rest is tried once more
 */
export function Review({namespace, main, steps, notes, onBack, onSaved, onAgain, fresh}: {
    namespace: string
    main: string
    steps: SaveStep[]
    notes: string[]
    onBack: () => void
    onSaved: () => void
    onAgain: () => void
    fresh?: { onMade: (step: SaveStep) => void, onOpen: () => void }
}) {
    const words: Words = useWords()
    const {t, reasons} = words
    const [all, setAll] = useState<Standing[]>(() => steps.map((step: SaveStep) => ({step, state: 'trying', all: []})))
    const done = useRef<Set<SaveStep>>(new Set())
    const onMade = useRef(fresh?.onMade)
    onMade.current = fresh?.onMade
    const run = useCallback(async (trial: boolean, stopped: () => boolean): Promise<boolean> => {
        let good: boolean = true
        for (const [i, step] of steps.entries()) {
            if (stopped()) return false
            if (done.current.has(step)) continue
            const put = (next: Partial<Standing>): void => setAll((before: Standing[]) => before.map((each: Standing, n: number) => n === i ? {...each, ...next} : each))
            if (!trial) put({state: 'saving'})
            try {
                const differences: Difference[] = await orders().manager!.save(namespace, step, trial)
                if (!trial) {
                    done.current.add(step)
                    onMade.current?.(step)
                }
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
    }, [steps, namespace])
    useEffect(() => {
        let gone: boolean = false
        void run(true, () => gone)
        return () => {
            gone = true
        }
    }, [run])
    //The Middleware of Traefik is in the namespace of Traefik
    const elsewhere = (step: SaveStep): string | undefined => {
        const at: string | undefined = (step.what === 'change' ? step.from : step.object).metadata.namespace
        return at && at !== namespace ? at : undefined
    }
    const is = (...states: Standing['state'][]): boolean => all.some(({state}: Standing) => states.includes(state))
    const written: boolean = is('saved')
    const bad: boolean = is('refused', 'conflict')
    const save = (): void => void run(false, () => false).then((good: boolean) => good && onSaved())
    const opens: boolean = !!fresh && all.some(({step, state}: Standing) => state === 'saved' && step.kind === main)
    const foot: ReactNode = fresh && written && bad ? <><Push onPress={onBack}>{t.editor.back}</Push>{opens ? <Push onPress={fresh.onOpen}>{t.creation.open}</Push> : null}<Push look="main" onPress={save}>{t.create.again}</Push></>
        : written && bad || is('conflict') ? <Push look="main" onPress={onAgain}>{t.editor.reload}</Push>
        : <><Push isDisabled={is('saving')} onPress={onBack}>{t.editor.back}</Push><Push look="main" isDisabled={is('trying') || bad} isPending={is('saving')} onPress={save}>{fresh ? t.create.go : t.editor.save}</Push></>
    return (
        <Window open firm={is('saving')} onClose={() => is('saving') || (written && !fresh ? onAgain() : onBack())} title={fresh ? t.creation.review : t.editor.review} width={760} foot={<div className={s.foot}>{foot}</div>}>
            <div className={s.review}>
                <p className={s.note} role="status">{is('trying') ? t.editor.checking : written && bad ? fresh ? t.create.partly : t.editor.partly : bad ? fresh ? t.create.stuck : '' : fresh ? t.create.reviewed : t.editor.reviewText}</p>
                {notes.map((note: string) => <p key={note} className={s.warn}><StatusMark mark="warning" size={15} silent/>{note}</p>)}
                <ul>
                    {all.map(({step, state, all: places, reason}: Standing) => (
                        <li key={`${step.what}/${step.kind}/${step.name}`}>
                            <p className={s.step}><StatusMark mark={state === 'saved' ? 'ok' : state === 'refused' || state === 'conflict' ? 'failed' : state === 'trying' || state === 'saving' ? 'progress' : 'idle'} size={15} silent/><b>{t.editor.what[step.what]}</b> {step.kind} <code>{elsewhere(step) ? `${elsewhere(step)}/` : ''}{step.name}</code></p>
                            {state === 'conflict' ? <p className={s.wrong}>{t.editor.conflict}</p> : null}
                            {reason ? <p className={s.wrong}>{reasons.text(reason, words)}{reason.raw ? <small>{reason.raw}</small> : null}</p> : null}
                            {step.what === 'change' && places.length ? <Changes all={places.map((each: Difference) => step.kind === 'Service' && each.from === undefined && /\.nodePort$/.test(each.path) && !asksFor(step, each.to) ? {...each, to: t.editor.automatic} : each)}/> : null}
                            {step.what === 'create' && fresh ? <Fold title="YAML" quiet><Suspense><YamlView object={step.object} name={step.name}/></Suspense></Fold> : null}
                            {step.what === 'create' && !fresh ? <Changes all={changesBetween({}, step.object.spec ?? {}).map(({steps: way, to}) => ({path: ['spec', ...way].join('.'), to}))}/> : null}
                        </li>
                    ))}
                </ul>
            </div>
        </Window>
    )
}
