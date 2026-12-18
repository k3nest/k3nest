'use client'

import {useState, type ReactNode} from 'react'
import {AppWindow, ChevronRight, History, ScrollText, SquareTerminal, Trash2} from 'lucide-react'
import type {Reason} from 'shared'
import {quantityOf, reasonOfWarning, type KubeObject, type Mark, type PodView} from 'shared/health'
import {reasonOf} from '../api/http'
import type {ListState} from '../data/list'
import {orders, useList, useReachable, useRight} from '../data/store'
import {useUsage, type PodUse, type Used} from '../data/usage'
import {cx} from '../lib/cx'
import {Link} from '../lib/Link'
import {useScreen} from '../lib/size'
import {useWords, type Words} from '../i18n'
import {ContainerFacts, type Container, type Volume} from '../lists/Containers'
import {Age} from '../parts/Age'
import {Window} from '../parts/Float'
import {Fold} from '../parts/Fold'
import {MiddleText} from '../parts/MiddleText'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {nodeHref, podHref} from '../shell/nav'
import {tell} from '../shell/notice'
import {PodHistory} from './PodHistory'
import s from './PodDetail.module.css'

interface Ended {
    reason?: string
    exitCode?: number
    finishedAt?: string
}

interface Status {
    name: string
    ready?: boolean
    restartCount?: number
    state?: { running?: { startedAt?: string }, waiting?: { reason?: string, message?: string }, terminated?: Ended }
    lastState?: { terminated?: Ended }
}

/**
 * So many events stand above a pod where the page is narrow
 */
const EVENTS: number = 5

const seenAt = ({series, lastTimestamp, eventTime, metadata}: KubeObject): string => series?.lastObservedTime ?? lastTimestamp ?? eventTime ?? metadata.creationTimestamp ?? ''

/**
 * How a container is, beside the judgement of its pod
 */
function markOf({ready, state = {}}: Status): Mark {
    if (state.running) return ready === false ? 'progress' : 'ok'
    if (state.terminated) return state.terminated.exitCode ? 'failed' : 'idle'
    return /BackOff|Err|Invalid/.test(state.waiting?.reason ?? '') ? 'failed' : 'progress'
}

/**
 * Where one goes from a container: the page that shows the pod knows how
 */
export interface PodSteps {
    onLogs: (container: string, previous: boolean) => void
    /**
     * Not there where this person may not, or where nothing runs
     */
    onTerminal?: (container: string) => void
    onEvents?: () => void
}

/**
 * What Kubernetes has just said about a pod, the latest first. Where it fills its column it is as high as the column leaves it,
 * however many there are, also none: they come and go, and nothing beside them moves (user's wish, 2026-12-17)
 */
function Happened({namespace, name, fill, onEvents}: { namespace: string, name: string, fill: boolean, onEvents?: () => void }) {
    const words: Words = useWords()
    const {t, reasons, format} = words
    const state: ListState = useList({path: `/api/v1/namespaces/${encodeURIComponent(namespace)}/events`, fieldSelector: `involvedObject.name=${name}`})
    const events: KubeObject[] = (state.items ?? []).filter(({involvedObject}: KubeObject) => involvedObject?.kind === 'Pod').toSorted((one: KubeObject, other: KubeObject) => seenAt(other).localeCompare(seenAt(one)))
    if (!events.length && !fill) return null
    return (
        <section className={s.events} data-fill={fill || undefined}>
            <h3>{t.pod.events}{events.length ? <span className="num">{events.length}</span> : null}{onEvents && !fill && events.length > EVENTS ? <Push small look="quiet" onPress={onEvents}>{t.pod.allEvents}</Push> : null}</h3>
            {state.items && !events.length ? <p className={s.quiet}>{t.lists.events.none}</p> : null}
            <ul tabIndex={fill ? 0 : undefined} aria-label={t.pod.events}>
                {(fill ? events : events.slice(0, EVENTS)).map((event: KubeObject) => {
                    const warning: boolean = event.type === 'Warning'
                    const count: number = event.series?.count ?? event.count ?? 1
                    return (
                        <li key={event.metadata.name} data-warning={warning || undefined}>
                            <b>{warning ? <StatusMark mark="warning" size={12} silent/> : null}{event.reason}</b>
                            <Age at={seenAt(event)} form="ago"/>
                            <span>{warning ? `${reasons.text(reasonOfWarning(event), words)}${format.colon}` : ''}{event.message}{count > 1 ? <em className="num"> ×{count}</em> : null}</span>
                        </li>
                    )
                })}
            </ul>
        </section>
    )
}

