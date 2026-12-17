'use client'

import {lazy, Suspense, useEffect, useMemo, useRef, useState} from 'react'
import {ChevronLeft} from 'lucide-react'
import type {Reason} from 'shared'
import {HELM, isChart, neededBy, type HelmChart, type HelmChartDetail, type HelmReleaseDetail} from 'shared/helm'
import {reasonOf} from '../api/http'
import {isAdministrator, useNamespaces} from '../create/where'
import {KINDS, pathOfKind} from '../data/kinds'
import type {ListState} from '../data/list'
import {useList, useReachable, useSnapshot} from '../data/store'
import {Group, Wrong} from '../edit/parts'
import {useWords, type Words} from '../i18n'
import {useQuery} from '../lib/address'
import {cx} from '../lib/cx'
import {useGo} from '../lib/Link'
import {belowHere} from '../lib/room'
import {NotYet} from '../lists/KindList'
import {Refused} from '../overview/Empty'
import {Check} from '../parts/Check'
import {Choice} from '../parts/Choice'
import {Combo} from '../parts/Combo'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {Fold} from '../parts/Fold'
import {Push} from '../parts/Push'
import {Select} from '../parts/Select'
import {StatusMark} from '../parts/StatusMark'
import {Stepper} from '../parts/Stepper'
import {tell} from '../shell/notice'
import {Page} from '../shell/Page'
import {helmOf, useAsked, type Asked} from './asking'
import {resourcesIn, wrongValues, type Resource} from './manifest'
import {installHref, releaseHref, type HelmOrder, type HelmTarget} from './model'
import {RunWindow} from './RunWindow'
import e from '../edit/EditPage.module.css'
import s from './Helm.module.css'

const YamlEditor = lazy(() => import('../create/YamlEditor').then(({YamlEditor: editor}) => ({default: editor})))
const ReadOnly = lazy(() => import('./ReadOnly'))
const Readme = lazy(() => import('./Readme'))

/**
 * A release that is there already, as the form begins with it
 */
interface Former {
    target: HelmTarget
    detail: HelmReleaseDetail
    values: string
    /**
     * Where its chart may come from. A release does not say from which repository it was installed
     */
    chart: string
}

/**
 * The name of a chart without what stands before it, as a release could be called
 */
