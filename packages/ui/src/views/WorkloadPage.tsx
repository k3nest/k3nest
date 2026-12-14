'use client'

import {lazy, Suspense, useMemo, ViewTransition, type ReactNode} from 'react'
import {Link, useGo} from '../lib/Link'
import {ChevronLeft, Ellipsis, Pencil, SearchX} from 'lucide-react'
import type {KubeObject, NamespaceOverview, PodView, WarningView, WorkloadGroup, WorkloadKind, WorkloadView} from 'shared/health'
import {templateOf} from '../change/orders'
import {valueAt} from '../change/patch'
import {KINDS, pathOfKind, type Kind} from '../data/kinds'
import type {ListSpec, ListState} from '../data/list'
import {orders, useList, useMay, useNamespace} from '../data/store'
import {useUsage} from '../data/usage'
import {setQuery, useQuery} from '../lib/address'
import {cx} from '../lib/cx'
import {useScreen} from '../lib/size'
import {useWords, type Words} from '../i18n'
import {useChanges} from '../overview/Actions'
import {aboutWorkload} from '../lists/about'
import {Containers} from '../lists/Containers'
import {Events} from '../lists/Events'
import {NotYet} from '../lists/KindList'
import {About, YamlOf} from '../lists/ObjectPage'
import {useSpeakers} from '../lists/runs'
import {EmptyState, Waiting} from '../overview/Empty'
import {StateBlock, WorkloadFacts} from '../overview/Inspector'
import {MenuPush, type Item} from '../parts/Float'
import {MiddleText} from '../parts/MiddleText'
import {PodCells} from '../parts/PodCells'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {Tabs} from '../parts/Tabs'
import {PodCards} from '../pod/PodCards'
import {PodDetail} from '../pod/PodDetail'
import {PodLog} from '../pod/PodLog'
import {logOf, readLog} from '../pod/steps'
import {Strip} from '../pod/Strip'
import {useVersions, Versions} from '../pod/Versions'
import {overviewHref} from '../shell/nav'
import {Page} from '../shell/Page'
import {shellOf, useTerminals, type Shell} from '../terminal/choice'
import s from './WorkloadPage.module.css'

const ContainerTerminal = lazy(() => import('../terminal/ContainerTerminal'))
const LogView = lazy(() => import('../logs/LogView').then(({LogView: view}) => ({default: view})))

const KIND: Record<WorkloadKind, Kind> = {Deployment: KINDS.deployments, StatefulSet: KINDS.statefulSets, DaemonSet: KINDS.daemonSets, CronJob: KINDS.cronJobs, Job: KINDS.jobs}

const itselfIn = (one: WorkloadView): ListSpec => ({path: pathOfKind(KIND[one.kind], one.namespace), fieldSelector: `metadata.name=${one.name}`})

/**
 * The workload as Kubernetes has it, whole
 */
const useItself = (one: WorkloadView): KubeObject | undefined => useList(itselfIn(one)).items?.[0]

/**
 * The pods on the left, and the chosen one beside them with all there is to it. Where there is no room beside them, a pod has
 * its own page
 */
