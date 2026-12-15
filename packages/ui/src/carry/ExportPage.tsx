'use client'

import {useMemo, useState, type ReactNode} from 'react'
import {ChevronLeft, Download, Inbox, Search} from 'lucide-react'
import type {Reason} from 'shared'
import type {KubeObject, WorkloadKind} from 'shared/health'
import {ApiError, reasonOf} from '../api/http'
import {KIND_OF} from '../change/removal'
import {KINDS, pathOfKind, type Kind} from '../data/kinds'
import type {ListState} from '../data/list'
import {orders, useList, useReachable} from '../data/store'
import {useWords, type Words} from '../i18n'
import {useNamespaceName, useQuery, useRemember} from '../lib/address'
import {cx} from '../lib/cx'
import {few} from '../lib/few'
import {Link} from '../lib/Link'
import {roomy, useScreen} from '../lib/size'
import {NotYet} from '../lists/KindList'
import {EmptyState} from '../overview/Empty'
import {Check} from '../parts/Check'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {NamespacePicker} from '../shell/NamespacePicker'
import {listOfWorkloads} from '../shell/nav'
import {tell} from '../shell/notice'
import {Page} from '../shell/Page'
import {fileOf, nameOfFile, saveText, timeOf} from './file'
import {aroundOf, certificatesOf, referencesOf, type References} from './model'
import e from '../edit/EditPage.module.css'
import s from './ExportPage.module.css'

const WORKLOADS: readonly WorkloadKind[] = ['Deployment', 'StatefulSet', 'DaemonSet', 'CronJob', 'Job']

/**
 * The objects of a list do not say what they are
 */
const named = ({items}: ListState, {group, version, kind}: Kind): KubeObject[] => (items ?? []).map((item: KubeObject) => ({...item, apiVersion: [group, version].filter(Boolean).join('/'), kind}))

const keyOf = ({kind, metadata}: KubeObject): string => `${kind}/${metadata.name}`

/**
 * A Job that was made by a schedule comes again by itself
 */
const isOwn = ({metadata}: KubeObject): boolean => !metadata.ownerReferences?.some(({controller, kind}) => controller && kind === 'CronJob')

interface Beside {
    kind: Kind
    name: string
}

