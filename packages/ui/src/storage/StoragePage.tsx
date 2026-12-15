'use client'

import {useMemo, useState, type ReactNode} from 'react'
import {Plus, Star} from 'lucide-react'
import type {Reason} from 'shared'
import type {KubeObject} from 'shared/health'
import {reasonOf} from '../api/http'
import {useKindRight} from '../change/rights'
import {isAdministrator} from '../create/where'
import {keyOfKind, KINDS, pathOfKind} from '../data/kinds'
import type {ListState} from '../data/list'
import {orders, useList, useSnapshot} from '../data/store'
import {addonsHref} from '../addons/catalogue'
import {useWords, type Words} from '../i18n'
import {setQuery, useQuery} from '../lib/address'
import {Link} from '../lib/Link'
import {Choice} from '../parts/Choice'
import {DataTable, type Column, type Row} from '../lists/DataTable'
import {NotYet} from '../lists/KindList'
import {Kinds} from '../lists/ListPages'
import {ObjectActs} from '../lists/ObjectActs'
import {Check} from '../parts/Check'
import {Field} from '../parts/Field'
import {Window} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {Select} from '../parts/Select'
import {StatusMark} from '../parts/StatusMark'
import {objectHref} from '../shell/nav'
import {saying, tell} from '../shell/notice'
import {Page} from '../shell/Page'
import {classObjects, classProblems, credentialsOf, DRIVERS, isDefaultStorageClass, LOCAL_PATH, newClass, NFS_VERSIONS, withDefault, type ClassDraft, type ClassDriver, type ClassField, type Driver} from './drivers'
import s from './Storage.module.css'

/**
 * The drivers there are, those the page installs and those somebody else did
 */
function Drivers({drivers, classes}: { drivers: ListState, classes: readonly KubeObject[] | undefined }) {
    const {t} = useWords()
    const may: boolean = useSnapshot(isAdministrator) && !!orders().helm
    const there: ReadonlySet<string> = useMemo(() => new Set((drivers.items ?? []).map(({metadata}: KubeObject) => metadata.name)), [drivers.items])
    const others: string[] = [...there].filter((name: string) => !DRIVERS.some(({provisioner}: Driver) => provisioner === name)).sort()
    const local: boolean = (classes ?? []).some(({provisioner}: KubeObject) => provisioner === LOCAL_PATH)
    const card = (key: string, name: string, text: string, state: ReactNode, action?: ReactNode): ReactNode => (
        <li key={key} className={s.driver}>
            <div><b>{name}</b><p>{text}</p></div>
            <div className={s.state}>{state}{action}</div>
        </li>
    )
    if (!drivers.items) return <NotYet state={drivers}/>
    return (
        <ul className={s.drivers}>
            {local ? card(LOCAL_PATH, t.storage.driverOf.local.name, t.storage.driverOf.local.text, <span className={s.on}><StatusMark mark="ok" size={14} silent/>{t.storage.builtIn}</span>) : null}
            {DRIVERS.map(({name, provisioner}: Driver) => card(provisioner, t.storage.driverOf[name].name, t.storage.driverOf[name].text,
                there.has(provisioner) ? <span className={s.on}><StatusMark mark="ok" size={14} silent/>{t.storage.installed}</span> : <span className={s.off}>{t.storage.notInstalled}</span>,
                !there.has(provisioner) && may ? <Link href={addonsHref('storage')} className={s.link}>{t.addons.go}</Link> : undefined))}
            {others.map((name: string) => card(name, name, t.storage.otherText, <span className={s.on}><StatusMark mark="ok" size={14} silent/>{t.storage.installed}</span>))}
        </ul>
    )
}

