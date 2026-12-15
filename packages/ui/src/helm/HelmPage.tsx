'use client'

import {useMemo, useState, type ReactNode} from 'react'
import {Inbox, PackagePlus, Plus, RefreshCw, Trash2} from 'lucide-react'
import type {Reason} from 'shared'
import type {HelmChart, HelmRelease, HelmRepository, HelmRun} from 'shared/helm'
import {HELM} from 'shared/helm'
import {reasonOf} from '../api/http'
import {isAdministrator} from '../create/where'
import {useReachable, useSnapshot} from '../data/store'
import {useWords, type Words} from '../i18n'
import {setQuery, useQuery} from '../lib/address'
import {useGo} from '../lib/Link'
import {DataTable, type Column, type Row} from '../lists/DataTable'
import {NotYet} from '../lists/KindList'
import {EmptyState, Refused} from '../overview/Empty'
import {Choice} from '../parts/Choice'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {tell} from '../shell/notice'
import {Page} from '../shell/Page'
import {afterRuns, helmOf, markOf, runOf, useAsked, useKeptByK3s, useRuns, type Asked} from './asking'
import {installHref, releaseHref} from './model'
import s from './Helm.module.css'

type Part = 'releases' | 'charts' | 'repositories'

const PARTS: readonly Part[] = ['releases', 'charts', 'repositories']

function Releases() {
    const words: Words = useWords()
    const {t} = words
    const runs: Asked<HelmRun[]> = useRuns()
    const after: string | undefined = afterRuns(runs)
    const releases: Asked<HelmRelease[]> = useAsked(after === undefined ? undefined : `releases ${after}`, (signal: AbortSignal) => helmOf().releases(signal), 20_000)
    //The answer from before stays while another one is on its way
    const [known, setKnown] = useState<HelmRelease[]>()
    if (releases.value && releases.value !== known) setKnown(releases.value)
    const kept: ReadonlySet<string> = useKeptByK3s()
    const keys: string = [...kept].join()
    const columns: Column[] = useMemo(() => [{name: t.helm.chart}, {name: t.helm.version, code: true}, {name: t.helm.appVersion, code: true, wide: true}, {name: t.helm.revision}, {name: t.lists.state}], [t])
    const rows: Row[] = useMemo(() => (known ?? []).map((one: HelmRelease): Row => {
        const running: HelmRun | undefined = runOf(runs.value, one)
        return {
            key: `${one.namespace}/${one.name}`, name: one.name, namespace: one.namespace, href: releaseHref({release: one.name, namespace: one.namespace}), mark: markOf(one, !!running), at: one.updated,
            ...keys.split(',').includes(`${one.namespace}/${one.name}`) ? {why: t.helm.ofK3s} : {},
            cells: [one.chart, one.version, one.appVersion ?? '', String(one.revision), running ? t.helm.act[running.act] : t.helm.status[one.status]]
        }
    }), [known, runs.value, keys, t])
    if (!known) return releases.reason ? <Refused reason={releases.reason}/> : <NotYet state={{}}/>
    return (
        <>
            {releases.reason ? <p className={s.bad} role="alert">{words.reasons.text(releases.reason, words)}</p> : null}
            <DataTable label={t.helm.parts.releases} columns={columns} rows={rows} spaced tools={<IconPush icon={RefreshCw} size={16} label={t.helm.refresh} isPending={releases.busy} onPress={releases.again}/>}
                empty={<EmptyState icon={Inbox} title={t.helm.noReleases}><p>{t.helm.noReleasesText}</p></EmptyState>}/>
        </>
    )
}

