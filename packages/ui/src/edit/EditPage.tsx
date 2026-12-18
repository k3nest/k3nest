'use client'

import {useCallback, useEffect, useMemo, useState, type ReactNode} from 'react'
import {ChevronLeft, SearchX} from 'lucide-react'
import type {Reason} from 'shared'
import type {WorkloadKind} from 'shared/health'
import {reasonOf} from '../api/http'
import {keeperOf, type Keeper, type Target} from '../change/orders'
import {changesBetween} from '../change/patch'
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
import {workloadHref} from '../shell/nav'
import {tell} from '../shell/notice'
import {Page} from '../shell/Page'
import {useWays} from '../network/asking'
import {useClashes} from './clash'
import {draftFrom, problemsIn, restarts, stepsOf, type Bundle, type Draft, type SaveStep} from './model'
import type {Problems} from './objects'
import {Review} from './Review'
import {Sections} from './Sections'
import s from './EditPage.module.css'

const countOf = (step: SaveStep): number => step.what === 'change' ? changesBetween(step.from, step.to).length : 1

function Editor({target, bundle, onAgain}: { target: Target, bundle: Bundle, onAgain: () => void }) {
    const words: Words = useWords()
    const {t} = words
    const go = useGo()
    const {namespace, kind, name} = target
    const [before] = useState<Draft>(() => draftFrom(bundle, kind))
    const [draft, setDraft] = useState<Draft>(before)
    const [tried, setTried] = useState<boolean>(false)
    const [reviewing, setReviewing] = useState<SaveStep[]>()
    const reachable: boolean = useReachable('cluster')
    const scalers: ListState = useList(kind === 'Deployment' || kind === 'StatefulSet' ? {path: `/apis/autoscaling/v2/namespaces/${encodeURIComponent(namespace)}/horizontalpodautoscalers`} : undefined)
    const problems: Problems = useMemo(() => problemsIn(draft, before, bundle, kind), [draft, before, bundle, kind])
    const ways = useWays()
    const steps: SaveStep[] = useMemo(() => stepsOf(bundle, kind, draft, before, ways), [draft, before, bundle, kind, ways])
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
    const clashes = useClashes()
    const keeper: Keeper | undefined = keeperOf(bundle.workload)
    const anew: boolean = !!reviewing?.some((step: SaveStep) => restarts(step, kind))
    const notes: string[] = [
        ...anew ? [draft.advanced.strategy === 'Recreate' && kind === 'Deployment' ? t.editor.recreates : t.editor.restarts] : [],
        ...anew && bundle.workload.spec?.paused ? [t.change.paused] : [],
        ...keeper ? [t.change.keeper[keeper.by](keeper.name)] : [],
        ...clashes((reviewing ?? []).flatMap((step: SaveStep) => step.what === 'remove' ? [] : [{...step.what === 'create' ? step.object : step.to, kind: step.kind}]))
    ]
    return (
        <Page back={<button type="button" className={cx('ctl', s.back)} onClick={leave}><ChevronLeft size={18} aria-hidden/>{name}</button>} name={t.editor.title(name)} title={null} actions={<><Push onPress={leave}>{t.editor.cancel}</Push><Push look="main" isDisabled={!changed || !reachable} onPress={save}>{t.editor.save}</Push></>}>
            <div className={s.page}>
                <header className={s.title}>
                    <h1>{t.editor.title(name)}</h1>
                    <p role="status" data-bad={tried && faults.length > 0 || undefined}>{tried && faults.length ? t.editor.wrong(faults.length) : changed ? t.editor.changed(changed) : t.editor.unchanged}</p>
                </header>
                <Sections first="containers" target={target} bundle={bundle} draft={draft} change={change} problems={problems} tried={tried} scaled={!!scalerOf(scalers.items, target)} reached={before.services.length > 0}/>
            </div>
            {reviewing ? <Review namespace={namespace} main={kind} steps={reviewing} notes={notes} onBack={() => setReviewing(undefined)} onAgain={onAgain} onSaved={() => {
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