function Classes({classes}: { classes: readonly KubeObject[] }) {
    const {t} = useWords()
    const may: boolean = useKindRight(KINDS.storageClasses, undefined, 'update')
    const [busy, setBusy] = useState<string>()
    const columns: Column[] = useMemo(() => [{name: t.storage.provisioner, code: true}, {name: t.storage.usual}, {name: t.storage.reclaim}, {name: t.storage.binding}, {name: t.storage.expansion}], [t])
    const rows: Row[] = useMemo(() => classes.map((one: KubeObject): Row => {
        const {name, uid, creationTimestamp, labels} = one.metadata
        const reclaim: string = String(one.reclaimPolicy ?? 'Delete')
        const binding: string = String(one.volumeBindingMode ?? 'Immediate')
        return {
            key: name, name, uid, at: creationTimestamp, labels, href: objectHref(keyOfKind(KINDS.storageClasses), undefined, name),
            cells: [String(one.provisioner ?? ''), isDefaultStorageClass(one) ? t.storage.yes : '', t.storage.reclaimOf[reclaim] ?? reclaim, t.storage.bindingOf[binding] ?? binding, one.allowVolumeExpansion ? t.storage.yes : '']
        }
    }), [classes, t])
    /**
     * One after the other: Kubernetes takes none of two defaults
     */
    const choose = async (name: string): Promise<void> => {
        setBusy(name)
        try {
            const {alter} = orders().manager!
            for (const one of classes) if (isDefaultStorageClass(one) && one.metadata.name !== name) await alter(KINDS.storageClasses, one, withDefault(one, false))
            const next: KubeObject = classes.find(({metadata}: KubeObject) => metadata.name === name)!
            await alter(KINDS.storageClasses, next, withDefault(next, true))
        } finally {
            setBusy(undefined)
        }
    }
    const acts = (row: Row): ReactNode => (
        <>
            {may && !isDefaultStorageClass(classes.find(({metadata}: KubeObject) => metadata.name === row.name)!) ? <IconPush icon={Star} size={15} label={t.storage.makeUsual(row.name)} isPending={busy === row.name} onPress={() => saying(choose(row.name))}/> : null}
            <ObjectActs kind={KINDS.storageClasses} line object={{metadata: {name: row.name, uid: row.uid}} as KubeObject}/>
        </>
    )
    return <DataTable label={t.storage.classes} columns={columns} rows={rows} acts={acts} empty={null}/>
}

/**
 * A new storage class of an installed driver. The password of SMB goes from its field into the Secret, and nowhere else
 */
function ClassWindow({drivers, onClose}: { drivers: readonly ClassDriver[], onClose: () => void }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const [draft, setDraft] = useState<ClassDraft>(() => newClass(drivers[0]))
    const [tried, setTried] = useState<boolean>(false)
    const [busy, setBusy] = useState<boolean>(false)
    const [reason, setReason] = useState<{ reason: Reason, secret: boolean }>()
    const put = (change: Partial<ClassDraft>): void => setDraft((before: ClassDraft) => ({...before, ...change}))
    const problems: Partial<Record<ClassField, true>> = classProblems(draft)
    const wrong = (field: ClassField): string | undefined => tried && problems[field] ? t.storage.wrong[field] : undefined
    const make = async (): Promise<void> => {
        setTried(true)
        if (Object.keys(problems).length) return
        setBusy(true)
        setReason(undefined)
        const {secret, storageClass} = classObjects(draft)
        const manager = orders().manager!
        let secretMade: boolean = false
        try {
            if (secret) {
                await manager.make(KINDS.secrets, secret)
                secretMade = true
            }
            await manager.make(KINDS.storageClasses, storageClass)
            tell(t.storage.made(storageClass.metadata.name))
            onClose()
        } catch (error: unknown) {
            //What is said of a Secret may quote it: only its code
            setReason({reason: reasonOf(error), secret: !!secret && !secretMade})
        } finally {
            setBusy(false)
        }
    }
    const credentials = credentialsOf(draft)
    return (
        <Window open firm={busy || !!draft.name || !!draft.server || !!draft.source} onClose={() => busy || onClose()} title={t.storage.newClass} width={620}
            foot={<div className={s.foot}><Push isDisabled={busy} onPress={onClose}>{t.action.cancel}</Push><Push look="main" isPending={busy} onPress={() => void make()}>{t.storage.create}</Push></div>}>
            <div className={s.form}>
                <Field label={t.editor.name} code autoFocus autoComplete="off" value={draft.name} onChange={(name: string) => put({name})} wrong={wrong('name')} note={t.editor.fixed}/>
                <Select label={t.storage.provisioner} value={draft.driver} onChange={(driver: string) => put({driver: driver as ClassDriver})} options={drivers.map((name: ClassDriver) => ({id: name, text: t.storage.driverOf[name].name}))}/>
                {draft.driver === 'nfs' ? (
                    <>
                        <Field label={t.storage.server} code autoComplete="off" value={draft.server} placeholder="nas.example.com" onChange={(server: string) => put({server})} wrong={wrong('server')} note={t.storage.serverNote}/>
                        <Field label={t.storage.share} code autoComplete="off" value={draft.share} placeholder="/exports" onChange={(share: string) => put({share})} wrong={wrong('share')} note={t.storage.shareNote}/>
                        <Select label={t.storage.version} value={draft.version} onChange={(version: string) => put({version: version as ClassDraft['version']})} options={NFS_VERSIONS.map((id) => ({id, text: `NFS ${id}`}))} note={t.storage.versionNote}/>
                    </>
                ) : (
                    <>
                        <Field label={t.storage.source} code autoComplete="off" value={draft.source} placeholder="//nas.example.com/share" onChange={(source: string) => put({source})} wrong={wrong('source')} note={t.storage.sourceNote}/>
                        <div className={s.pair}>
                            <Field label={t.storage.user} code autoComplete="off" value={draft.user} onChange={(user: string) => put({user})} wrong={wrong('user')}/>
                            <Field label={t.storage.password} type="password" autoComplete="new-password" value={draft.password} onChange={(password: string) => put({password})}/>
                        </div>
                        <p className={s.note}>{t.storage.credentialsNote(credentials.name, credentials.namespace)}</p>
                    </>
                )}
                <Select label={t.storage.reclaim} value={draft.reclaim} onChange={(reclaim: string) => put({reclaim: reclaim as ClassDraft['reclaim']})} options={(['Delete', 'Retain'] as const).map((id) => ({id, text: t.storage.reclaimOf[id]}))} note={t.storage.reclaimNote}/>
                <Check label={t.storage.expansionLabel} note={t.storage.expansionNote} value={draft.expansion} onChange={(expansion: boolean) => put({expansion})}/>
                <Check label={t.storage.usualLabel} note={t.storage.usualNote} value={draft.usual} onChange={(usual: boolean) => put({usual})}/>
                {reason ? <p className={s.refused} role="alert"><StatusMark mark="failed" size={15} silent/>{reasons.text(reason.reason, words)}{!reason.secret && reason.reason.raw ? <small>{reason.reason.raw}</small> : null}</p> : null}
            </div>
        </Window>
    )
}

