'use client'

import {useMemo, useState, type ReactNode} from 'react'
import {Camera, RotateCcw, Trash2} from 'lucide-react'
import type {Operation} from 'shared'
import {quantityOf, type ClaimView, type KubeObject, type NamespaceOverview} from 'shared/health'
import {removing} from '../change/removing'
import {useKindRight} from '../change/rights'
import {ClaimWindow} from '../create/NewClaim'
import {keyOfKind, KINDS, pathOfKind} from '../data/kinds'
import type {ListState} from '../data/list'
import {useList, useNamespace, useReachable} from '../data/store'
import {useWords, type Words} from '../i18n'
import {Link} from '../lib/Link'
import {NotYet} from '../lists/KindList'
import o from '../lists/ObjectPage.module.css'
import {Decide} from '../nodes/Decide'
import {Progress} from '../nodes/NodeCard'
import {Age} from '../parts/Age'
import {BuildSteps, Elapsed} from '../parts/BuildTrack'
import {IconPush, Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {objectHref} from '../shell/nav'
import {useGrounds, useSnapshots} from './asking'
import {ClaimActs, Hindered, TakeWindow, useMoving} from './ClaimActs'
import {classOfClaim, isLeaving, isRefused, sizesOf, type Barrier} from './claims'
import {MARK_OF, orphansOf, restoreSizeOf, snapshotsOf, snapshotWay, sourceOf, stateOf, type Grounds} from './snapshots'
import s from './Storage.module.css'

/**
 * Snapshots, one line each: how they stand, and what can be done with them
 * @param sourced whether they say what they were taken of
 */
function SnapshotLines({namespace, snapshots, sourced}: { namespace: string, snapshots: readonly KubeObject[], sourced?: boolean }) {
    const {t, format} = useWords()
    const makes: boolean = useKindRight(KINDS.claims, namespace, 'create')
    const removes: boolean = useKindRight(KINDS.volumeSnapshots, namespace, 'delete')
    const reachable: boolean = useReachable('cluster')
    const [from, setFrom] = useState<string>()
    return (
        <>
            <ul className={s.snapshots}>{snapshots.map((snapshot: KubeObject) => {
                const {name, uid, creationTimestamp} = snapshot.metadata
                const {state, message} = stateOf(snapshot)
                const size: number | undefined = quantityOf(restoreSizeOf(snapshot))
                return (
                    <li key={uid ?? name}>
                        <StatusMark mark={MARK_OF[state]} size={14}/>
                        <div>
                            <Link href={objectHref(keyOfKind(KINDS.volumeSnapshots), namespace, name)}>{name}</Link>
                            <small>{state === 'ready' ? null : <span>{t.snapshots.state[state]}</span>}{sourced && sourceOf(snapshot) ? <span>{t.snapshots.of(sourceOf(snapshot))}</span> : null}{creationTimestamp ? <Age at={creationTimestamp} form="ago"/> : null}{size ? <span>{format.bytes(size)}</span> : null}</small>
                            {state === 'failed' && message ? <small className={s.why}>{message}</small> : null}
                        </div>
                        {makes ? <IconPush icon={RotateCcw} size={15} label={t.snapshots.restoreOf(name)} isDisabled={!reachable || state !== 'ready'} onPress={() => setFrom(name)}/> : null}
                        {removes ? <IconPush icon={Trash2} size={15} label={t.removal.title(t.removal.kinds.VolumeSnapshot, name)} isDisabled={!reachable || state === 'leaving'} onPress={() => removing.set({all: [{kind: KINDS.volumeSnapshots, name, namespace, uid}]})}/> : null}
                    </li>
                )
            })}</ul>
            {from ? <ClaimWindow namespace={namespace} from={from} onClose={() => setFrom(undefined)}/> : null}
        </>
    )
}

/**
 * The snapshots of one claim, on its page (as in Kuboard v3, user's wish, 2026-12-18): there is no list of all of them
 */
function Snapshots({claim, grounds}: { claim: KubeObject, grounds: Grounds | undefined }) {
    const {t} = useWords()
    const {name, namespace = ''} = claim.metadata
    const may: boolean = useKindRight(KINDS.volumeSnapshots, namespace, 'create')
    const reachable: boolean = useReachable('cluster')
    const state: ListState = useSnapshots(namespace, grounds)
    const [open, setOpen] = useState<boolean>(false)
    const mine: KubeObject[] = useMemo(() => snapshotsOf(name, state.items ?? []), [state.items, name])
    const way = grounds && snapshotWay(claim, grounds)
    const taking = way && !isRefused(way) ? way : undefined
    //Who may take none needs not know who has to take the first one, and that the claim is leaving stands above
    const told: Barrier | undefined = way && isRefused(way) && way.not !== 'leaving' && (may || way.not !== 'administrator') ? way.not : undefined
    return (
        <section className={o.box} data-fill>
            <h2>{t.snapshots.title}{mine.length ? <span className="num">{mine.length}</span> : null}{taking && may ? <Push small icon={Camera} isDisabled={!reachable} onPress={() => setOpen(true)}>{t.snapshots.take}</Push> : null}</h2>
            {told ? <p className={o.none}><Hindered claim={claim} not={told}/></p> : null}
            {!grounds || grounds.snapshotClasses && !state.items ? <NotYet state={state}/> : mine.length ? <SnapshotLines namespace={namespace} snapshots={mine}/> : told ? null : <p className={o.none}>{t.snapshots.none}</p>}
            {open && taking ? <TakeWindow claim={claim} way={taking} onClose={() => setOpen(false)}/> : null}
        </section>
    )
}

/**
 * Snapshots whose claim was deleted, below the claims: no page of a claim has them. Nothing where there are none
 */
export function Orphans({namespace, claims, grounds}: { namespace: string, claims: readonly KubeObject[] | undefined, grounds: Grounds | undefined }) {
    const {t} = useWords()
    const {items} = useSnapshots(namespace, grounds)
    const all: KubeObject[] = useMemo(() => claims && items ? orphansOf(items, claims) : [], [claims, items])
    if (!all.length) return null
    return <section className={o.box}><h2>{t.snapshots.orphans}<span className="num">{all.length}</span></h2><SnapshotLines namespace={namespace} snapshots={all} sourced/></section>
}

/**
 * How far the move of a claim is. Its page shows this also while the claim is away: it is made again with its new volume
 */
export function MoveProgress({operation}: { operation: Operation }) {
    const {t} = useWords()
    return (
        <section className={o.box}>
            <h2>{t.operation[operation.kind]}<span className="num"><Elapsed operation={operation}/></span></h2>
            <BuildSteps operation={operation}/>
            <p className={s.progress}><Progress operation={operation}/></p>
            <Decide operation={operation}/>
        </section>
    )
}

/**
 * What a claim asked for and what it got, who uses it, and its snapshots
 */
export function ClaimDetail({object}: { object: KubeObject }) {
    const words: Words = useWords()
    const {t, reasons, format} = words
    const {name, namespace = ''} = object.metadata
    const grounds: Grounds | undefined = useGrounds()
    const overview: NamespaceOverview | undefined | null = useNamespace(namespace, 'kind')
    const view: ClaimView | undefined = overview?.claims.find((one: ClaimView) => one.name === name)
    const {asked, given} = sizesOf(object)
    const size = (of: string | undefined): string => format.bytes(quantityOf(of) ?? 0)
    const storageClass: string = classOfClaim(object)
    const volume: string | undefined = object.spec?.volumeName
    const source = object.spec?.dataSource as { kind?: string, name?: string } | undefined
    const phase: string = String(object.status?.phase ?? 'Pending')
    const facts: [title: string, value: ReactNode][] = [
        [t.claim.phase, <>{view ? <StatusMark mark={view.mark} size={14} silent/> : null} {isLeaving(object) ? t.claim.leaving : t.claim.phaseOf[phase] ?? phase}{view?.reason && view.mark !== 'ok' ? <> <span>{reasons.text(view.reason, words)}</span></> : null}</>],
        [t.claim.capacity, <>{size(given ?? asked)}{given && asked && quantityOf(asked)! > quantityOf(given)! ? <> <span>{t.claim.growing(size(asked))}</span></> : null}</>],
        [t.claim.mode, ((object.status?.accessModes ?? object.spec?.accessModes ?? []) as string[]).map((mode: string) => t.claim.modeOf[mode] ?? mode).join(t.scalers.and)],
        ...storageClass ? [[t.claim.storageClass, <Link key="class" href={objectHref(keyOfKind(KINDS.storageClasses), undefined, storageClass)}>{storageClass}</Link>] as [string, ReactNode]] : [],
        ...volume ? [[t.claim.volume, <Link key="volume" href={objectHref(keyOfKind(KINDS.volumes), undefined, volume)} className={s.long}>{volume}</Link>] as [string, ReactNode]] : [],
        ...source?.kind === 'VolumeSnapshot' && source.name ? [[t.claim.from, t.claim.snapshot(source.name)] as [string, ReactNode]] : [],
        ...view?.usedBy.length ? [[t.claim.usedBy, format.list(view.usedBy)] as [string, ReactNode]] : []
    ]
    const moving: Operation | undefined = useMoving(namespace, name)
    return (
        <>
            {moving ? <MoveProgress operation={moving}/> : null}
            <section className={o.box}><h2>{t.claim.title}</h2><dl className={o.facts}>{facts.map(([title, value]) => <div key={title} className={s.fact}><dt>{title}</dt><dd>{value}</dd></div>)}</dl></section>
            <Snapshots claim={object} grounds={grounds}/>
        </>
    )
}

/**
 * Beside the name on the page of a claim
 */
export function ClaimPageActs({object, onRemoved}: { object: KubeObject, onRemoved: () => void }) {
    return <ClaimActs object={object} claim={object} grounds={useGrounds()} onRemoved={onRemoved}/>
}

/**
 * The claims of a namespace by their name, for the lines of the list: those have the columns of the API only
 */
export const useClaims = (namespace: string): ListState => useList({path: pathOfKind(KINDS.claims, namespace)})