function AddRepository({onClose, onAdded}: { onClose: () => void, onAdded: () => void }) {
    const words: Words = useWords()
    const {t} = words
    const [name, setName] = useState<string>('')
    const [url, setUrl] = useState<string>('')
    const [user, setUser] = useState<string>('')
    const [password, setPassword] = useState<string>('')
    const [tried, setTried] = useState<boolean>(false)
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const wrong = {name: !HELM.repository.test(name.trim()), url: !HELM.url.test(url.trim()), user: !user.trim() !== !password}
    const add = (): void => {
        setTried(true)
        if (wrong.name || wrong.url || wrong.user) return
        setBusy(true)
        setReason(undefined)
        helmOf().addRepository({name: name.trim(), url: url.trim(), ...user.trim() ? {user: user.trim(), password} : {}}).then(() => {
            tell(t.helm.added(name.trim()))
            onAdded()
            onClose()
        }, (error: unknown) => {
            setReason(reasonOf(error))
            setBusy(false)
        })
    }
    return (
        <Window open firm={busy} onClose={() => busy || onClose()} title={t.helm.addRepository} width={520} foot={<div className={s.foot}><Push onPress={onClose} isDisabled={busy}>{t.action.cancel}</Push><Push look="main" isPending={busy} onPress={add}>{t.helm.add}</Push></div>}>
            <div className={s.form}>
                <Field label={t.helm.repositoryName} code autoFocus autoComplete="off" value={name} onChange={setName} placeholder="jetstack" wrong={tried && wrong.name ? t.helm.wrong.repository : undefined} note={t.helm.repositoryNameNote}/>
                <Field label={t.helm.url} code autoComplete="off" value={url} onChange={setUrl} placeholder="https://charts.jetstack.io" wrong={tried && wrong.url ? t.helm.wrong.url : undefined} note={t.helm.urlNote}/>
                <Field label={t.helm.user} autoComplete="off" value={user} onChange={setUser} wrong={tried && wrong.user ? t.helm.wrong.user : undefined} note={t.helm.userNote}/>
                <Field label={t.helm.password} type="password" autoComplete="new-password" value={password} onChange={setPassword}/>
                {reason ? <div className={s.failed} role="alert"><StatusMark mark="failed" size={16} silent/><div><p>{words.reasons.text(reason, words)}</p>{reason.raw ? <pre>{reason.raw}</pre> : null}</div></div> : null}
            </div>
        </Window>
    )
}

function Repositories({asked, onAdd}: { asked: Asked<HelmRepository[]>, onAdd: () => void }) {
    const words: Words = useWords()
    const {t} = words
    const [removing, setRemoving] = useState<string>()
    const [busy, setBusy] = useState<'update' | 'remove'>()
    const [reason, setReason] = useState<Reason>()
    const columns: Column[] = useMemo(() => [{name: t.helm.url, code: true}], [t])
    //Without an index its charts cannot be found: updating reads it
    const rows: Row[] = useMemo(() => (asked.value ?? []).map(({name, url, indexed}: HelmRepository): Row => ({key: name, name, cells: [url], ...indexed === false ? {mark: 'warning', why: t.helm.noIndex} : {}})), [asked.value, t])
    const acts = useMemo(() => (row: Row): ReactNode => <IconPush icon={Trash2} size={15} label={t.helm.removeRepository(row.name)} onPress={() => setRemoving(row.name)}/>, [t])
    const act = (what: 'update' | 'remove', order: Promise<void>, done: string): void => {
        setBusy(what)
        setReason(undefined)
        order.then(() => {
            tell(done)
            setRemoving(undefined)
            asked.again()
        }, (error: unknown) => setReason(reasonOf(error))).finally(() => setBusy(undefined))
    }
    if (!asked.value) return asked.reason ? <Refused reason={asked.reason}/> : <NotYet state={{}}/>
    return (
        <>
            {reason && !removing ? <div className={s.failed} role="alert"><StatusMark mark="failed" size={16} silent/><div><p>{words.reasons.text(reason, words)}</p>{reason.raw ? <pre>{reason.raw}</pre> : null}</div></div> : null}
            <DataTable label={t.helm.parts.repositories} columns={columns} rows={rows} aged={false} acts={acts} tools={rows.length ? <Push icon={RefreshCw} isPending={busy === 'update'} onPress={() => act('update', helmOf().updateRepositories(), t.helm.updated)}>{t.helm.update}</Push> : null}
                empty={<EmptyState icon={Inbox} title={t.helm.noRepositories}><p>{t.helm.noRepositoriesText}</p><Push look="main" icon={Plus} onPress={onAdd}>{t.helm.addRepository}</Push></EmptyState>}/>
            {removing ? (
                <Window open alert firm={!!busy} onClose={() => busy || setRemoving(undefined)} title={t.helm.removeRepository(removing)} width={440} foot={<div className={s.foot}><Push isDisabled={!!busy} onPress={() => setRemoving(undefined)}>{t.action.cancel}</Push><Push look="danger" isPending={busy === 'remove'} onPress={() => act('remove', helmOf().removeRepository(removing), t.helm.removedRepository(removing))}>{t.editor.drop}</Push></div>}>
                    <p>{t.helm.removeRepositoryText}</p>
                    {reason ? <p className={s.bad} role="alert">{words.reasons.text(reason, words)}</p> : null}
                </Window>
            ) : null}
        </>
    )
}