type Part = 'drivers' | 'classes' | 'volumes'

const PARTS: readonly Part[] = ['drivers', 'classes', 'volumes']

const PART_NAMES = {drivers: 'drivers', classes: 'storageClasses', volumes: 'persistentVolumes'} as const

/**
 * The storage of the cluster: the drivers that bring it in, the storage classes claims are made of, and the volumes
 */
export function StoragePage() {
    const {t} = useWords()
    const drivers: ListState = useList({path: pathOfKind(KINDS.csiDrivers)})
    const classes: ListState = useList({path: pathOfKind(KINDS.storageClasses)})
    const mayCreate: boolean = useKindRight(KINDS.storageClasses, undefined, 'create')
    const [creating, setCreating] = useState<boolean>(false)
    //Longhorn brings its own class
    const installed: ClassDriver[] = DRIVERS.filter(({provisioner}: Driver) => drivers.items?.some(({metadata}: KubeObject) => metadata.name === provisioner)).map(({name}: Driver) => name).filter((name): name is ClassDriver => name !== 'longhorn')
    //One part at a time: the sidebar names them, or the switch where there is no sidebar
    const asked: string | undefined = useQuery('part')
    const part: Part = asked && PARTS.includes(asked as Part) ? asked as Part : 'drivers'
    return (
        <Page name={t.place.volumes}>
            <div className={s.page}>
                <div data-in-menu><Choice<Part> label={t.place.volumes} value={part} onChange={(next: Part) => setQuery({part: next === 'drivers' ? undefined : next})} options={PARTS.map((id: Part) => ({id, text: t.sub[PART_NAMES[id]]}))}/></div>
                {part === 'drivers' ? <section className={s.part}>
                    <h2>{t.storage.drivers}</h2>
                    <p>{t.storage.driversText}</p>
                    <Drivers drivers={drivers} classes={classes.items}/>
                </section> : null}
                {part === 'classes' ? <section className={s.part}>
                    <div className={s.head}>
                        <h2>{t.storage.classes}</h2>
                        {mayCreate ? <Push look="main" icon={Plus} isDisabled={!installed.length} onPress={() => setCreating(true)}>{t.storage.newClass}</Push> : null}
                    </div>
                    <p>{installed.length || !mayCreate ? t.storage.classesText : t.storage.noDriver}</p>
                    {classes.items ? <Classes classes={classes.items}/> : <NotYet state={classes}/>}
                </section> : null}
                {part === 'volumes' ? <section className={s.part}>
                    <h2>{t.storage.volumes}</h2>
                    <Kinds kinds={[KINDS.volumes]} namespace={undefined}/>
                </section> : null}
            </div>
            {creating && installed.length ? <ClassWindow drivers={installed} onClose={() => setCreating(false)}/> : null}
        </Page>
    )
}
