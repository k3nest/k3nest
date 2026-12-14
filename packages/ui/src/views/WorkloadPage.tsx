'use client'

import {lazy, Suspense, useMemo, ViewTransition, type ReactNode} from 'react'
import {Link, useGo} from '../lib/Link'
import {ChevronLeft, Pencil, SearchX} from 'lucide-react'
import type {KubeObject, NamespaceOverview, WarningView, WorkloadGroup, WorkloadKind, WorkloadView} from 'shared/health'
import {templateOf} from '../change/orders'
import {valueAt} from '../change/patch'
import {KINDS, pathOfKind, type Kind} from '../data/kinds'
import type {ListState} from '../data/list'
import {useList, useNamespace} from '../data/store'
import {setQuery, useQuery} from '../lib/address'
import {cx} from '../lib/cx'
import {useWords, type Words} from '../i18n'
import {useChanges} from '../overview/Actions'
import {aboutWorkload} from '../lists/about'
import {Containers} from '../lists/Containers'
import {Events} from '../lists/Events'
import {NotYet} from '../lists/KindList'
import {About, YamlOf} from '../lists/ObjectPage'
import {useSpeakers} from '../lists/runs'
import {EmptyState, Waiting} from '../overview/Empty'
import {PodList, StateBlock, WorkloadFacts} from '../overview/Inspector'
import {MenuPush, type Item} from '../parts/Float'
import {MiddleText} from '../parts/MiddleText'
import {PodCells} from '../parts/PodCells'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {Tabs} from '../parts/Tabs'
import {overviewHref} from '../shell/nav'
import {Page} from '../shell/Page'
import s from './WorkloadPage.module.css'

const LogView = lazy(() => import('../logs/LogView').then(({LogView: view}) => ({default: view})))

function Now({workload: one, overview}: { workload: WorkloadView, overview: NamespaceOverview }) {
    const words: Words = useWords()
    const {t, reasons, format} = words
    const warnings: WarningView[] = overview.warnings.filter(({object}: WarningView) => object.name === one.name || object.name.startsWith(`${one.name}-`))
    return (
        <div className={s.now}>
            <section className={s.box}>
                <h2>{t.workload.pods}{one.kind === 'CronJob' ? null : <span className="num">{one.ready}/{one.wanted}</span>}<PodCells workload={one} large/></h2>
                <PodList pods={one.pods}/>
            </section>
            <div className={s.beside}>
                <section className={s.box}>
                    <h2>{t.facts.warnings}<span className="num">{warnings.length}</span></h2>
                    {warnings.length ? (
                        <ul className={s.warnings}>{warnings.map((warning: WarningView, i: number) => (
                            <li key={i}><span className="num">{format.hour(warning.at)}</span><span>{reasons.text(warning.reason, words)}{warning.reason.raw ? <small>{warning.reason.raw}</small> : null}</span><b className="num">×{warning.count}</b></li>
                        ))}</ul>
                    ) : <p className={s.none}>{t.facts.noWarnings}</p>}
                </section>
                <section className={s.box}><h2>{t.workload.about}</h2><WorkloadFacts workload={one} entries={overview.entries}/></section>
            </div>
        </div>
    )
}

const KIND: Record<WorkloadKind, Kind> = {Deployment: KINDS.deployments, StatefulSet: KINDS.statefulSets, DaemonSet: KINDS.daemonSets, CronJob: KINDS.cronJobs, Job: KINDS.jobs}

/**
 * What its pods are made of, as it is written in the workload
 */
function Config({workload: one}: { workload: WorkloadView }) {
    const state: ListState = useList({path: pathOfKind(KIND[one.kind], one.namespace), fieldSelector: `metadata.name=${one.name}`})
    const object: KubeObject | undefined = state.items?.[0]
    const template = object && valueAt(object, templateOf(one.kind)) as KubeObject | undefined
    if (!object) return <NotYet state={state}/>
    return <About object={object} kind={one.kind}>{template ? <Containers template={template} namespace={one.namespace}/> : null}</About>
}

function Logs({workload: one}: { workload: WorkloadView }) {
    return <LogView namespace={one.namespace} name={one.name} {...useSpeakers(one)}/>
}

function Change({workload: one}: { workload: WorkloadView }) {
    const {t} = useWords()
    const items: Item[] = useChanges(one)
    if (!items.length) return null
    return <MenuPush label={t.action.change} placement="bottom end" trigger={<Push icon={Pencil}>{t.action.change}</Push>} sections={[{items}]}/>
}

/**
 * One workload on a page of its own. Its head is drawn from what is already known, so that the mark and the name can move
 * here from the overview
 */
function Workload({namespace, kind, name}: { namespace: string, kind: string, name: string }) {
    const {t} = useWords()
    const go = useGo()
    const tab: string = useQuery('tab') ?? 'run'
    const overview: NamespaceOverview | undefined | null = useNamespace(namespace)
    const one: WorkloadView | undefined = overview?.groups.flatMap((group: WorkloadGroup) => group.workloads).find((each: WorkloadView) => each.name === name && each.kind === kind)
    const back: ReactNode = <Link href={overviewHref(namespace)} className={cx('ctl', s.back)}><ChevronLeft size={18} aria-hidden/>{namespace}</Link>
    const isAbout = useMemo(() => aboutWorkload(kind as WorkloadKind, name), [name, kind])
    if (overview === undefined) return <Page back={back} name={name} title={null}><Waiting/></Page>
    if (!one || !overview) return <Page back={back} name={name} title={null}><EmptyState icon={SearchX} title={t.workload.gone}><p>{t.workload.goneText}</p><Push onPress={() => go(overviewHref(namespace))}>{t.workload.back}</Push></EmptyState></Page>
    return (
        <Page back={back} name={name} title={null} actions={<Change workload={one}/>}>
            <div className={s.page}>
                <header className={s.head}>
                    <ViewTransition name="workload" share="morph" default="none">
                        <span className={s.name}><StatusMark mark={one.mark} size={22}/><h1><MiddleText text={one.name}/></h1></span>
                    </ViewTransition>
                    <span className={s.kind}>{t.kind[one.kind as WorkloadKind]}<span className="mono">{one.tag}</span></span>
                </header>
                <StateBlock workload={one}/>
                <Tabs label={one.name} open={tab} onOpen={(id: string) => setQuery({tab: id === 'run' ? undefined : id})} tabs={[
                    {id: 'run', text: t.workload.tab.run, body: <Now workload={one} overview={overview}/>},
                    {id: 'logs', text: t.workload.tab.logs, body: <Suspense fallback={null}><Logs workload={one}/></Suspense>},
                    {id: 'config', text: t.workload.tab.config, body: <Config workload={one}/>},
                    {id: 'events', text: t.workload.tab.events, body: <Events namespace={namespace} about={isAbout}/>},
                    {id: 'yaml', text: t.workload.tab.yaml, body: <YamlOf kind={KIND[one.kind]} namespace={namespace} name={one.name}/>}
                ]}/>
            </div>
        </Page>
    )
}

export function WorkloadPage() {
    const namespace: string = useQuery('ns') ?? ''
    const kind: string = useQuery('kind') ?? ''
    const name: string = useQuery('name') ?? ''
    //Another object is another page, though the address is the same: nothing of the first may stay in the second
    return <Workload key={`${namespace}/${kind}/${name}`} namespace={namespace} kind={kind} name={name}/>
}