function Choosing({namespace}: { namespace: string }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const picked: string | undefined = useQuery('pick')
    const lists: ListState[] = [useList({path: pathOfKind(KIND_OF.Deployment, namespace)}), useList({path: pathOfKind(KIND_OF.StatefulSet, namespace)}), useList({path: pathOfKind(KIND_OF.DaemonSet, namespace)}), useList({path: pathOfKind(KIND_OF.CronJob, namespace)}), useList({path: pathOfKind(KIND_OF.Job, namespace)})]
    const around: ListState[] = [useList({path: pathOfKind(KINDS.services, namespace)}), useList({path: pathOfKind(KINDS.ingresses, namespace)}), useList({path: pathOfKind(KINDS.scalers, namespace)})]
    const every: ListState[] = [...lists, ...around]
    const ready: boolean = every.every(({items}: ListState) => items)
    const seen = every.map(({items}: ListState) => items)
    const workloads: KubeObject[] = useMemo(() => WORKLOADS.flatMap((kind: WorkloadKind, i: number) => named(lists[i], KIND_OF[kind])).filter(isOwn).sort((one: KubeObject, other: KubeObject) => one.metadata.name.localeCompare(other.metadata.name, 'en', {numeric: true})), seen) // eslint-disable-line react-hooks/exhaustive-deps
    const [dropped, setDropped] = useState<ReadonlySet<string>>(new Set())
    const [taken, setTaken] = useState<ReadonlySet<string> | undefined>(() => picked ? new Set(picked.split(',')) : undefined)
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<Reason>()
    const [lost, setLost] = useState<string[]>([])
    const reachable: boolean = useReachable('cluster')
    const screen = useScreen()
    const chosen: KubeObject[] = workloads.filter((one: KubeObject) => !taken || taken.has(keyOf(one)))
    const beside = useMemo(() => {
        const found = aroundOf(chosen, {services: named(around[0], KINDS.services), ingresses: named(around[1], KINDS.ingresses), scalers: named(around[2], KINDS.scalers)})
        const references: References[] = chosen.map((one: KubeObject) => referencesOf(one, one.kind as WorkloadKind))
        const names = (of: keyof References): string[] => [...new Set(references.flatMap((each: References) => each[of]))].sort()
        const list = (kind: Kind, all: readonly string[]): Beside[] => all.map((name: string) => ({kind, name}))
        return {
            objects: new Map([...found.services, ...found.ingresses, ...found.scalers].map((object: KubeObject) => [keyOf(object), object])),
            all: [
                ...list(KINDS.configMaps, names('configMaps')), ...list(KINDS.claims, names('claims')), ...list(KINDS.services, found.services.map(({metadata}: KubeObject) => metadata.name)),
                ...list(KINDS.ingresses, found.ingresses.map(({metadata}: KubeObject) => metadata.name)), ...list(KINDS.scalers, found.scalers.map(({metadata}: KubeObject) => metadata.name))
            ],
            secrets: [...new Set([...names('secrets'), ...certificatesOf(found.ingresses.filter((each: KubeObject) => !dropped.has(keyOf(each))))])].sort(), accounts: names('accounts')
        }
    }, [ready, dropped, taken, ...seen]) // eslint-disable-line react-hooks/exhaustive-deps
    if (!ready) return <Around namespace={namespace}><NotYet state={every.find(({reason: why}: ListState) => why) ?? every.find(({items}: ListState) => !items)!}/></Around>
    if (!workloads.length) return <Around namespace={namespace}><EmptyState icon={Inbox} title={t.lists.none(t.place.workloads)}/></Around>
    const put = (one: KubeObject, next: boolean): void => {
        const all: Set<string> = new Set(chosen.map(keyOf))
        if (next) all.add(keyOf(one))
        else all.delete(keyOf(one))
        setTaken(all)
    }
    const wanted: Beside[] = beside.all.filter(({kind, name}: Beside) => !dropped.has(`${kind.kind}/${name}`))
    const save = async (): Promise<void> => {
        setBusy(true)
        setReason(undefined)
        setLost([])
        const found: (KubeObject | undefined)[] = wanted.map(({kind, name}: Beside) => beside.objects.get(`${kind.kind}/${name}`))
        const gone: string[] = []
        try {
            //ConfigMaps and claims are known by their name only until now
            await few(4, wanted, async ({kind, name}: Beside, i: number) => {
                if (found[i]) return
                try {
                    found[i] = await orders().read(pathOfKind(kind, namespace, name))
                } catch (error) {
                    if (!(error instanceof ApiError) || error.status !== 404) throw error
                    gone.push(`${kind.kind} ${name}`)
                }
            })
            const first: (KubeObject | undefined)[] = found.filter((_: unknown, i: number) => wanted[i].kind === KINDS.configMaps || wanted[i].kind === KINDS.claims)
            const objects: KubeObject[] = [...first, ...chosen, ...found.filter((object) => !first.includes(object))].filter((object): object is KubeObject => !!object)
            const now: Date = new Date()
            saveText(nameOfFile(namespace, now), fileOf(objects, [t.carry.head(namespace, timeOf(now)), ...beside.secrets.length ? [t.carry.noSecrets(beside.secrets.join(', '))] : [], ...beside.accounts.length ? [t.carry.noAccounts(beside.accounts.join(', '))] : []]))
            setLost(gone.sort())
            tell(t.carry.saved(objects.length))
        } catch (error) {
            setReason(reasonOf(error))
        } finally {
            setBusy(false)
        }
    }
    const row = (key: string, label: ReactNode, value: boolean, onChange: (next: boolean) => void): ReactNode => <li key={key}><Check label={label} value={value} onChange={onChange}/></li>
    const title = (kind: Kind): string => t.carry.kinds[kind.kind] ?? kind.kind
    const body: ReactNode = (
        <>
            <div className={e.groups}>
                <section className={e.group}>
                    <header><h3>{t.place.workloads}</h3><span>{chosen.length < workloads.length ? <Push small look="quiet" onPress={() => setTaken(undefined)}>{t.lists.chooseAll}</Push> : <Push small look="quiet" onPress={() => setTaken(new Set())}>{t.lists.unchoose}</Push>}</span></header>
                    <ul className={s.list}>{workloads.map((one: KubeObject) => row(keyOf(one), <>{one.metadata.name}<small>{t.kind[one.kind as WorkloadKind]}</small></>, chosen.includes(one), (next: boolean) => put(one, next)))}</ul>
                </section>
                <section className={e.group}>
                    <header><h3>{t.carry.beside}</h3><p>{t.carry.besideNote}</p></header>
                    {beside.all.length ? <ul className={s.list}>{beside.all.map(({kind, name}: Beside) => {
                        const key: string = `${kind.kind}/${name}`
                        return row(key, <>{name}<small>{title(kind)}</small></>, !dropped.has(key), (next: boolean) => setDropped(next ? new Set([...dropped].filter((each: string) => each !== key)) : new Set([...dropped, key])))
                    })}</ul> : <p className={e.note}>{t.carry.nothing}</p>}
                </section>
                <section className={e.group}>
                    <header><h3>{t.carry.left}</h3></header>
                    <ul className={s.notes}>
                        {beside.secrets.length ? <li><StatusMark mark="warning" size={14} silent/><span>{t.carry.secrets} <code>{beside.secrets.join(', ')}</code></span></li> : null}
                        {beside.accounts.length ? <li><StatusMark mark="warning" size={14} silent/><span>{t.carry.accounts} <code>{beside.accounts.join(', ')}</code></span></li> : null}
                        <li>{t.carry.given}</li>
                        <li>{t.carry.data}</li>
                    </ul>
                </section>
            </div>
            {lost.length ? <p className={e.warn} role="alert"><StatusMark mark="warning" size={15} silent/><span>{t.carry.lost(lost.join(', '))}</span></p> : null}
            {reason ? <p className={e.wrong} role="alert">{reasons.text(reason, words)}</p> : null}
        </>
    )
    return <Around namespace={namespace} actions={<Push look="main" icon={Download} isDisabled={!chosen.length || !reachable} isPending={busy} onPress={() => void save()}>{roomy(screen) ? t.carry.go(chosen.length + wanted.length) : t.action.export}</Push>}>{body}</Around>
}

function Around({namespace, actions, children}: { namespace: string | undefined, actions?: ReactNode, children: ReactNode }) {
    const {t} = useWords()
    return (
        <Page name={t.carry.title} title={<NamespacePicker form="title"/>} actions={actions} back={<Link href={listOfWorkloads(namespace)} className={cx('ctl', e.back)}><ChevronLeft size={18} aria-hidden/>{t.place.workloads}</Link>}>
            <div className={e.page}>
                <header className={e.title}><h1>{t.carry.title}</h1><p>{t.carry.text}</p></header>
                {children}
            </div>
        </Page>
    )
}

/**
 * Take workloads along as a file, with what belongs to them
 */
export function ExportPage() {
    const {t} = useWords()
    const namespace: string | undefined = useNamespaceName()
    useRemember(namespace)
    return namespace ? <Choosing key={namespace} namespace={namespace}/> : <Around namespace={undefined}><EmptyState icon={Search} title={t.images.where}/></Around>
}
