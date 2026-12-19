'use client'

import {useCallback, useEffect, useMemo, useState, type ReactNode} from 'react'
import {KeyRound, Plus, ShieldCheck, Trash2} from 'lucide-react'
import type {Reason, Role} from 'shared'
import type {Access, FoundUser, UsersView, UserView} from 'shared/access'
import {SYSTEM_NAMESPACES} from 'shared/credentials'
import type {KubeObject} from 'shared/health'
import {reasonOf} from '../api/http'
import {KINDS, pathOfKind} from '../data/kinds'
import {orders, useList, useNoCluster, useReachable} from '../data/store'
import {useWords} from '../i18n'
import {DataTable, type Column, type Row} from '../lists/DataTable'
import {Check} from '../parts/Check'
import {Choice} from '../parts/Choice'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {Exposure} from '../security/Exposure'
import {Refused} from '../session/Card'
import {Refusal, useAgain} from '../session/again'
import {Page} from '../shell/Page'
import {tell} from '../shell/notice'
import p from '../network/Network.module.css'
import s from './Users.module.css'

const ROLES: readonly Role[] = ['viewer', 'operator', 'administrator']

/**
 * How long nothing is typed before the LDAP server is asked, in milliseconds
 */
const PAUSE: number = 350

/**
 * What somebody may do: a role, and for an operator the namespaces
 */
function Rights({value, onChange}: { value: Access, onChange: (value: Access) => void }) {
    const {t} = useWords()
    const spaces = useList({path: pathOfKind(KINDS.namespaces)})
    const none: boolean = useNoCluster()
    const reachable: boolean = useReachable('cluster') && !none
    const there: string[] = (spaces.items ?? []).map(({metadata}: KubeObject) => metadata.name).filter((name: string) => !SYSTEM_NAMESPACES.includes(name))
    //One that was given before and is gone can be taken away all the same
    const [given] = useState<readonly string[]>(value.namespaces)
    const names: string[] = [...new Set([...there, ...given])].sort()
    return (
        <>
            <div className={s.role}>
                <span className={s.label}>{t.users.role}</span>
                <Choice<Role> wide label={t.users.role} value={value.role} onChange={(role: Role) => onChange({...value, role})} options={ROLES.map((id: Role) => ({id, text: t.role[id]}))}/>
                <p className={s.dim}>{t.users.roleNote[value.role]}</p>
            </div>
            {value.role === 'operator' ? (
                <div className={s.role} role="group" aria-label={t.users.namespaces}>
                    <span className={s.label}>{t.users.namespaces}</span>
                    {names.length ? (
                        <div className={s.spaces}>
                            {names.map((name: string) => <Check key={name} label={name} note={spaces.items && !there.includes(name) ? t.users.gone : undefined} value={value.namespaces.includes(name)} onChange={(on: boolean) => onChange({...value, namespaces: on ? [...value.namespaces, name] : value.namespaces.filter((one: string) => one !== name)})}/>)}
                        </div>
                    ) : <p role="status">{spaces.items ? t.users.noNamespaces : reachable ? t.lists.reading : t.users.unreadable}</p>}
                    <p className={s.dim}>{t.users.namespacesNote}</p>
                    <Exposure spaces={spaces.items ?? []} chosen={value.namespaces}/>
                </div>
            ) : null}
        </>
    )
}

/**
 * A form in a window, with the password of who is signed in where it has to be typed again
 */
function Asking({title, go, ready = true, look = 'main', act, done, onClose, children}: { title: string, go: string, ready?: boolean, look?: 'main' | 'danger', act: () => Promise<void>, done: string, onClose: (done: boolean) => void, children: ReactNode }) {
    const {t} = useWords()
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const again = useAgain('users.manage')
    const send = (): void => {
        setBusy(true)
        setReason(undefined)
        again.send(act).then(() => {
            tell(done)
            onClose(true)
        }, (error: unknown) => {
            setBusy(false)
            if (!(error instanceof Refusal)) setReason(reasonOf(error))
        })
    }
    const able: boolean = ready && !again.missing
    return (
        <Window open firm alert={look === 'danger'} onClose={() => busy || onClose(false)} title={title} width={520} foot={
            <form className={s.form} onSubmit={(event) => {
                event.preventDefault()
                if (able && !busy) send()
            }}>
                {again.field}
                <Refused reason={reason}/>
                <div className={s.foot}><Push isDisabled={busy} onPress={() => onClose(false)}>{t.action.cancel}</Push><Push look={look} type="submit" isDisabled={!able} isPending={busy}>{go}</Push></div>
            </form>
        }>
            <div className={s.form}>{children}</div>
        </Window>
    )
}

