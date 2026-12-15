'use client'

import {useMemo, useState} from 'react'
import {Camera, RotateCcw} from 'lucide-react'
import type {Reason} from 'shared'
import {quantityOf, type KubeObject} from 'shared/health'
import {addonsHref} from '../addons/catalogue'
import {SNAPSHOT_DEFINITION} from '../addons/catalogue'
import {reasonOf} from '../api/http'
import s from '../change/ChangeWindow.module.css'
import {useKindRight} from '../change/rights'
import {KINDS, pathOfKind} from '../data/kinds'
import type {ListState} from '../data/list'
import {orders, useList, useReachable} from '../data/store'
import {useWords, type Words} from '../i18n'
import {Link} from '../lib/Link'
import {ObjectActs} from '../lists/ObjectActs'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {Select} from '../parts/Select'
import {StatusMark} from '../parts/StatusMark'
import {tell} from '../shell/notice'
import type {Driver} from './drivers'
import {isName, isSize, restoredClaim, snapshotClassFor, snapshotDriverOf, snapshotName, snapshotOf} from './snapshots'

/**
 * The claims of a namespace that can have snapshots, with the driver of each: bound, of a class whose driver takes them
 */
function useSnapshotable(namespace: string): { claims: ListState, classes: ListState, able: { claim: KubeObject, driver: Driver }[] } {
    const claims: ListState = useList({path: pathOfKind(KINDS.claims, namespace)})
    const classes: ListState = useList({path: pathOfKind(KINDS.storageClasses)})
    const able = useMemo(() => (claims.items ?? []).flatMap((claim: KubeObject) => {
        const provisioner: string | undefined = (classes.items ?? []).find(({metadata}: KubeObject) => metadata.name === claim.spec?.storageClassName)?.provisioner as string | undefined
        const driver: Driver | undefined = snapshotDriverOf(provisioner)
        return driver && claim.status?.phase === 'Bound' ? [{claim, driver}] : []
    }), [claims.items, classes.items])
    return {claims, classes, able}
}

function Taking({namespace, onClose}: { namespace: string, onClose: () => void }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const definitions: ListState = useList({path: pathOfKind(KINDS.definitions), fieldSelector: `metadata.name=${SNAPSHOT_DEFINITION}`})
    const snapshotClasses: ListState = useList(definitions.items?.length ? {path: pathOfKind(KINDS.volumeSnapshotClasses)} : undefined)
    const {able} = useSnapshotable(namespace)
    const [claim, setClaim] = useState<string>('')
    const [name, setName] = useState<string>('')
    const [tried, setTried] = useState<boolean>(false)
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const chosen = able.find((one) => one.claim.metadata.name === claim) ?? able[0]
    const called: string = name.trim() || (chosen ? snapshotName(chosen.claim.metadata.name, new Date()) : '')
    const existing: KubeObject | undefined = chosen ? (snapshotClasses.items ?? []).find(({driver}: KubeObject) => driver === chosen.driver.provisioner) : undefined
    const missing: boolean = definitions.items?.length === 0
    const take = async (): Promise<void> => {
        setTried(true)
        if (!chosen || !isName(called)) return
        setBusy(true)
        setReason(undefined)
        try {
            const manager = orders().manager!
            //A class for its driver first, where there is none
            const snapshotClass: string = existing?.metadata.name ?? snapshotClassFor(chosen.driver).metadata.name
            if (!existing) await manager.make(KINDS.volumeSnapshotClasses, snapshotClassFor(chosen.driver))
            await manager.make(KINDS.volumeSnapshots, snapshotOf(namespace, called, chosen.claim.metadata.name, snapshotClass))
            tell(t.snapshots.taken(called))
            onClose()
        } catch (error: unknown) {
            setReason(reasonOf(error))
        } finally {
            setBusy(false)
        }
    }
    return (
        <Window open firm={busy} onClose={() => busy || onClose()} title={t.snapshots.take} width={520}
            foot={<div className={s.foot}><Push onPress={onClose}>{t.action.cancel}</Push>{missing || !able.length ? null : <Push look="main" isPending={busy} onPress={() => void take()}>{t.snapshots.takeGo}</Push>}</div>}>
            <div className={s.body}>
                {missing ? <p className={s.warn}><StatusMark mark="warning" size={15} silent/>{t.snapshots.missing} <Link href={addonsHref('snapshots')}>{t.addons.go}</Link></p>
                    : !able.length ? <p className={s.warn}><StatusMark mark="warning" size={15} silent/>{t.snapshots.none}</p> : (
                        <>
                            <Select label={t.snapshots.claim} value={chosen.claim.metadata.name} onChange={setClaim} options={able.map(({claim: one}) => ({id: one.metadata.name, text: one.metadata.name}))}/>
                            <Field label={t.editor.name} code autoComplete="off" value={name} placeholder={called} onChange={setName} wrong={tried && !isName(called) ? t.storage.wrong.name : undefined} note={t.editor.fixed}/>
                            <p className={s.text}>{existing ? t.snapshots.inClass(existing.metadata.name) : t.snapshots.newClass(snapshotClassFor(chosen.driver).metadata.name)}</p>
                        </>
                    )}
                {reason ? <div className={s.refused} role="alert"><StatusMark mark="failed" size={15} silent/><p>{reasons.text(reason, words)}{reason.raw ? <small>{reason.raw}</small> : null}</p></div> : null}
            </div>
        </Window>
    )
}

