'use client'

import {useState, type ReactNode} from 'react'
import {ArrowRightLeft, Camera, Scaling, type LucideIcon} from 'lucide-react'
import type {NodeView, Operation, Reason} from 'shared'
import {quantityOf, type KubeObject} from 'shared/health'
import {addonsHref} from '../addons/catalogue'
import {reasonOf} from '../api/http'
import s from '../change/ChangeWindow.module.css'
import {Conflict} from '../change/orders'
import {useKindRight} from '../change/rights'
import {keyOfKind, KINDS} from '../data/kinds'
import {orders, useNodes, useOperations, usePermission, useReachable} from '../data/store'
import {useWords, type Words} from '../i18n'
import {Link, useGo} from '../lib/Link'
import {roomy, useScreen} from '../lib/size'
import {ObjectActs} from '../lists/ObjectActs'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {Stepper} from '../parts/Stepper'
import {objectHref} from '../shell/nav'
import {tell} from '../shell/notice'
import {isOver} from '../nodes/state'
import {classOfClaim, grownClaim, growthOf, isRefused, moveOf, sizesOf, type Barrier, type Refusal} from './claims'
import {MoveWindow} from './MoveWindow'
import {isName, snapshotName, snapshotOf, snapshotWay, type Grounds} from './snapshots'

/**
 * Why something cannot be done with a claim, and the way to where it can be changed
 */
export function Hindered({claim, not}: { claim: KubeObject, not: Barrier }) {
    const {t} = useWords()
    return <>{t.claim.not[not](classOfClaim(claim))}{not === 'absent' ? <> <Link href={addonsHref('snapshots')} className={s.away}>{t.addons.go}</Link></> : null}</>
}

export function Refused({reason}: { reason: Reason }) {
    const words: Words = useWords()
    return <div className={s.refused} role="alert"><StatusMark mark="failed" size={15} silent/><p>{words.reasons.text(reason, words)}{reason.raw ? <small>{reason.raw}</small> : null}</p></div>
}

function HinderedWindow({title, claim, not, onClose}: { title: string, claim: KubeObject, not: Barrier, onClose: () => void }) {
    const {t} = useWords()
    return <Window open onClose={onClose} title={title} width={460} foot={<div className={s.foot}><Push onPress={onClose}>{t.action.close}</Push></div>}><div className={s.body}><p className={s.warn}><StatusMark mark="warning" size={15} silent/><span><Hindered claim={claim} not={not}/></span></p></div></Window>
}

/**
 * Take a snapshot of a claim
 */
export function TakeWindow({claim, way: {className, make}, onClose, onTaken}: { claim: KubeObject, way: { className: string, make?: KubeObject }, onClose: () => void, onTaken?: () => void }) {
    const {t} = useWords()
    const {name: of, namespace = ''} = claim.metadata
    const [name, setName] = useState<string>(() => snapshotName(of, new Date()))
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const taken: boolean = reason?.code === 'K8S_AlreadyExists'
    const take = async (): Promise<void> => {
        if (!isName(name) || busy) return
        setBusy(true)
        setReason(undefined)
        try {
            const manager = orders().manager!
            //A class for its driver first, where there is none. Somebody may have been faster
            if (make) await manager.make(KINDS.volumeSnapshotClasses, make).catch((error: unknown) => {
                if (reasonOf(error).code !== 'K8S_AlreadyExists') throw error
            })
            await manager.make(KINDS.volumeSnapshots, snapshotOf(namespace, name.trim(), of, className))
            tell(t.snapshots.taken(name.trim()))
            onClose()
            onTaken?.()
        } catch (error: unknown) {
            setReason(reasonOf(error))
            setBusy(false)
        }
    }
    return (
        <Window open firm={busy} onClose={() => busy || onClose()} title={t.snapshots.takeOf(of)} width={480} foot={<div className={s.foot}><Push isDisabled={busy} onPress={onClose}>{t.action.cancel}</Push><Push look="main" isPending={busy} onPress={() => void take()}>{t.snapshots.takeGo}</Push></div>}>
            <form className={s.body} noValidate onSubmit={(event) => {
                event.preventDefault()
                void take()
            }}>
                <button type="submit" hidden aria-hidden tabIndex={-1}/>
                <Field label={t.snapshots.name} code autoFocus autoComplete="off" value={name} onChange={(next: string) => {
                    setName(next)
                    if (taken) setReason(undefined)
                }} wrong={taken ? t.create.taken : isName(name) ? undefined : t.storage.wrong.name}/>
                <p className={s.text}>{make ? t.snapshots.newClass(className) : t.snapshots.inClass(className)}</p>
                {reason && !taken ? <Refused reason={reason}/> : null}
            </form>
        </Window>
    )
}

/**
 * Let a claim grow, from what this person has seen: what somebody else has asked for in the meantime is not undone
 */