/**
 * An account of the LDAP server outside, found by a part of its name
 */
function Finding({known, chosen, onChoose}: { known: ReadonlySet<string>, chosen: FoundUser | undefined, onChoose: (user: FoundUser | undefined) => void }) {
    const {t} = useWords()
    const [text, setText] = useState<string>('')
    const [found, setFound] = useState<FoundUser[]>()
    const [reason, setReason] = useState<Reason>()
    useEffect(() => {
        setFound(undefined)
        setReason(undefined)
        if (!text.trim()) return
        const stop: AbortController = new AbortController()
        const timer = setTimeout(() => orders().users!.find(text.trim(), stop.signal).then(setFound, (error: unknown) => stop.signal.aborted || setReason(reasonOf(error))), PAUSE)
        return () => {
            clearTimeout(timer)
            stop.abort()
        }
    }, [text])
    if (chosen) return <div className={s.chosen}><span><b>{chosen.displayName}</b> {chosen.displayName === chosen.name ? null : <span className={s.dim}>{chosen.name}</span>}</span><Push onPress={() => onChoose(undefined)}>{t.users.other}</Push></div>
    const open: FoundUser[] | undefined = found?.filter(({id}: FoundUser) => !known.has(id))
    return (
        <div className={s.role}>
            <Field label={t.users.find} autoFocus autoComplete="off" value={text} onChange={setText} note={t.users.findNote}/>
            {reason ? <Refused reason={reason}/> : !text.trim() ? null : !open ? <p role="status">{t.lists.reading}</p> : open.length ? (
                <ul className={s.found}>{open.map((user: FoundUser) => <li key={user.id}><button type="button" onClick={() => onChoose(user)}><span>{user.displayName}</span><span className={s.dim}>{user.name}</span></button></li>)}</ul>
            ) : <p role="status">{found!.length ? t.users.allKnown : t.users.nobody}</p>}
        </div>
    )
}

function Adding({view, onClose}: { view: UsersView, onClose: (done: boolean) => void }) {
    const {t} = useWords()
    const outside: boolean = view.mode === 'external'
    const [name, setName] = useState<string>('')
    const [displayName, setDisplayName] = useState<string>('')
    const [password, setPassword] = useState<string>('')
    const [chosen, setChosen] = useState<FoundUser>()
    const [access, setAccess] = useState<Access>({role: 'viewer', namespaces: []})
    const known: ReadonlySet<string> = useMemo(() => new Set(view.users.map(({id}: UserView) => id)), [view])
    return (
        <Asking title={outside ? t.users.addOutside : t.users.add} go={outside ? t.users.addGo : t.users.create} ready={outside ? !!chosen : !!name.trim() && !!password} onClose={onClose}
            done={t.users.added(outside ? chosen?.displayName ?? '' : name.trim())}
            act={() => orders().users!.add({...access, ...outside ? {name: chosen!.name} : {name: name.trim(), password, ...displayName.trim() ? {displayName: displayName.trim()} : {}}})}>
            {outside ? <Finding known={known} chosen={chosen} onChoose={setChosen}/> : (
                <>
                    <Field label={t.sign.name} code autoFocus autoComplete="off" maxLength={63} value={name} onChange={setName} note={t.users.nameNote}/>
                    <Field label={t.users.displayName} autoComplete="off" maxLength={100} value={displayName} onChange={setDisplayName} note={t.users.displayNameNote}/>
                    <Field label={t.users.password} type="password" autoComplete="new-password" value={password} onChange={setPassword} note={t.users.passwordNote}/>
                </>
            )}
            <Rights value={access} onChange={setAccess}/>
        </Asking>
    )
}

function Changing({user, onClose}: { user: UserView, onClose: (done: boolean) => void }) {
    const {t} = useWords()
    const [access, setAccess] = useState<Access>(user.access ?? {role: 'viewer', namespaces: []})
    return (
        <Asking title={t.users.changeOf(user.name)} go={t.users.save} onClose={onClose} done={t.users.changed(user.name)} act={() => orders().users!.setAccess(user.id, access)}>
            <Rights value={access} onChange={setAccess}/>
            <p>{t.users.changeText}</p>
        </Asking>
    )
}

