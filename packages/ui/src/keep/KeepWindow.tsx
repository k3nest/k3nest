'use client'

import {useEffect, useMemo, useState, type ReactNode} from 'react'
import {Plus, X} from 'lucide-react'
import type {Reason} from 'shared'
import type {KubeObject} from 'shared/health'
import {reasonOf} from '../api/http'
import {Conflict} from '../change/orders'
import {changesBetween} from '../change/patch'
import {useNamespaces, usualNamespace} from '../create/where'
import {keyOfKind, pathOfKind} from '../data/kinds'
import type {Manager} from '../data/model'
import {orders, useReachable} from '../data/store'
import {useWords, type Words} from '../i18n'
import {useGo} from '../lib/Link'
import {Check} from '../parts/Check'
import {Choice} from '../parts/Choice'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {Select} from '../parts/Select'
import {StatusMark} from '../parts/StatusMark'
import {TextCell} from '../parts/TextCell'
import {confirmed} from '../session/Confirm'
import {objectHref} from '../shell/nav'
import {notice, tell} from '../shell/notice'
import {keeping, KEPT, type Keep} from './keeping'
import {entriesIn, entry, joined, keepFrom, keepObject, keepProblems, keptMap, newKeep, secretChanges, type Entry, type Form, type KeepDraft, type KeepProblem} from './model'
import s from './KeepWindow.module.css'

/**
 * The address of Docker Hub is one that nobody guesses
 */
const HUB: string = 'https://index.docker.io/v1/'

const FORMS: readonly Form[] = ['entries', 'registry', 'tls']

/**
 * Names with values of any length
 */
function Entries({entries, problems, tried, onChange}: { entries: Entry[], problems: Record<string, KeepProblem>, tried: boolean, onChange: (entries: Entry[]) => void }) {
    const {t, format} = useWords()
    const [pasting, setPasting] = useState<string>()
    const found: Entry[] = pasting === undefined ? [] : entriesIn(pasting)
    return (
        <section className={s.entries}>
            <header><h3>{t.keep.data}</h3>{pasting === undefined ? <Push small look="quiet" onPress={() => setPasting('')}>{t.keep.paste}</Push> : null}</header>
            {pasting === undefined ? null : (
                <div className={s.paste}>
                    <p className={s.note}>{t.keep.pasteNote}</p>
                    <TextCell label={t.keep.paste} lines value={pasting} placeholder={'mode=production\nlevel=info'} onChange={setPasting}/>
                    <div className={s.ways}><Push small onPress={() => setPasting(undefined)}>{t.action.cancel}</Push><Push small look="main" isDisabled={!found.length} onPress={() => {
                        onChange(joined(entries, found))
                        setPasting(undefined)
                    }}>{t.keep.take(found.length)}</Push></div>
                </div>
            )}
            {entries.map((each: Entry, i: number) => {
                const problem: KeepProblem | undefined = problems[`entry.${each.key}`]
                const put = (next: Partial<Entry>): void => onChange(entries.with(i, {...each, ...next}))
                return (
                    <div key={each.key} className={s.entry}>
                        <TextCell label={t.editor.key} placeholder={t.keep.keyHint} value={each.name} disabled={each.binary !== undefined} wrong={!!problem && (tried || problem !== 'required')} onChange={(name: string) => put({name})}/>
                        {each.binary === undefined ? <TextCell label={t.editor.value} placeholder={t.editor.value} lines value={each.value} onChange={(value: string) => put({value})}/> : <span className={s.binary}>{t.object.binary(format.bytes(each.binary))}</span>}
                        <IconPush icon={X} size={16} label={t.create.drop(each.name)} onPress={() => onChange(entries.toSpliced(i, 1))}/>
                        {problem && (tried || problem !== 'required') ? <p className={s.wrong}>{t.keep.problem[problem]}</p> : null}
                    </div>
                )
            })}
            <div><Push small look="quiet" icon={Plus} onPress={() => onChange([...entries, entry()])}>{t.keep.add}</Push></div>
            {problems.size ? <p className={s.wrong}>{t.keep.problem[problems.size]}</p> : null}
        </section>
    )
}