function Now({workload: one, overview, terminals}: { workload: WorkloadView, overview: NamespaceOverview, terminals: boolean }) {
    const words: Words = useWords()
    const {t, reasons, format} = words
    const {size, short} = useScreen()
    const beside: boolean = size !== 'compact' && size !== 'medium' && !short
    //A large screen has room for the log of the pod as well
    const three: boolean = size === 'ultra' && !short
    const {pods, objects} = useSpeakers(one)
    const may: boolean = useMay(one.namespace)(one.namespace) === true
    const itself: KubeObject | undefined = useItself(one)
    const template = itself && valueAt(itself, templateOf(one.kind)) as KubeObject | undefined
    const versions = useVersions(one, itself)
    //While one takes the place of another, each pod says which it is of
    const several: boolean = !!versions && [...versions.counts.values()].filter(([, count]: [number, number]) => count).length > 1
    const usage = useUsage(one.namespace)
    const wanted: string | undefined = useQuery('pod')
    //The one with a trouble first. One that has gone makes room for another
    const chosen: PodView | undefined = pods.find(({name}: PodView) => name === wanted) ?? pods.find(({mark}: PodView) => mark === 'failed' || mark === 'warning') ?? pods[0]
    const whole: ListState = useList(beside && chosen ? {path: pathOfKind(KINDS.pods, one.namespace), fieldSelector: `metadata.name=${chosen.name}`} : undefined)
    const object: KubeObject | undefined = chosen && (whole.items?.find(({metadata}: KubeObject) => metadata.name === chosen.name) ?? objects?.find(({metadata}: KubeObject) => metadata.name === chosen.name) ?? orders().pod(one.namespace, chosen.name))
    const warnings: WarningView[] = overview.warnings.filter(({object}: WarningView) => object.name === one.name || object.name.startsWith(`${one.name}-`))
    return (
        <>
            <Strip workload={one} template={template} usage={usage} may={may}/>
            <div className={s.now} data-beside={beside && !!chosen || undefined} data-three={three && !!chosen || undefined}>
            <div className={s.beside}>
                <section className={s.box}>
                    <h2>{t.workload.pods}{one.kind === 'CronJob' ? null : <span className="num">{t.running.ready(one.ready, one.wanted)}</span>}<PodCells workload={one} large/></h2>
                    <PodCards namespace={one.namespace} pods={pods} objects={objects} usage={usage} versions={several ? versions?.all : undefined} workload={one.name} chosen={beside ? chosen?.name : undefined} onChoose={beside ? (pod: string) => setQuery({pod}) : undefined}/>
                </section>
                {versions?.all.length ? <section className={s.box}><h2>{t.running.versions}<span className="num">{versions.all.length}</span></h2><Versions workload={one} versions={versions} may={may}/></section> : null}
                {warnings.length ? (
                    <section className={s.box}>
                        <h2>{t.facts.warnings}<span className="num">{warnings.length}</span></h2>
                        <ul className={s.warnings}>{warnings.map((warning: WarningView, i: number) => (
                            <li key={i}><span className="num">{format.hour(warning.at)}</span><span>{reasons.text(warning.reason, words)}{warning.reason.raw ? <small>{warning.reason.raw}</small> : null}</span><b className="num">×{warning.count}</b></li>
                        ))}</ul>
                    </section>
                ) : null}
                <section className={s.box}><h2>{t.workload.about}</h2><WorkloadFacts workload={one} entries={overview.entries}/></section>
            </div>
            {beside && chosen && object ? (
                <PodDetail key={chosen.name} object={object} view={chosen} owner={`${t.kind[one.kind]} ${one.name}`} head onEvents={() => setQuery({tab: 'events'})}
                    onLogs={(container: string, previous: boolean) => setQuery({...three ? {} : {tab: 'logs'}, log: logOf({pod: chosen.name, container, previous})})}
                    onTerminal={terminals ? (container: string) => setQuery({tab: 'terminal', shell: `${chosen.name}/${container}`}) : undefined}/>
            ) : null}
            {three && chosen && object ? <PodLog namespace={one.namespace} pod={chosen} object={object}/> : null}
            </div>
        </>
    )
}


/**
 * What its pods are made of, as it is written in the workload
 */
function Config({workload: one}: { workload: WorkloadView }) {
    const state: ListState = useList(itselfIn(one))
    const object: KubeObject | undefined = state.items?.[0]
    const template = object && valueAt(object, templateOf(one.kind)) as KubeObject | undefined
    if (!object) return <NotYet state={state}/>
    return <About object={object} kind={one.kind}>{template ? <Containers template={template} namespace={one.namespace}/> : null}</About>
}

function Logs({workload: one}: { workload: WorkloadView }) {
    const log: string | undefined = useQuery('log')
    return <LogView key={log} namespace={one.namespace} name={one.name} first={readLog(log)} {...useSpeakers(one)}/>
}

function Shells({workload: one}: { workload: WorkloadView }) {
    const shell: string | undefined = useQuery('shell')
    return <ContainerTerminal namespace={one.namespace} {...useSpeakers(one)} wanted={shellOf(shell)} onChoose={({pod, container}: Shell) => setQuery({shell: `${pod}/${container}`})}/>
}