const calledAfter = (chart: string): string => chart.split('/').at(-1)!.toLowerCase().replace(/[^a-z0-9-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 53)

function Form({charts, former, first, where, then, proposed}: { charts: readonly HelmChart[], former?: Former, first: string, where?: string, then?: string, proposed?: string }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const go = useGo()
    const [chart, setChart] = useState<string>(former?.chart ?? first)
    const [version, setVersion] = useState<string | undefined>(former?.detail.release.version)
    const [name, setName] = useState<string>('')
    const [namespace, setNamespace] = useState<string>(former?.target.namespace ?? where ?? '')
    const [timeout, setTimeoutOf] = useState<number>(10)
    const [undo, setUndo] = useState<boolean>(false)
    const [values, setValues] = useState<string>(former?.values ?? proposed ?? '')
    const [beside, setBeside] = useState<'values' | 'readme'>('values')
    const [tried, setTried] = useState<boolean>(false)
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const [review, setReview] = useState<{ order: HelmOrder, all: Resource[], notes: string }>()
    const [running, setRunning] = useState<HelmOrder>()
    const [leaving, setLeaving] = useState<boolean>(false)
    const namespaces: string[] = useNamespaces(true)
    const reachable: boolean = useReachable('cluster')
    const given: string = chart.trim()
    const fits: boolean = isChart(given)
    const listed: boolean = HELM.chart.test(given) && charts.some((one: HelmChart) => one.name === given)
    const versions: Asked<HelmChart[]> = useAsked(listed ? `versions ${given}` : undefined, (signal: AbortSignal) => helmOf().versions(given, signal))
    const known: string[] = useMemo(() => (versions.value ?? []).map((one: HelmChart) => one.version), [versions.value])
    //The newest, until somebody says another one; of a release that is there the one it has
    const wanted: string | undefined = listed ? version && known.includes(version) ? version : former ? version ?? known[0] : known[0] : version?.trim() || undefined
    const details: Asked<HelmChartDetail> = useAsked(fits && (!listed || wanted && known.includes(wanted)) ? `details ${given} ${wanted}` : undefined, (signal: AbortSignal) => helmOf().details(given, wanted, signal))
    const release: string = former?.target.release ?? (name.trim() || (fits ? calledAfter(given) : ''))
    const place: string = former?.target.namespace ?? (namespace.trim() || release)
    const fresh: boolean = !former && !namespaces.includes(place)
    //A chart of k3s that needs another one: installing it brings that along, but the trial before fails without its definitions
    const needed: { chart: string, sign: string } | undefined = former ? undefined : neededBy(given)
    const definitions: ListState = useList(needed ? {path: pathOfKind(KINDS.definitions), fieldSelector: `metadata.name=${needed.sign}`} : undefined)
    const missing: boolean = !!needed && definitions.items?.length === 0
    const bad: string | undefined = useMemo(() => wrongValues(values), [values])
    const wrong = {chart: !fits, release: !HELM.release.test(release), namespace: !HELM.namespace.test(place), version: !!wanted && !HELM.version.test(wanted), values: !!bad}
    const faults: number = Object.values(wrong).filter(Boolean).length
    const changed: boolean = !!values.trim() && values !== (former?.values ?? '') && !running
    useEffect(() => {
        if (!changed) return
        const ask = (event: BeforeUnloadEvent): void => event.preventDefault()
        addEventListener('beforeunload', ask)
        return () => removeEventListener('beforeunload', ask)
    }, [changed])
    const from: string = former ? releaseHref(former.target) : '/helm/'
    const title: string = former ? t.helm.upgradeOf(former.target.release) : t.helm.install
    const order: HelmOrder = {release, namespace: place, chart: given, ...wanted ? {version: wanted} : {}, values, timeout, undo, ...former ? {} : {createNamespace: fresh}}
    const next = (): void => {
        setTried(true)
        if (faults) return
        setBusy(true)
        setReason(undefined)
        helmOf().attempt(former ? 'upgrade' : 'install', order).then(({manifest, notes}) => setReview({order, all: resourcesIn(manifest), notes}), (error: unknown) => setReason(reasonOf(error))).finally(() => setBusy(false))
    }
    return (
        <Page back={<button type="button" className={cx('ctl', e.back)} onClick={() => changed ? setLeaving(true) : go(from)}><ChevronLeft size={18} aria-hidden/>{former ? former.target.release : t.place.helm}</button>} name={title} title={null}
            actions={<><Push onPress={() => changed ? setLeaving(true) : go(from)}>{t.action.cancel}</Push><Push look="main" isPending={busy} isDisabled={!reachable || missing} onPress={next}>{t.edit.next}</Push></>}>
            <div className={e.page}>
                <header className={e.title}>
                    <h1>{title}</h1>
                    <p role="status" data-bad={tried && faults > 0 || undefined}>{tried && faults ? t.creation.wrong(faults) : former ? t.helm.now(former.detail.release.chart, former.detail.release.version) : then ? t.helm.then(then) : t.helm.installText}</p>
                </header>
                {reason ? <div className={s.failed} role="alert"><StatusMark mark="failed" size={17} silent/><div><p>{reasons.text(reason, words)}</p>{reason.raw ? <pre>{reason.raw}</pre> : null}</div></div> : null}
                <div ref={belowHere} className={s.install} data-room>
                    <Group title={t.helm.chart} note={t.helm.chartNote}>
                        <div className={s.label}><span>{t.helm.chart}</span><Combo tall label={t.helm.chart} value={chart} options={charts.map((one: HelmChart) => one.name)} placeholder="jetstack/cert-manager" wrong={tried && wrong.chart} onChange={(to: string) => {
                            setChart(to)
                            if (!former) setVersion(undefined)
                        }}/></div>
                        <Wrong>{tried && wrong.chart ? t.helm.wrong.chart : undefined}</Wrong>
                        {former && !former.chart ? <p className={s.text}>{t.helm.whichChart(former.detail.release.chart)}</p> : null}
                        {missing ? <div className={s.needs} role="status"><p>{t.helm.needs(given, needed!.chart)}</p><Push onPress={() => go(installHref(needed!.chart, {namespace: place, then: given}))}>{t.helm.needsGo(needed!.chart)}</Push></div> : null}
                        {listed ? versions.reason ? <p className={s.bad} role="alert">{reasons.text(versions.reason, words)}</p>
                            : <Select label={t.helm.version} value={wanted ?? ''} onChange={setVersion} disabled={!known.length} options={[...wanted && !known.includes(wanted) ? [{id: wanted, text: wanted}] : [], ...(versions.value ?? []).map(({version: id, appVersion}: HelmChart) => ({id, text: id, ...appVersion && appVersion !== id ? {note: t.helm.appOf(appVersion)} : {}}))]}/>
                            : <Field label={t.helm.version} code value={version ?? ''} onChange={setVersion} placeholder={t.helm.newest} wrong={tried && wrong.version ? t.helm.wrong.version : undefined}/>}
                    </Group>
                    <Group title={t.helm.target}>
                        {former ? <dl className={e.fixed}><dt>{t.helm.release}</dt><dd><code>{release}</code></dd><dt>{t.editor.namespace}</dt><dd><code>{place}</code></dd></dl> : (
                            <div className={e.two}>
                                <Field label={t.helm.release} code value={name} placeholder={fits ? calledAfter(given) : ''} onChange={setName} wrong={tried && wrong.release ? t.helm.wrong.release : undefined} note={t.editor.fixed}/>
                                <div className={s.label}><span>{t.editor.namespace}</span><Combo tall label={t.editor.namespace} value={namespace} options={namespaces} placeholder={release || t.editor.namespace} wrong={tried && wrong.namespace} onChange={setNamespace}/>{place && fresh ? <small>{t.helm.newNamespace(place)}</small> : null}</div>
                            </div>
                        )}
                        <Stepper label={t.helm.timeout} value={timeout} min={1} max={60} unit={t.helm.minutes} onChange={setTimeoutOf}/>
                        <Check label={former ? t.helm.undo : t.helm.undoInstall} note={former ? t.helm.undoNote : t.helm.undoInstallNote} value={undo} onChange={setUndo}/>
                    </Group>
                    <Group fill title={t.helm.values} note={former ? t.helm.valuesNoteUpgrade : t.helm.valuesNote}>
                        <div className={cx(s.yaml, s.fills)}><Suspense fallback={null}><YamlEditor value={values} onChange={setValues} label={t.helm.values} quiet hint={t.helm.valuesHint}/></Suspense></div>
                        <Wrong>{bad === 'several' ? t.helm.wrong.several : bad === 'kind' ? t.helm.wrong.kind : bad}</Wrong>
                    </Group>
                    <Group fill title={t.helm.defaults} aside={<Choice<'values' | 'readme'> label={t.helm.defaults} value={beside} onChange={setBeside} options={[{id: 'values', text: t.helm.defaultValues}, {id: 'readme', text: t.helm.readme}]}/>}>
                        {details.value ? beside === 'values' ? <div className={cx(s.yaml, s.fills)}><Suspense fallback={null}><ReadOnly text={details.value.values} label={t.helm.defaultValues}/></Suspense></div> : details.value.readme.trim() ? <div className={s.fills}><Suspense fallback={null}><Readme key={chart} text={details.value.readme} label={t.helm.readme}/></Suspense></div> : <p className={s.text}>{t.helm.noReadme}</p>
                            : <p className={details.reason ? s.bad : s.text} role="status">{details.reason ? reasons.text(details.reason, words) : details.busy ? t.helm.fetching : t.helm.chooseFirst}</p>}
                        {details.reason?.raw ? <pre className={s.raw}>{details.reason.raw}</pre> : null}
                    </Group>
                </div>
            </div>
            {review ? (
                <Window open onClose={() => setReview(undefined)} title={title} width={640} foot={<div className={s.foot}><Push onPress={() => setReview(undefined)}>{t.edit.back}</Push><Push look="main" onPress={() => {
                    setRunning(review.order)
                    setReview(undefined)
                }}>{former ? t.helm.upgrade : t.helm.install}</Push></div>}>
                    <div className={s.form}>
                        <p className={s.text}>{former ? t.helm.reviewUpgrade : t.helm.review}</p>
                        <dl className={e.fixed}><dt>{t.helm.chart}</dt><dd><code>{review.order.chart} {review.order.version ?? ''}</code></dd><dt>{t.helm.release}</dt><dd><code>{review.order.release}</code></dd><dt>{t.editor.namespace}</dt><dd><code>{review.order.namespace}</code>{review.order.createNamespace ? ` ${t.helm.willBeMade}` : ''}</dd></dl>
                        <h3 className={s.count}>{t.helm.resources(review.all.length)}</h3>
                        <ul className={s.resources}>{review.all.map(({kind, name: called, namespace: at, apiVersion}: Resource) => <li key={`${apiVersion}/${kind}/${at}/${called}`}><span>{kind}</span><code>{called}</code>{at && at !== review.order.namespace ? <small>{at}</small> : null}</li>)}</ul>
                        {review.notes.trim() ? <Fold title={t.helm.notes}><pre className={s.readme}>{review.notes.trim()}</pre></Fold> : null}
                    </div>
                </Window>
            ) : null}
            {running ? <RunWindow title={former ? t.helm.upgradeOf(running.release) : t.helm.installOf(running.release)} begin={(force: boolean) => former ? helmOf().upgrade({...running, force}) : helmOf().install({...running, force})} onClose={() => {
                //It may be there, half made: its page says so. Where nothing was made, the form is still here
                setRunning(undefined)
                if (former) go(from)
            }} onDone={() => {
                tell(former ? t.helm.upgraded(running.release) : t.helm.installed(running.release))
                go(then && !former ? installHref(then, {namespace: running.namespace}) : releaseHref({release: running.release, namespace: running.namespace}))
            }}/> : null}
            <Window open={leaving} onClose={() => setLeaving(false)} title={title} alert width={420} foot={<div className={s.foot}><Push onPress={() => setLeaving(false)}>{t.editor.back}</Push><Push look="danger" onPress={() => go(from)}>{t.creation.discard}</Push></div>}><p>{t.creation.leave}</p></Window>
        </Page>
    )
}

/**
 * Install a chart, or upgrade a release: the same form, which then begins with what the release has
 */
export function InstallPage() {
    const {t} = useWords()
    const may: boolean = useSnapshot(isAdministrator)
    const first: string = useQuery('chart') ?? ''
    const release: string | undefined = useQuery('release')
    const namespace: string | undefined = useQuery('ns')
    const target: HelmTarget | undefined = release && namespace ? {release, namespace} : undefined
    //Where a new release goes, and what is installed after it: the network page installs Traefik so, after its definitions
    const where: string | undefined = !release && namespace && HELM.namespace.test(namespace) ? namespace : undefined
    const after: string | undefined = useQuery('then')
    //Values a page proposes, such as that of Storage for Longhorn: the person sees them, and may change them
    const asked: string | undefined = useQuery('values')
    const proposed: string | undefined = target ? undefined : asked
    const then: string | undefined = !target && after && isChart(after) ? after : undefined
    const charts: Asked<HelmChart[]> = useAsked(may ? 'charts' : undefined, (signal: AbortSignal) => helmOf().charts(signal))
    const former: Asked<{ detail: HelmReleaseDetail, values: string }> = useAsked(may && target ? `${namespace}/${release}` : undefined, async (signal: AbortSignal) => {
        const detail: HelmReleaseDetail = await helmOf().release(target!, signal)
        return {detail, values: await helmOf().about('values', target!, detail.release.revision, signal)}
    })
    //Without a repository a chart can still come from a registry
    const all: readonly HelmChart[] | undefined = charts.value ?? (charts.reason ? NONE : undefined)
    const started = useRef<boolean>(false)
    const reason: Reason | undefined = !may ? {code: 'E_FORBIDDEN'} : former.reason
    if (!started.current && (reason || !all || target && !former.value)) return <Page name={target ? t.helm.upgradeOf(target.release) : t.helm.install}><div className={s.page}>{reason ? <Refused reason={reason}/> : <NotYet state={{}}/>}</div></Page>
    started.current = true
    const same: HelmChart[] = target ? all!.filter(({name}: HelmChart) => name.endsWith(`/${former.value!.detail.release.chart}`)) : []
    //Another address is another form, also where the page stays the same: after the definitions of Traefik, Traefik
    return <Form key={`${first} ${namespace ?? ''} ${release ?? ''} ${after ?? ''} ${proposed ?? ''}`} charts={all!} first={first} {...target ? {former: {target, ...former.value!, chart: same.length === 1 ? same[0].name : ''}} : {where, then, proposed}}/>
}

const NONE: readonly HelmChart[] = []
