'use client'

import {useState} from 'react'
import {Plus} from 'lucide-react'
import type {Reason} from 'shared'
import type {KubeObject} from 'shared/health'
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
import {claimObject, claimProblem, isDefaultClass, MODES, servesMode} from './claim'
import {useNamespaces, usualNamespace} from './where'

function Filling({namespace: given, onClose}: { namespace: string | undefined, onClose: () => void }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const namespaces: string[] = useNamespaces(false)
    const [place, setPlace] = useState<string>()
    const namespace: string = given ?? usualNamespace(place, namespaces)
    const classes: ListState = useList({path: pathOfKind(KINDS.storageClasses)})
    const all: KubeObject[] = classes.items ?? []
    const usual: KubeObject | undefined = all.find(isDefaultClass)
    const [name, setName] = useState<string>('')
    const [storageClass, setStorageClass] = useState<string>('')
    const [mode, setMode] = useState<string>(MODES[0])
    const [size, setSize] = useState<number>(10)
    const [tried, setTried] = useState<boolean>(false)
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const used: KubeObject | undefined = storageClass ? all.find(({metadata}: KubeObject) => metadata.name === storageClass) : usual
    const problem: 'required' | 'name' | undefined = claimProblem(name)
    const taken: boolean = reason?.code === 'K8S_AlreadyExists'
    const typed: boolean = !!name || size !== 10
    const go = (): void => {
        setTried(true)
        if (problem || !namespace) return
        setBusy(true)
        setReason(undefined)
        const done = (): void => {
            tell(t.creation.made(name.trim()))
            onClose()
        }
        orders().manager!.make(KINDS.claims, claimObject({name, namespace, storageClass, mode, size})).then(done, (error: unknown) => {
            const found: Reason = reasonOf(error)
            if (found.code === 'E_AUDIT' && found.params?.done) {
                notice.set(found)
                return done()
            }
            setReason(found)
            setBusy(false)
        })
    }
    return (
        <Window open firm={busy || typed} onClose={() => busy || onClose()} title={t.claim.title} width={520} foot={<div className={s.foot}><Push onPress={onClose}>{t.action.cancel}</Push><Push look="main" isPending={busy} onPress={go}>{t.create.go}</Push></div>}>
            <form className={s.body} noValidate onSubmit={(event) => {
                event.preventDefault()
                if (!busy) go()
            }}>
                <button type="submit" hidden aria-hidden tabIndex={-1}/>
                <div className={s.halves}>
                    <Field label={t.editor.name} code autoFocus autoComplete="off" value={name} onChange={(next: string) => {
                        setName(next)
                        if (taken) setReason(undefined)
                    }} wrong={taken ? t.create.taken : problem && (tried || problem !== 'required') ? t.editor.problem[problem] : undefined} note={t.editor.fixed}/>
                    {given ? <Field label={t.editor.namespace} code value={given} isReadOnly/> : <Select label={t.editor.namespace} value={namespace} onChange={setPlace} options={namespaces.map((id: string) => ({id, text: id}))}/>}
                    <Select label={t.claim.storageClass} value={storageClass} onChange={setStorageClass} options={[{id: '', text: usual ? t.claim.usual(usual.metadata.name) : t.editor.byDefault}, ...all.map(({metadata}: KubeObject) => ({id: metadata.name, text: metadata.name}))]}/>
                    <Select label={t.claim.mode} value={mode} onChange={setMode} options={MODES.map((id: string) => ({id, text: t.claim.modeOf[id]}))}/>
                    <Stepper label={t.editor.size} value={size} onChange={setSize} min={1} max={10_000} unit="GiB" stacked/>
                </div>
                {used && !servesMode(used, mode) ? <p className={s.warn}><StatusMark mark="warning" size={15} silent/>{t.claim.onlyOne(used.metadata.name)}</p> : null}
                {classes.items && !used ? <p className={s.warn}><StatusMark mark="warning" size={15} silent/>{t.claim.noClass}</p> : null}
                {used?.volumeBindingMode === 'WaitForFirstConsumer' ? <p className={s.text}>{t.claim.later}</p> : null}
                {reason && !taken ? <div className={s.refused} role="alert"><StatusMark mark="failed" size={15} silent/><p>{reasons.text(reason, words)}{reason.raw ? <small>{reason.raw}</small> : null}</p></div> : null}
            </form>
        </Window>
    )
}

/**
 * Make a claim for storage that no workload has asked for yet
 */
export function NewClaim({namespace, small}: { namespace: string | undefined, small: boolean }) {
    const {t} = useWords()
    const may: boolean = useKindRight(KINDS.claims, namespace, 'create')
    const reachable: boolean = useReachable('cluster')
    const [open, setOpen] = useState<boolean>(false)
    if (!may) return null
    return (
        <>
            {small ? <IconPush icon={Plus} size={20} label={t.claim.title} isDisabled={!reachable} onPress={() => setOpen(true)}/> : <Push look="main" icon={Plus} isDisabled={!reachable} onPress={() => setOpen(true)}>{t.claim.title}</Push>}
            {open ? <Filling namespace={namespace} onClose={() => setOpen(false)}/> : null}
        </>
    )
}
