'use client'

import {useMemo, type ReactNode} from 'react'
import {TriangleAlert} from 'lucide-react'
import type {NodeView, Operation} from 'shared'
import {reasonOfWarning, type Attention, type KubeObject} from 'shared/health'
import {ADDONS, isThere, SNAPSHOT_DEFINITION, type Addon, type Present} from '../addons/catalogue'
import {useOutside} from '../api/session'
import {isDefaultClass} from '../create/claim'
import {KINDS, pathOfKind} from '../data/kinds'
import type {ListState} from '../data/list'
import {useList, useNodes, useOperations} from '../data/store'
import {useWords, type Words} from '../i18n'
import {Link} from '../lib/Link'
import {hrefOfObject} from '../lists/Events'
import {plain} from '../live/project'
import {Age} from '../parts/Age'
import {StatusMark} from '../parts/StatusMark'
import {nodeHref} from '../shell/nav'
import {MARK_OF_OPERATION} from '../views/ActivityPage'
import {versionsOf, warned, type Warned} from './cluster'
import s from './ClusterView.module.css'

/**
 * So many lines are enough to see what is going on: the rest has its own page
 */
const LATEST: number = 6

const isDefaultIngress = ({metadata}: KubeObject): boolean => metadata.annotations?.['ingressclass.kubernetes.io/is-default-class'] === 'true'

/**
 * What the cluster is: its version, its machines, and what serves storage and the way in. Each line has its place from the start
 */
export function ClusterInfo() {
    const {t, format} = useWords()
    const nodes: NodeView[] = useNodes()
    const classes: ListState = useList({path: pathOfKind(KINDS.storageClasses)})
    const entries: ListState = useList({path: pathOfKind(KINDS.ingressClasses)})
    const drivers: ListState = useList({path: pathOfKind(KINDS.csiDrivers)})
    const definitions: ListState = useList({path: pathOfKind(KINDS.definitions), fieldSelector: `metadata.name=${SNAPSHOT_DEFINITION}`})
    const namespaces: ListState = useList({path: pathOfKind(KINDS.namespaces)})
    const metrics: ListState = useList({path: '/apis/metrics.k8s.io/v1beta1/nodes', every: 60_000, rank: 3})
    const outside: boolean = !!useOutside()
    const addons: string[] | undefined = useMemo(() => {
        if (!entries.items || !drivers.items || !definitions.items) return undefined
        const present: Present = {
            ingressControllers: new Set(entries.items.map(({spec}: KubeObject) => String(spec?.controller ?? ''))),
            csiDrivers: new Set(drivers.items.map(({metadata}: KubeObject) => metadata.name)),
            definitions: new Set(definitions.items.map(({metadata}: KubeObject) => metadata.name)),
            metricsApi: !!metrics.items
        }
        return ADDONS.filter((addon: Addon) => isThere(addon, present)).map(({id}: Addon) => id === 'traefik' || id === 'snapshots' || id === 'metrics' ? t.addons.of[id].name : t.storage.driverOf[id].name)
    }, [entries.items, drivers.items, definitions.items, metrics.items, t])
    //It is as old as the cluster: Kubernetes makes it first
    const made: string | undefined = namespaces.items?.find(({metadata}: KubeObject) => metadata.name === 'kube-system')?.metadata.creationTimestamp
    const architectures: string[] = [...new Set(nodes.map(({architecture}: NodeView) => architecture))].filter(Boolean).sort()
    //Which is the usual one only matters where there is a choice
    const named = ({items}: ListState, isDefault: (one: KubeObject) => boolean): string | undefined => items && (format.list(items.map((one: KubeObject) => isDefault(one) && items.length > 1 ? t.cluster.usual(one.metadata.name) : one.metadata.name)) || t.cluster.none)
    const row = (title: string, value: ReactNode, href?: string): ReactNode => <div><dt>{title}</dt><dd>{value && href ? <Link href={href}>{value}</Link> : value || '—'}</dd></div>
    return (
        <section className={s.part}>
            <h2>{t.cluster.info}</h2>
            <dl className={s.facts}>
                {row(outside ? t.cluster.kubernetes : t.nodes.version, format.list(versionsOf(nodes)))}
                {row(t.cluster.architecture, format.list(architectures))}
                {row(t.cluster.made, made ? <><Age at={made} form="ago"/> <small className="num">{format.date(made)}</small></> : undefined)}
                {row(t.cluster.storageClass, named(classes, isDefaultClass), '/volumes/?part=classes')}
                {row(t.cluster.ingressClass, named(entries, isDefaultIngress), '/network/')}
                {row(t.cluster.addons, addons && (format.list(addons) || t.cluster.noAddons), '/addons/')}
            </dl>
        </section>
    )
}

/**
 * What went wrong lately, wherever it was: each line leads to what it is about. It is history, so it has no colour; what is wrong
 * now stands at the top of the page
 */
export function LatestWarnings({told}: { told: readonly Attention[] }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const state: ListState = useList({path: '/api/v1/events', fieldSelector: 'type=Warning', project: plain, rank: 3})
    const latest: Warned[] = useMemo(() => warned(state.items ?? [], told).slice(0, LATEST), [state.items, told])
    //Those above are not repeated here, but they are there
    const others: boolean = !latest.length && !!state.items && warned(state.items).length > 0
    return (
        <section className={s.part}>
            <h2>{t.cluster.warnings}</h2>
            <ul className={s.box}>
                {latest.map(({event, count, at}: Warned) => {
                    const {name = '', namespace} = event.involvedObject ?? {}
                    const href: string | undefined = hrefOfObject(event.involvedObject ?? {})
                    return (
                        <li key={`${event.metadata.namespace}/${event.metadata.name}`} className={s.event}>
                            <TriangleAlert size={14} strokeWidth={1.75} aria-hidden/>
                            <span><b>{reasons.text(reasonOfWarning(event), words)}{count > 1 ? <em className="num">×{count}</em> : null}</b>{href ? <Link href={href}>{namespace ? `${namespace} / ${name}` : name}</Link> : <span>{name}</span>}</span>
                            {at ? <Age at={at} form="ago"/> : null}
                        </li>
                    )
                })}
                {latest.length ? null : <li className={s.nothing}>{state.items ? others ? t.cluster.noOthers : t.cluster.noWarnings : state.reason ? reasons.text(state.reason, words) : t.lists.reading}</li>}
            </ul>
        </section>
    )
}

/**
 * What was done to the machines lately. Not there where k3nest does nothing to them
 */
export function LatestOperations() {
    const {t} = useWords()
    const all: Operation[] = useOperations()
    const latest: Operation[] = useMemo(() => all.toSorted((one: Operation, other: Operation) => other.createdAt.localeCompare(one.createdAt)).slice(0, LATEST), [all])
    if (!latest.length) return null
    return (
        <section className={s.part}>
            <h2>{t.cluster.operations}<Link href="/activity/" className={s.all}>{t.cluster.allOperations}</Link></h2>
            <ul className={s.box}>
                {latest.map((one: Operation) => (
                    <li key={one.id} className={s.event}>
                        <StatusMark mark={MARK_OF_OPERATION[one.state]} size={13}/>
                        <span><b>{t.operation[one.kind]}</b>{one.node ? <Link href={nodeHref(one.node)}>{one.node}</Link> : null}</span>
                        <Age at={one.createdAt} form="ago"/>
                    </li>
                ))}
            </ul>
        </section>
    )
}