function Usage({used, container}: { used: Used | undefined, container: Container }) {
    const {t, format} = useWords()
    if (!used) return null
    const {cpu, memory} = used
    const most: { cpu?: number, memory?: number } = {cpu: quantityOf(container.resources?.limits?.cpu), memory: quantityOf(container.resources?.limits?.memory)}
    const of = (limit: string | undefined): string => limit ? ` / ${limit}` : ''
    const bar = (share: number | undefined): ReactNode => share === undefined ? null : <i className={s.share} data-high={share >= .9 || undefined} aria-hidden><i style={{width: `${Math.min(100, Math.round(share * 100))}%`}}/></i>
    return (
        <p className={s.usage} aria-label={t.pod.usage}>
            <span><small>{t.pod.cpu}</small><b className="num">{format.cpu(cpu)}{of(most.cpu ? format.cpu(most.cpu) : undefined)}</b>{bar(most.cpu ? cpu / most.cpu : undefined)}</span>
            <span><small>{t.pod.memory}</small><b className="num">{format.bytes(memory)}{of(most.memory ? format.bytes(most.memory) : undefined)}</b>{bar(most.memory ? memory / most.memory : undefined)}</span>
        </p>
    )
}

/**
 * One container: how it is, what it uses, and where one goes from it. What it is made of is folded away
 */
function ContainerCard({container, init, status, volumes, namespace, used, brief, onLogs, onTerminal}: { container: Container, init: boolean, status: Status | undefined, volumes: Volume[], namespace: string, used: Used | undefined, brief: boolean } & PodSteps) {
    const {t, format} = useWords()
    const {running, waiting, terminated} = status?.state ?? {}
    const last: Ended | undefined = status?.lastState?.terminated
    //Among many, one that is all right is a line until somebody opens it. One with a trouble is open
    const [open, setOpen] = useState<boolean>(!brief || !status || markOf(status) !== 'ok')
    const ending = ({reason, exitCode, finishedAt}: Ended): ReactNode => <>{[reason, exitCode === undefined ? '' : t.pod.code(exitCode)].filter(Boolean).join(' · ')}{finishedAt ? <> · <Age at={finishedAt} form="ago"/></> : null}</>
    const top: ReactNode = (
        <>
            {status ? <StatusMark mark={markOf(status)} size={15}/> : null}
            <h4>{container.name}</h4>
            {init ? <span className={s.tag}>{t.change.init}</span> : null}
            <span className={s.state}>{running ? <>{status?.ready === false && !init ? `${t.pod.notReady} · ` : ''}{t.pod.running}{running.startedAt ? <> · <Age at={running.startedAt}/></> : null}</> : terminated ? <>{t.pod.ended} · {ending(terminated)}</> : waiting ? <>{t.pod.waiting}{waiting.reason ? ` · ${waiting.reason}` : ''}</> : null}</span>
            {brief && !open && used ? <span className={cx(s.state, 'num')}>{t.pod.cpu} {format.cpu(used.cpu)} · {t.pod.memory} {format.bytes(used.memory)}</span> : null}
            {brief ? <ChevronRight size={15} strokeWidth={2} className={s.turn} data-open={open || undefined} aria-hidden/> : null}
        </>
    )
    if (brief && !open) return <article className={s.container} data-brief aria-label={container.name}><header><button type="button" className={cx('ctl', s.opener)} aria-expanded={false} onClick={() => setOpen(true)}>{top}</button></header></article>
    return (
        <article className={s.container} aria-label={container.name}>
            <header>{brief ? <button type="button" className={cx('ctl', s.opener)} aria-expanded onClick={() => setOpen(false)}>{top}</button> : top}</header>
            <p className={s.image}><code>{container.image}</code></p>
            {waiting?.message ? <p className={s.message}>{waiting.message}</p> : null}
            {last || status?.restartCount ? <p className={s.last}><span className="num">{t.workload.restarts(status?.restartCount ?? 0)}</span>{last ? <span>{t.pod.before}{format.colon}{ending(last)}</span> : null}</p> : null}
            <Usage used={used} container={container}/>
            <div className={s.steps}>
                {status && !(waiting && !last) ? <Push small icon={ScrollText} onPress={() => onLogs(container.name, false)}>{t.action.logs}</Push> : null}
                {status?.restartCount ? <Push small icon={History} onPress={() => onLogs(container.name, true)}>{t.pod.previous}</Push> : null}
                {running && onTerminal ? <Push small icon={SquareTerminal} onPress={() => onTerminal(container.name)}>{t.terminal.title}</Push> : null}
            </div>
            <Fold className={s.more} title={t.pod.settings} quiet><ContainerFacts container={container} volumes={volumes} namespace={namespace} image={false}/></Fold>
        </article>
    )
}