function GrowWindow({claim: now, least: first, onClose}: { claim: KubeObject, least: number, onClose: () => void }) {
    const {t, format} = useWords()
    const [{claim, least}] = useState<{ claim: KubeObject, least: number }>({claim: now, least: first})
    const {name} = claim.metadata
    const [size, setSize] = useState<number>(least)
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const [clash, setClash] = useState<boolean>(false)
    const {asked, given} = sizesOf(claim)
    const grow = async (): Promise<void> => {
        if (busy) return
        setBusy(true)
        setReason(undefined)
        try {
            await orders().manager!.alter(KINDS.claims, claim, grownClaim(claim, size))
            tell(t.claim.grown(name, `${size} GiB`))
            onClose()
        } catch (error: unknown) {
            if (error instanceof Conflict) setClash(true)
            else setReason(reasonOf(error))
            setBusy(false)
        }
    }
    return (
        <Window open firm={busy} onClose={() => busy || onClose()} title={t.claim.growOf(name)} width={440} foot={<div className={s.foot}><Push isDisabled={busy} onPress={onClose}>{t.action.cancel}</Push><Push look="main" isPending={busy} isDisabled={clash} onPress={() => void grow()}>{t.claim.grow}</Push></div>}>
            <div className={s.body}>
                <p className={s.text}>{t.claim.sizeNow(format.bytes(quantityOf(given ?? asked) ?? 0))}</p>
                <Stepper label={t.claim.sizeNext} value={size} onChange={setSize} min={least} max={Math.max(10_000, least * 10)} unit="GiB" stacked/>
                <p className={s.text}>{t.claim.growNote}</p>
                {clash ? <p className={s.warn} role="alert"><StatusMark mark="warning" size={15} silent/>{t.change.conflict}</p> : reason ? <Refused reason={reason}/> : null}
            </div>
        </Window>
    )
}

/**
 * The operation that moves a claim now, or waits for somebody to decide about it
 */
export function useMoving(namespace: string | undefined, name: string): Operation | undefined {
    return useOperations().find((operation: Operation) => operation.claim?.name === name && operation.claim.namespace === namespace && !isOver(operation))
}

type What = 'snapshot' | 'grow' | 'move'

/**
 * What can be done with a claim, in its line of the list and on its page. What its storage cannot do is shown as such, and says why when
 * it is pressed (as Kuboard v3 shows it, user's wish, 2026-12-18)
 * @param claim nothing: not read yet
 */
export function ClaimActs({object, claim, grounds, line, onRemoved}: { object: Pick<KubeObject, 'metadata'>, claim: KubeObject | undefined, grounds: Grounds | undefined, line?: boolean, onRemoved?: () => void }) {
    const {t} = useWords()
    const go = useGo()
    const {name, namespace} = object.metadata
    const takes: boolean = useKindRight(KINDS.volumeSnapshots, namespace, 'create')
    const grows: boolean = useKindRight(KINDS.claims, namespace, 'update')
    const reachable: boolean = useReachable('cluster')
    const small: boolean = !roomy(useScreen())
    const moves: boolean = usePermission('volumes.move') && !!orders().volumes
    const nodes: NodeView[] = useNodes()
    const moving: boolean = !!useMoving(namespace, name)
    const [open, setOpen] = useState<What>()
    const close = (): void => setOpen(undefined)
    const toPage = (): void => go(objectHref(keyOfKind(KINDS.claims), namespace, name))
    const ready: boolean = !!claim && !!grounds
    const way: ReturnType<typeof snapshotWay> | undefined = claim && grounds && snapshotWay(claim, grounds)
    const growth: { least: number } | Refusal | undefined = claim && grounds && growthOf(claim, grounds.storageClasses)
    const move: Refusal | undefined = claim && grounds && moveOf(claim, grounds.storageClasses, nodes.filter(({installation}: NodeView) => installation === 'installed').length - 1, moving)
    const button = (what: What, icon: LucideIcon, text: string, label: string, off: boolean): ReactNode => line
        ? <IconPush icon={icon} size={15} label={label} off={off} isDisabled={!reachable || !ready} onPress={() => setOpen(what)}/>
        : small ? <IconPush icon={icon} size={19} label={label} off={off} isDisabled={!reachable || !ready} onPress={() => setOpen(what)}/>
            : <Push icon={icon} off={off} isDisabled={!reachable || !ready} onPress={() => setOpen(what)}>{text}</Push>
    return (
        <>
            {line && takes ? button('snapshot', Camera, t.snapshots.take, t.snapshots.takeOf(name), !!way && isRefused(way)) : null}
            {grows ? button('grow', Scaling, t.claim.grow, t.claim.growOf(name), !!growth && isRefused(growth)) : null}
            {moves ? button('move', ArrowRightLeft, t.claim.move, t.claim.moveOf(name), !!move) : null}
            <ObjectActs kind={KINDS.claims} object={object} line={line} onRemoved={onRemoved}/>
            {open === 'move' && claim ? move ? <HinderedWindow title={t.claim.moveOf(name)} claim={claim} not={move.not} onClose={close}/> : <MoveWindow claim={claim} onClose={close} onOrdered={line ? toPage : undefined}/> : null}
            {!open || open === 'move' || !claim || !way || !growth ? null : open === 'snapshot' ? isRefused(way) ? <HinderedWindow title={t.snapshots.takeOf(name)} claim={claim} not={way.not} onClose={close}/>
                //Its page is where one sees what becomes of it
                : <TakeWindow claim={claim} way={way} onClose={close} onTaken={toPage}/>
                : isRefused(growth) ? <HinderedWindow title={t.claim.growOf(name)} claim={claim} not={growth.not} onClose={close}/> : <GrowWindow claim={claim} least={growth.least} onClose={close}/>}
        </>
    )
}