function Filling({keep, base, first, onClose}: { keep: Keep, base?: KubeObject, first: KeepDraft, onClose: () => void }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const go = useGo()
    const {kind} = keep
    const namespaces: string[] = useNamespaces(false)
    const [place, setPlace] = useState<string>()
    const namespace: string = keep.namespace ?? usualNamespace(place, namespaces)
    const [draft, setDraft] = useState<KeepDraft>(first)
    const [tried, setTried] = useState<boolean>(false)
    const [busy, setBusy] = useState<boolean>(false)
    const [leaving, setLeaving] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const [clash, setClash] = useState<boolean>(false)
    const reachable: boolean = useReachable('cluster')
    const problems: Record<string, KeepProblem> = useMemo(() => keepProblems(draft), [draft])
    const put = (next: Partial<KeepDraft>): void => {
        setDraft({...draft, ...next})
        setReason(undefined)
    }
    const wrong = (field: string): string | undefined => {
        const problem: KeepProblem | undefined = problems[field]
        if (field === 'name' && reason?.code === 'K8S_AlreadyExists') return t.create.taken
        return problem && (tried || problem !== 'required') ? t.keep.problem[problem] : undefined
    }
    const manager: Manager = orders().manager!
    const write = async (): Promise<boolean> => {
        if (!base) return await manager.make(KEPT[kind], keepObject(kind, namespace, draft)).then(() => true)
        if (kind === 'ConfigMap') {
            const next: KubeObject = keptMap(base, draft)
            return !!changesBetween(base, next).length && await manager.alter(KEPT[kind], base, next).then(() => true)
        }
        const {set, drop} = secretChanges(base, draft)
        const fixed: boolean = draft.fixed && !base.immutable
        return !!(Object.keys(set).length || drop.length || fixed) && await manager.alterSecret(base, set, drop, fixed).then(() => true)
    }
    const save = async (): Promise<void> => {
        setTried(true)
        if (Object.keys(problems).length || !namespace) return
        setBusy(true)
        setReason(undefined)
        setClash(false)
        const name: string = draft.name.trim()
        let said: string | undefined
        try {
            said = !await write() ? t.keep.same : base ? t.editor.saved : t.creation.made(name)
        } catch (error) {
            const found: Reason = reasonOf(error)
            if (error instanceof Conflict || found.code !== 'E_AUDIT' || !found.params?.done) {
                setBusy(false)
                return error instanceof Conflict ? setClash(true) : setReason(found)
            }
            //It is there all the same: doing it again would only find it taken
            notice.set(found)
        }
        if (said) tell(said)
        onClose()
        if (base) return
        if (keep.onMade) keep.onMade(name)
        else if (location.pathname !== '/config/') go(objectHref(keyOfKind(KEPT[kind]), namespace, name))
    }
    const leave = (): void => busy ? undefined : draft === first ? onClose() : setLeaving(true)
    const foot: ReactNode = leaving ? <><span className={s.ask}>{t.keep.leave}</span><Push onPress={() => setLeaving(false)}>{t.editor.back}</Push><Push look="danger" onPress={onClose}>{t.editor.discard}</Push></>
        : clash ? <><Push onPress={onClose}>{t.action.cancel}</Push></>
            : <><Push onPress={leave}>{t.action.cancel}</Push><Push look="main" isPending={busy} isDisabled={!reachable} onPress={() => void save()}>{base ? t.editor.save : t.create.go}</Push></>
    const secret: boolean = kind === 'Secret'
    return (
        <Window open firm={busy || draft !== first} onClose={leave} title={base ? t.editor.title(draft.name) : t.keep.title[kind]} width={860} tall foot={<div className={s.foot}>{foot}</div>}>
            <div className={s.body} inert={busy}>
                <div className={s.top}>
                    <Field label={t.editor.name} code autoFocus={!base} autoComplete="off" value={draft.name} isReadOnly={!!base} onChange={(name: string) => put({name})} wrong={wrong('name')} note={t.editor.fixed}/>
                    {base || keep.namespace ? <Field label={t.editor.namespace} code value={namespace} isReadOnly/>
                        : <Select label={t.editor.namespace} value={namespace} onChange={setPlace} options={namespaces.map((id: string) => ({id, text: id}))}/>}
                </div>
                {secret && !base && !keep.form ? <div className={s.kinds}><p>{t.editor.kind}</p><Choice<Form> label={t.editor.kind} value={draft.form} onChange={(form: Form) => put({form})} options={FORMS.map((id: Form) => ({id, text: t.keep.form[id]}))}/><p className={s.note}>{t.keep.formNote[draft.form]}</p></div> : null}
                {secret && base ? <p className={s.note}>{t.keep.seen}</p> : null}
                {draft.form === 'registry' ? (
                    <>
                        <div className={s.server}><Field label={t.keep.server} code autoComplete="off" value={draft.server} placeholder="registry.example.com" onChange={(server: string) => put({server})} wrong={wrong('server')} note={t.keep.serverNote}/><Push small look="quiet" onPress={() => put({server: HUB})}>Docker Hub</Push></div>
                        <div className={s.top}><Field label={t.keep.user} code autoComplete="off" value={draft.user} onChange={(user: string) => put({user})} wrong={wrong('user')}/><Field label={t.keep.password} type="password" autoComplete="new-password" value={draft.password} onChange={(password: string) => put({password})} wrong={wrong('password')}/></div>
                    </>
                ) : draft.form === 'tls' ? (['certificate', 'secretKey'] as const).map((field) => (
                    <div key={field} className={s.file}>
                        <p>{t.keep[field]}</p>
                        <TextCell label={t.keep[field]} lines value={draft[field]} wrong={!!wrong(field)} placeholder={field === 'certificate' ? '-----BEGIN CERTIFICATE-----' : '-----BEGIN PRIVATE KEY-----'} onChange={(value: string) => put({[field]: value})}/>
                        {wrong(field) ? <p className={s.wrong}>{wrong(field)}</p> : null}
                    </div>
                )) : <Entries entries={draft.entries} problems={problems} tried={tried} onChange={(entries: Entry[]) => put({entries})}/>}
                <Check label={base ? t.keep.fix : t.keep.fixed} note={t.keep.fixedNote} value={draft.fixed} onChange={(fixed: boolean) => put({fixed})}/>
                {clash ? <p className={s.refused} role="alert"><StatusMark mark="failed" size={15} silent/>{t.keep.clash}</p> : null}
                {/* What Kubernetes says word for word could hold a value */}
                {reason && reason.code !== 'K8S_AlreadyExists' ? <div className={s.refused} role="alert"><StatusMark mark="failed" size={15} silent/><p>{reasons.text(reason, words)}{!secret && reason.raw ? <small>{reason.raw}</small> : null}</p></div> : null}
            </div>
        </Window>
    )
}