/**
 * So many changes are buttons of their own, the first ones: the rest is behind one
 */
const BUTTONS: number = 5

const inSections = (items: Item[]): { items: Item[] }[] => [false, true].map((bad: boolean) => ({items: items.filter((item: Item) => !!item.bad === bad)})).filter(({items}) => items.length)

/**
 * What can be changed, in sight where there is room, behind one button on a phone
 */
function Changes({workload: one, row}: { workload: WorkloadView, row: boolean }) {
    const {t} = useWords()
    const items: Item[] = useChanges(one)
    if (!items.length) return null
    if (!row) return <MenuPush label={t.action.change} placement="bottom end" trigger={<Push icon={Pencil}>{t.action.change}</Push>} sections={inSections(items)}/>
    return (
        <div className={s.actions} role="toolbar" aria-label={t.action.change}>
            {items.slice(0, BUTTONS).map(({id, text, icon, off, act}: Item) => <Push key={id} icon={icon} isDisabled={off} onPress={act}>{text}</Push>)}
            {items.length > BUTTONS ? <MenuPush label={t.action.more} placement="bottom end" trigger={<Push icon={Ellipsis}>{t.action.more}</Push>} sections={inSections(items.slice(BUTTONS))}/> : null}
        </div>
    )
}

/**
 * One workload on a page of its own. Its head is drawn from what is already known, so that the mark and the name can move
 * here from the overview
 */
function Workload({namespace, kind, name}: { namespace: string, kind: string, name: string }) {
    const {t} = useWords()
    const go = useGo()
    const tab: string = useQuery('tab') ?? 'run'
    const terminals: boolean = useTerminals(namespace)
    const narrow: boolean = useScreen().size === 'compact'
    const overview: NamespaceOverview | undefined | null = useNamespace(namespace)
    const one: WorkloadView | undefined = overview?.groups.flatMap((group: WorkloadGroup) => group.workloads).find((each: WorkloadView) => each.name === name && each.kind === kind)
    const back: ReactNode = <Link href={overviewHref(namespace)} className={cx('ctl', s.back)}><ChevronLeft size={18} aria-hidden/>{namespace}</Link>
    const isAbout = useMemo(() => aboutWorkload(kind as WorkloadKind, name), [name, kind])
    if (overview === undefined) return <Page back={back} name={name} title={null}><Waiting/></Page>
    if (!one || !overview) return <Page back={back} name={name} title={null}><EmptyState icon={SearchX} title={t.workload.gone}><p>{t.workload.goneText}</p><Push onPress={() => go(overviewHref(namespace))}>{t.workload.back}</Push></EmptyState></Page>
    return (
        <Page back={back} name={name} title={null} actions={narrow ? <Changes workload={one} row={false}/> : null}>
            <div className={s.page}>
                <div className={s.top}>
                    <header className={s.head}>
                        <ViewTransition name="workload" share="morph" default="none">
                            <span className={s.name}><StatusMark mark={one.mark} size={22}/><h1><MiddleText text={one.name}/></h1></span>
                        </ViewTransition>
                        <span className={s.kind}>{one.description ? <b>{one.description}</b> : null}{t.kind[one.kind as WorkloadKind]}<span className="mono">{one.tag}</span></span>
                    </header>
                    <StateBlock workload={one}/>
                    {narrow ? null : <Changes workload={one} row/>}
                </div>
                <Tabs label={one.name} open={tab === 'terminal' && !terminals ? 'run' : tab} onOpen={(id: string) => setQuery({tab: id === 'run' ? undefined : id})} tabs={[
                    {id: 'run', text: t.workload.tab.run, body: <Now workload={one} overview={overview} terminals={terminals}/>},
                    {id: 'logs', text: t.workload.tab.logs, body: <Suspense fallback={null}><Logs workload={one}/></Suspense>},
                    ...terminals ? [{id: 'terminal', text: t.workload.tab.terminal, stays: true as const, body: <Suspense fallback={null}><Shells workload={one}/></Suspense>}] : [],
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