function Charts({repositories, onAdd}: { repositories: Asked<HelmRepository[]>, onAdd: () => void }) {
    const {t} = useWords()
    const charts: Asked<HelmChart[]> = useAsked(repositories.value ? `charts ${repositories.value.map(({name}: HelmRepository) => name).join()}` : undefined, (signal: AbortSignal) => helmOf().charts(signal))
    const columns: Column[] = useMemo(() => [{name: t.helm.latest, code: true}, {name: t.helm.appVersion, code: true}, {name: t.lists.description}], [t])
    const rows: Row[] = useMemo(() => (charts.value ?? []).map(({name, version, appVersion, description}: HelmChart): Row => ({key: name, name, href: installHref(name), cells: [version, appVersion ?? '', description ?? '']})), [charts.value])
    const reason: Reason | undefined = repositories.reason ?? charts.reason
    if (!charts.value) return reason ? <Refused reason={reason}/> : <NotYet state={{}}/>
    return (
        <DataTable label={t.helm.parts.charts} columns={columns} rows={rows} aged={false}
            empty={<EmptyState icon={Inbox} title={t.helm.noRepositories}><p>{t.helm.noRepositoriesText}</p><Push look="main" icon={Plus} onPress={onAdd}>{t.helm.addRepository}</Push></EmptyState>}/>
    )
}

/**
 * Helm: what is installed, what could be, and where it comes from
 */
export function HelmPage() {
    const {t} = useWords()
    const go = useGo()
    const wanted = useQuery('part') as Part | undefined
    const part: Part = wanted && PARTS.includes(wanted) ? wanted : 'releases'
    const may: boolean = useSnapshot(isAdministrator)
    const reachable: boolean = useReachable('cluster')
    const repositories: Asked<HelmRepository[]> = useAsked(may && part !== 'releases' ? 'repositories' : undefined, () => helmOf().repositories())
    const [adding, setAdding] = useState<boolean>(false)
    const add = (): void => setAdding(true)
    const button: ReactNode = part === 'repositories' ? <Push look="main" icon={Plus} onPress={add}>{t.helm.addRepository}</Push> : <Push look="main" icon={PackagePlus} isDisabled={!reachable} onPress={() => go(installHref())}>{t.helm.install}</Push>
    return (
        <Page name={t.place.helm} actions={may ? button : null}>
            <div className={s.page}>
                {may ? (
                    <>
                        <div data-in-menu><Choice<Part> label={t.place.helm} value={part} onChange={(next: Part) => setQuery({part: next === 'releases' ? undefined : next})} options={PARTS.map((id: Part) => ({id, text: t.helm.parts[id]}))}/></div>
                        {part === 'releases' ? <Releases/> : part === 'charts' ? <Charts repositories={repositories} onAdd={add}/> : <Repositories asked={repositories} onAdd={add}/>}
                        {adding ? <AddRepository onClose={() => setAdding(false)} onAdded={repositories.again}/> : null}
                    </>
                ) : <Refused reason={{code: 'E_FORBIDDEN'}}/>}
            </div>
        </Page>
    )
}