/**
 * Take a snapshot of a claim of the namespace
 */
export function NewSnapshot({namespace, small}: { namespace: string, small: boolean }) {
    const {t} = useWords()
    const may: boolean = useKindRight(KINDS.volumeSnapshots, namespace, 'create')
    const reachable: boolean = useReachable('cluster')
    const [open, setOpen] = useState<boolean>(false)
    if (!may) return null
    return (
        <>
            {small ? <IconPush icon={Camera} size={20} label={t.snapshots.take} isDisabled={!reachable} onPress={() => setOpen(true)}/> : <Push look="main" icon={Camera} isDisabled={!reachable} onPress={() => setOpen(true)}>{t.snapshots.take}</Push>}
            {open ? <Taking namespace={namespace} onClose={() => setOpen(false)}/> : null}
        </>
    )
}

function Restoring({snapshot, onClose}: { snapshot: KubeObject, onClose: () => void }) {
    const words: Words = useWords()
    const {t, reasons, format} = words
    const namespace: string = snapshot.metadata.namespace ?? ''
    const {claims, classes} = useSnapshotable(namespace)
    const sourceName: string = String((snapshot.spec?.source as { persistentVolumeClaimName?: string } | undefined)?.persistentVolumeClaimName ?? '')
    const source: KubeObject | undefined = claims.items?.find(({metadata}: KubeObject) => metadata.name === sourceName)
    const restoreSize: string | undefined = (snapshot.status as { restoreSize?: string } | undefined)?.restoreSize
    const requested: string | undefined = (source?.spec?.resources as { requests?: { storage?: string } } | undefined)?.requests?.storage
    //What the original asked for, where that holds the snapshot: NFS says the size of its archive, not of the volume
    const proposed: string = requested && (quantityOf(requested) ?? 0) >= (quantityOf(restoreSize) ?? 0) ? requested : restoreSize ?? requested ?? '1Gi'
    const least: number | undefined = quantityOf(restoreSize)
    const sourceClass: string = String(source?.spec?.storageClassName ?? '')
    const provisioner: string | undefined = (classes.items ?? []).find(({metadata}: KubeObject) => metadata.name === sourceClass)?.provisioner as string | undefined
    //A class of the same driver: the snapshot is the driver's
    const fitting: string[] = (classes.items ?? []).filter((one: KubeObject) => one.provisioner === provisioner).map(({metadata}: KubeObject) => metadata.name)
    const [name, setName] = useState<string>(`${sourceName || snapshot.metadata.name}-restored`.slice(0, 63))
    const [storageClass, setStorageClass] = useState<string>('')
    const [size, setSize] = useState<string>('')
    const [tried, setTried] = useState<boolean>(false)
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const chosenClass: string = storageClass || sourceClass || fitting[0] || ''
    const chosenSize: string = size.trim() || proposed
    const ready: boolean = (snapshot.status as { readyToUse?: boolean } | undefined)?.readyToUse === true
    const restore = async (): Promise<void> => {
        setTried(true)
        if (!isName(name) || !isSize(chosenSize) || (least !== undefined && (quantityOf(chosenSize) ?? 0) < least) || !chosenClass) return
        setBusy(true)
        setReason(undefined)
        try {
            await orders().manager!.make(KINDS.claims, restoredClaim(snapshot, name.trim(), chosenClass, chosenSize, (source?.spec?.accessModes as string[] | undefined) ?? ['ReadWriteOnce']))
            tell(t.snapshots.restored(name.trim()))
            onClose()
        } catch (error: unknown) {
            setReason(reasonOf(error))
        } finally {
            setBusy(false)
        }
    }
    return (
        <Window open firm={busy} onClose={() => busy || onClose()} title={t.snapshots.restoreOf(snapshot.metadata.name)} width={520}
            foot={<div className={s.foot}><Push onPress={onClose}>{t.action.cancel}</Push><Push look="main" isPending={busy} isDisabled={!ready} onPress={() => void restore()}>{t.snapshots.restoreGo}</Push></div>}>
            <div className={s.body}>
                {!ready ? <p className={s.warn}><StatusMark mark="warning" size={15} silent/>{t.snapshots.notReady}</p> : null}
                <p className={s.text}>{t.snapshots.restoreText(sourceName)}</p>
                <Field label={t.snapshots.newName} code autoFocus autoComplete="off" value={name} onChange={setName} wrong={tried && !isName(name) ? t.storage.wrong.name : undefined}/>
                <Select label={t.claim.storageClass} value={chosenClass} onChange={setStorageClass} options={(fitting.length ? fitting : chosenClass ? [chosenClass] : []).map((id: string) => ({id, text: id}))}/>
                <Field label={t.editor.size} code autoComplete="off" value={size} placeholder={proposed} onChange={setSize} wrong={tried && (!isSize(chosenSize) || (least !== undefined && (quantityOf(chosenSize) ?? 0) < least)) ? t.snapshots.wrongSize : undefined} note={least !== undefined ? t.snapshots.sizeNote(format.bytes(least)) : undefined}/>
                {reason ? <div className={s.refused} role="alert"><StatusMark mark="failed" size={15} silent/><p>{reasons.text(reason, words)}{reason.raw ? <small>{reason.raw}</small> : null}</p></div> : null}
            </div>
        </Window>
    )
}

/**
 * What can be done with one snapshot of the list: make a claim of it, and what can be done with any object
 */
export function SnapshotActs({object}: { object: Pick<KubeObject, 'metadata'> }) {
    const {t} = useWords()
    const namespace: string = object.metadata.namespace ?? ''
    const may: boolean = useKindRight(KINDS.claims, namespace, 'create')
    const snapshots: ListState = useList({path: pathOfKind(KINDS.volumeSnapshots, namespace)})
    const [open, setOpen] = useState<boolean>(false)
    const snapshot: KubeObject | undefined = snapshots.items?.find(({metadata}: KubeObject) => metadata.name === object.metadata.name)
    return (
        <>
            {may && snapshot ? <IconPush icon={RotateCcw} size={15} label={t.snapshots.restoreOf(object.metadata.name)} onPress={() => setOpen(true)}/> : null}
            <ObjectActs kind={KINDS.volumeSnapshots} line object={object}/>
            {open && snapshot ? <Restoring snapshot={snapshot} onClose={() => setOpen(false)}/> : null}
        </>
    )
}