function Resetting({user, onClose}: { user: UserView, onClose: (done: boolean) => void }) {
    const {t} = useWords()
    const [password, setPassword] = useState<string>('')
    return (
        <Asking title={t.users.resetOf(user.name)} go={t.users.reset} ready={!!password} onClose={onClose} done={t.users.wasReset(user.name)} act={() => orders().users!.setPassword(user.id, password)}>
            <Field label={t.password.next} type="password" autoFocus autoComplete="new-password" value={password} onChange={setPassword} note={t.password.rule}/>
            <p>{t.users.resetText}</p>
        </Asking>
    )
}

function Removing({user, outside, onClose}: { user: UserView, outside: boolean, onClose: (done: boolean) => void }) {
    const {t} = useWords()
    return (
        <Asking look="danger" title={outside ? t.users.leaveOf(user.name) : t.users.removeOf(user.name)} go={outside ? t.users.leave : t.action.remove} onClose={onClose} done={outside ? t.users.left(user.name) : t.users.removed(user.name)} act={() => orders().users!.remove(user.id)}>
            <p>{outside ? t.users.leaveText : t.users.removeText}</p>
        </Asking>
    )
}

type Open = { what: 'add' } | { what: 'change' | 'reset' | 'remove', user: UserView }

/**
 * Who may open k3nest, and what they may do there. The accounts are those of k3nest, or of an LDAP server outside: then only the
 * rights are kept here
 */
export function UsersPage() {
    const {t, format} = useWords()
    const [view, setView] = useState<UsersView>()
    const [reason, setReason] = useState<Reason>()
    const [turn, setTurn] = useState<number>(0)
    const [open, setOpen] = useState<Open>()
    useEffect(() => {
        const stop: AbortController = new AbortController()
        orders().users?.all(stop.signal).then((next: UsersView) => {
            setView(next)
            setReason(undefined)
        }, (error: unknown) => stop.signal.aborted || setReason(reasonOf(error)))
        return () => stop.abort()
    }, [turn])
    const close = useCallback((done: boolean): void => {
        setOpen(undefined)
        if (done) setTurn((before: number) => before + 1)
    }, [])
    const outside: boolean = view?.mode === 'external'
    const columns: Column[] = useMemo(() => [{name: t.users.displayName}, {name: t.users.role}, {name: t.users.namespaces}], [t])
    const rows: Row[] = useMemo(() => (view?.users ?? []).map(({id, name, displayName, access, byFilter, self}: UserView): Row => ({
        key: id, name, ...self ? {why: t.users.self} : access ? {} : {why: t.users.without},
        cells: [displayName === name ? '' : displayName, access ? byFilter ? t.users.byFilter(t.role[access.role]) : t.role[access.role] : '', access?.role === 'administrator' ? t.users.everywhere : access?.role === 'operator' ? format.list(access.namespaces) || t.users.nowhere : '']
    })), [view, t, format])
    const acts = (row: Row): ReactNode => {
        const user: UserView = view!.users.find(({id}: UserView) => id === row.key)!
        if (user.self || user.byFilter) return null
        return (
            <>
                <IconPush icon={ShieldCheck} size={15} label={t.users.changeOf(user.name)} onPress={() => setOpen({what: 'change', user})}/>
                {outside ? null : <IconPush icon={KeyRound} size={15} label={t.users.resetOf(user.name)} onPress={() => setOpen({what: 'reset', user})}/>}
                <IconPush icon={Trash2} size={15} label={outside ? t.users.leaveOf(user.name) : t.users.removeOf(user.name)} onPress={() => setOpen({what: 'remove', user})}/>
            </>
        )
    }
    return (
        <Page name={t.place.users} actions={view ? <Push look="main" icon={Plus} onPress={() => setOpen({what: 'add'})}>{outside ? t.users.addOutside : t.users.add}</Push> : null}>
            <div className={p.page}>
                <section className={p.part}>
                    <p>{outside ? t.users.aboutOutside(format.list([...view?.servers ?? []])) : t.users.about}</p>
                    {view ? <DataTable aged={false} label={t.place.users} title={t.sign.name} columns={columns} rows={rows} acts={acts} empty={t.users.none}/> : reason ? <Refused reason={reason}/> : <p role="status">{t.lists.reading}</p>}
                </section>
            </div>
            {open?.what === 'add' && view ? <Adding view={view} onClose={close}/> : null}
            {open?.what === 'change' ? <Changing user={open.user} onClose={close}/> : null}
            {open?.what === 'reset' ? <Resetting user={open.user} onClose={close}/> : null}
            {open?.what === 'remove' ? <Removing user={open.user} outside={outside} onClose={close}/> : null}
        </Page>
    )
}