/**
 * Ask once more, say what becomes of it, and delete the pod
 */
function Removal({object, owner, open, onClose}: { object: KubeObject, owner: string | undefined, open: boolean, onClose: () => void }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const {name, namespace = '', uid = '', ownerReferences = []} = object.metadata
    const keeper = ownerReferences.find((each) => each.controller)
    const text: string = !keeper ? t.pod.removeText.never : t.pod.removeText[keeper.kind === 'Job' ? 'job' : 'again'](owner ?? `${keeper.kind} ${keeper.name}`)
    const close = (): void => {
        setReason(undefined)
        onClose()
    }
    const go = (): void => {
        setBusy(true)
        setReason(undefined)
        orders().removePod!(namespace, name, uid).then(() => {
            tell(t.pod.removed)
            close()
        }, (error: unknown) => setReason(reasonOf(error))).finally(() => setBusy(false))
    }
    return (
        <Window open={open} onClose={close} title={t.pod.removeOf(name)} alert width={460} foot={<div className={s.foot}><Push onPress={close}>{t.action.cancel}</Push><Push look="danger" isPending={busy} onPress={go}>{t.pod.removeGo}</Push></div>}>
            <div className={s.ask}><p>{text}</p><p className={s.quiet}>{t.pod.removeNote}</p>{reason ? <p className={s.bad} role="alert">{reasons.text(reason, words)}</p> : null}</div>
        </Window>
    )
}

/**
 * Deletes a pod, for who may
 */
export function RemovePod({object, owner, small}: { object: KubeObject, owner?: string, small?: boolean }) {
    const {t} = useWords()
    const may: boolean = useRight(object.metadata.namespace ?? '', 'delete') && !!orders().removePod
    const away: boolean = !useReachable('cluster')
    const [open, setOpen] = useState<boolean>(false)
    const {size} = useScreen()
    if (!may) return null
    return (
        <>
            <Push small={small} icon={Trash2} look={small ? 'quiet' : 'bad'} isDisabled={away || !!object.metadata.deletionTimestamp} onPress={() => setOpen(true)}>{small || size === 'compact' ? t.pod.removeGo : t.pod.remove}</Push>
            <Removal object={object} owner={owner} open={open} onClose={() => setOpen(false)}/>
        </>
    )
}

