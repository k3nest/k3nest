'use client'

import {useMemo, useState} from 'react'
import {Plus} from 'lucide-react'
import type {Reason} from 'shared'
import {quantityOf, type KubeObject} from 'shared/health'
import {reasonOf} from '../api/http'
import s from '../change/ChangeWindow.module.css'
import {useKindRight} from '../change/rights'
import {KINDS, pathOfKind} from '../data/kinds'
import type {ListState} from '../data/list'
import {orders, useList, useReachable} from '../data/store'
import {useWords, type Words} from '../i18n'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {Select} from '../parts/Select'
import {StatusMark} from '../parts/StatusMark'
import {Stepper} from '../parts/Stepper'
import {notice, tell} from '../shell/notice'
import {useGrounds, useSnapshots} from '../storage/asking'
import {restorationOf, restoredClaim, restoredName, sourceOf, stateOf, youngest, type Grounds, type Restoration} from '../storage/snapshots'
import {claimObject, claimProblem, isDefaultClass, MODES, servesMode} from './claim'

const NONE: readonly KubeObject[] = []

/**
 * Make a claim: an empty one, or one with the data of a snapshot, which says most of it. What somebody has chosen goes before what is
 * proposed
 * @param from the snapshot it begins with
 */
export function ClaimWindow({namespace, from: first = '', onClose}: { namespace: string, from?: string, onClose: () => void }) {
    const words: Words = useWords()
    const {t, reasons, format} = words
    const grounds: Grounds | undefined = useGrounds()
    const all: readonly KubeObject[] = grounds?.storageClasses ?? NONE
    const claims: ListState = useList({path: pathOfKind(KINDS.claims, namespace)})
    const snapshots: ListState = useSnapshots(namespace, grounds)
    const ready: KubeObject[] = useMemo(() => youngest((snapshots.items ?? []).filter((one: KubeObject) => stateOf(one).state === 'ready')), [snapshots.items])
    const usual: KubeObject | undefined = all.find(isDefaultClass)
    const [from, setFrom] = useState<string>(first)
    const [typed, setTyped] = useState<string>()
    const [chosenClass, setChosenClass] = useState<string>()
    const [chosenMode, setChosenMode] = useState<string>()
    const [chosenSize, setChosenSize] = useState<number>()
    const [tried, setTried] = useState<boolean>(false)
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const snapshot: KubeObject | undefined = ready.find(({metadata}: KubeObject) => metadata.name === from)
    //Somebody has deleted it while this window was open
    const gone: boolean = !!from && !!snapshots.items && !snapshot
    const restoring: Restoration | undefined = useMemo(() => snapshot && grounds && claims.items && restorationOf(snapshot, grounds, claims.items), [snapshot, grounds, claims.items])
    const name: string = typed ?? (restoring ? restoredName(restoring.source || from, claims.items ?? []) : '')
    const storageClass: string = chosenClass ?? restoring?.storageClass ?? ''
    const mode: string = chosenMode ?? restoring?.modes[0] ?? MODES[0]
    const least: number = restoring?.least ?? 1
    const size: number = Math.max(least, chosenSize ?? restoring?.size ?? 10)
    const used: KubeObject | undefined = storageClass ? all.find(({metadata}: KubeObject) => metadata.name === storageClass) : usual
    const problem: 'required' | 'name' | undefined = claimProblem(name)
    const taken: boolean = reason?.code === 'K8S_AlreadyExists'
    const changed: boolean = [typed, chosenClass, chosenMode, chosenSize].some((each: string | number | undefined) => each !== undefined)
    //Nobody can give the data of it
    const lost: boolean = !!restoring && !restoring.classes.length
    const waits: boolean = !!from && !restoring
    const choose = (next: string): void => {
        setFrom(next)
        for (const forget of [setTyped, setChosenClass, setChosenMode, setChosenSize]) forget(undefined)
        setReason(undefined)
    }
    const go = (): void => {
        setTried(true)
        if (problem || lost || waits) return
        setBusy(true)
        setReason(undefined)
        const done = (): void => {
            tell(restoring ? t.snapshots.restored(name.trim()) : t.creation.made(name.trim()))
            onClose()
        }
        const object: KubeObject = restoring ? restoredClaim(snapshot!, name.trim(), storageClass, restoring.exact ?? `${size}Gi`, chosenMode ? [chosenMode] : restoring.modes, restoring.volumeMode) : claimObject({name, namespace, storageClass, mode, size})
        orders().manager!.make(KINDS.claims, object).then(done, (error: unknown) => {
            const found: Reason = reasonOf(error)
            if (found.code === 'E_AUDIT' && found.params?.done) {
                notice.set(found)
                return done()
            }
            setReason(found)
            setBusy(false)
        })
    }
    const classes = restoring ? restoring.classes.map((id: string) => ({id, text: id})) : [{id: '', text: usual ? t.claim.usual(usual.metadata.name) : t.editor.byDefault}, ...all.map(({metadata}: KubeObject) => ({id: metadata.name, text: metadata.name}))]
    return (
        <Window open firm={busy || changed} onClose={() => busy || onClose()} title={first ? t.snapshots.restoreOf(first) : t.claim.create} width={520} foot={<div className={s.foot}><Push isDisabled={busy} onPress={onClose}>{t.action.cancel}</Push><Push look="main" isPending={busy} isDisabled={lost || waits} onPress={go}>{first ? t.snapshots.restoreGo : t.create.go}</Push></div>}>
            <form className={s.body} noValidate onSubmit={(event) => {
                event.preventDefault()
                if (!busy) go()
            }}>
                <button type="submit" hidden aria-hidden tabIndex={-1}/>
                {!first && (ready.length || from) ? <Select label={t.claim.from} value={from} onChange={choose} options={[{id: '', text: t.claim.empty}, ...ready.map((one: KubeObject) => ({id: one.metadata.name, text: t.claim.snapshot(one.metadata.name), note: [...sourceOf(one) ? [t.snapshots.of(sourceOf(one))] : [], format.date(one.metadata.creationTimestamp ?? 0)].join(' · ')}))]}/> : null}
                {gone ? <p className={s.warn} role="alert"><StatusMark mark="warning" size={15} silent/>{t.snapshots.gone}</p> : null}
                {restoring?.source ? <p className={s.text}>{t.snapshots.restoreText(restoring.source)}</p> : null}
                <div className={s.halves}>
                    <Field label={t.editor.name} code autoFocus autoComplete="off" value={name} onChange={(next: string) => {
                        setTyped(next)
                        if (taken) setReason(undefined)
                    }} wrong={taken ? t.create.taken : problem && (tried || problem !== 'required') ? t.editor.problem[problem] : undefined} note={t.editor.fixed}/>
                    <Field label={t.editor.namespace} code value={namespace} isReadOnly/>
                    <Select label={t.claim.storageClass} value={storageClass} onChange={setChosenClass} options={classes} disabled={lost}/>
                    <Select label={t.claim.mode} value={mode} onChange={setChosenMode} options={MODES.map((id: string) => ({id, text: t.claim.modeOf[id]}))}/>
                    {restoring?.exact ? <Field label={t.editor.size} code value={format.bytes(quantityOf(restoring.exact) ?? 0)} isReadOnly note={t.snapshots.exact}/> : <Stepper label={t.editor.size} value={size} onChange={setChosenSize} min={least} max={Math.max(10_000, least * 10)} unit="GiB" stacked/>}
                </div>
                {lost ? <p className={s.warn}><StatusMark mark="warning" size={15} silent/>{t.snapshots.lost}</p> : null}
                {used && !servesMode(used, mode) ? <p className={s.warn}><StatusMark mark="warning" size={15} silent/>{t.claim.onlyOne(used.metadata.name)}</p> : null}
                {grounds && !used && !lost ? <p className={s.warn}><StatusMark mark="warning" size={15} silent/>{t.claim.noClass}</p> : null}
                {used?.volumeBindingMode === 'WaitForFirstConsumer' ? <p className={s.text}>{t.claim.later}</p> : null}
                {reason && !taken ? <div className={s.refused} role="alert"><StatusMark mark="failed" size={15} silent/><p>{reasons.text(reason, words)}{reason.raw ? <small>{reason.raw}</small> : null}</p></div> : null}
            </form>
        </Window>
    )
}

/**
 * Make a claim for storage that no workload has asked for yet
 */
export function NewClaim({namespace, small}: { namespace: string, small: boolean }) {
    const {t} = useWords()
    const may: boolean = useKindRight(KINDS.claims, namespace, 'create')
    const reachable: boolean = useReachable('cluster')
    const [open, setOpen] = useState<boolean>(false)
    if (!may) return null
    return (
        <>
            {small ? <IconPush icon={Plus} size={20} label={t.claim.create} isDisabled={!reachable} onPress={() => setOpen(true)}/> : <Push look="main" icon={Plus} isDisabled={!reachable} onPress={() => setOpen(true)}>{t.claim.create}</Push>}
            {open ? <ClaimWindow namespace={namespace} onClose={() => setOpen(false)}/> : null}
        </>
    )
}