/**
 * Read the one that is to be changed. Reading a Secret is written into the audit log, and may ask for the password
 */
function Reading({keep, name, onClose}: { keep: Keep, name: string, onClose: () => void }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const {kind, namespace} = keep
    const [object, setObject] = useState<KubeObject>()
    const [reason, setReason] = useState<Reason>()
    useEffect(() => {
        let wanted: boolean = true
        const read = (): Promise<KubeObject> => orders().read(pathOfKind(KEPT[kind], namespace, name))
        const found: Promise<KubeObject | undefined> = kind === 'Secret' ? confirmed(read) : read()
        found.then((one: KubeObject | undefined) => {
            if (!wanted) return
            if (one) setObject(one)
            else onClose()
        }, (error: unknown) => wanted && setReason(reasonOf(error)))
        return () => {
            wanted = false
        }
    }, [kind, namespace, name]) // eslint-disable-line react-hooks/exhaustive-deps
    const first: KeepDraft | undefined = useMemo(() => object && keepFrom(kind, object), [object, kind])
    if (object && first && !object.immutable) return <Filling keep={keep} base={object} first={first} onClose={onClose}/>
    return <Window open onClose={onClose} title={t.editor.title(name)} width={860} foot={<div className={s.foot}><Push onPress={onClose}>{t.action.close}</Push></div>}><p className={s.note} role="status">{reason ? reasons.text(reason, words) : object ? t.keep.isFixed : t.lists.reading}</p></Window>
}

export default function KeepWindow() {
    const keep: Keep | undefined = keeping.use()
    if (!keep || !orders().manager) return null
    const close = (): void => keeping.set(undefined)
    return keep.name ? <Reading key={`${keep.kind}/${keep.namespace}/${keep.name}`} keep={keep} name={keep.name} onClose={close}/> : <New key={`${keep.kind}/${keep.form}`} keep={keep} onClose={close}/>
}

function New({keep, onClose}: { keep: Keep, onClose: () => void }) {
    const [first] = useState<KeepDraft>(() => newKeep(keep.form ?? 'entries'))
    return <Filling keep={keep} first={first} onClose={onClose}/>
}