/**
 * A pod, complete: what has just happened to it, where it runs, and its containers with their logs and terminals. The same on
 * its own page and beside the list of the pods of a workload
 */
export function PodDetail({object, view, owner, head, ...steps}: { object: KubeObject, view?: PodView, owner?: string, head?: boolean } & PodSteps) {
    const words: Words = useWords()
    const {t, reasons, format} = words
    const {name, namespace = '', deletionTimestamp} = object.metadata
    const {containers = [], initContainers = [], volumes = [], nodeName, serviceAccountName} = (object.spec ?? {}) as { containers?: Container[], initContainers?: Container[], volumes?: Volume[], nodeName?: string, serviceAccountName?: string }
    const {phase = 'Unknown', podIP, hostIP, qosClass, startTime, containerStatuses = [], initContainerStatuses = []} = (object.status ?? {}) as { phase?: string, podIP?: string, hostIP?: string, qosClass?: string, startTime?: string, containerStatuses?: Status[], initContainerStatuses?: Status[] }
    const states: Status[] = [...containerStatuses, ...initContainerStatuses]
    const used: PodUse | undefined = useUsage(phase === 'Running' ? namespace : undefined).get(name)
    const brief: boolean = containers.length + initContainers.length > 2
    const card = (container: Container, init: boolean): ReactNode => <ContainerCard key={`${init}/${container.name}`} container={container} init={init} status={states.find((each: Status) => each.name === container.name)} volumes={volumes} namespace={namespace} used={used?.containers[container.name]} brief={brief} {...steps}/>
    const {size, short} = useScreen()
    const fill: boolean = size !== 'compact' && size !== 'medium' && !short
    const happened: ReactNode = <Happened namespace={namespace} name={name} fill={fill} onEvents={steps.onEvents}/>
    const fact = (title: string, value: ReactNode): ReactNode => <div><dt>{title}</dt><dd>{value}</dd></div>
    return (
        <section className={s.detail} data-fill={fill || undefined} aria-label={t.pod.detail(name)}>
            {fill ? null : happened}
            <div className={s.card}>
                {head ? (
                    <header className={s.head}>
                        {view ? <StatusMark mark={view.mark} size={17}/> : null}
                        <h3 className="mono"><MiddleText text={name}/></h3>
                        <Link href={podHref(namespace, name)} className={s.page} aria-label={t.pod.page} title={t.pod.page}><AppWindow size={16} strokeWidth={1.75} aria-hidden/></Link>
                        <RemovePod object={object} owner={owner} small/>
                    </header>
                ) : null}
                {head && view?.reason && view.mark !== 'ok' ? <p className={s.why} data-state={view.mark}><b>{reasons.text(view.reason, words)}</b>{view.reason.raw ? <small>{view.reason.raw}</small> : null}</p> : null}
                <dl className={s.facts}>
                    {fact(t.pod.node, nodeName ? <><Link href={nodeHref(nodeName)}>{nodeName}</Link>{hostIP ? <code>{hostIP}</code> : null}</> : t.workload.noNode)}
                    {fact(t.pod.ip, podIP ? <code>{podIP}</code> : t.object.none)}
                    {fact(t.pod.phase, deletionTimestamp ? t.pod.leaving : t.pod.phases[phase] ?? phase)}
                    {startTime ? fact(t.pod.started, <><Age at={startTime} form="ago"/> <span className={s.quiet}>{format.moment(startTime)}</span></>) : null}
                    {qosClass ? fact(t.pod.qos, qosClass) : null}
                    {serviceAccountName ? fact(t.pod.account, <code>{serviceAccountName}</code>) : null}
                </dl>
                {phase === 'Running' ? <PodHistory object={object}/> : null}
                <div className={s.containers}>{containers.map((container: Container) => card(container, false))}{initContainers.map((container: Container) => card(container, true))}</div>
            </div>
            {fill ? happened : null}
        </section>
    )
}
