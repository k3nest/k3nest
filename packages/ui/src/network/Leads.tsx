'use client'

import {Fragment, useState, type ReactNode} from 'react'
import {ArrowRight, Plus} from 'lucide-react'
import type {RouteKind} from 'shared/health'
import {keyOfKind, KINDS, ROUTES} from '../data/kinds'
import {useReachable} from '../data/store'
import {useWords} from '../i18n'
import {Link, useGo} from '../lib/Link'
import {Push} from '../parts/Push'
import {objectHref, workloadHref} from '../shell/nav'
import type {Lead, Target} from './lead'
import s from './Network.module.css'

/**
 * So many lines at first: every HTTP route goes through the listener without a host
 */
const FEW: number = 4

/**
 * Where the requests for a host of a Gateway go: the routes, and the workloads at their end
 * @param makeHref the form for a route to it; undefined for who may not make one
 */
export function Leads({leads, makeHref}: { leads: readonly Lead[], makeHref?: string }) {
    const {t, format} = useWords()
    const go = useGo()
    const reachable: boolean = useReachable('cluster')
    const [all, setAll] = useState<boolean>(false)
    const target = (one: Target, namespace: string): ReactNode => one.what === 'workload' ? <Link href={workloadHref({namespace: one.namespace ?? namespace, kind: one.kind, name: one.name})} title={t.kind[one.kind]}>{one.name}</Link>
        : one.what === 'service' ? <Link href={objectHref(keyOfKind(KINDS.services), one.namespace ?? namespace, one.name)} title="Service">{one.name}</Link>
            : <span className={one.what === 'missing' ? s.gone : undefined}>{one.what === 'missing' ? t.network.serviceGone(one.name) : one.name}</span>
    if (!leads.length) return makeHref ? <Push small look="quiet" icon={Plus} isDisabled={!reachable} onPress={() => go(makeHref)}>{t.network.createRoute}</Push> : <span className={s.faint}>{t.network.noRoutes}</span>
    return (
        <ul className={s.leads}>
            {(all ? leads : leads.slice(0, FEW)).map(({route: {kind, metadata}, hosts, targets, redirect}: Lead) => (
                <li key={metadata.uid ?? `${kind}/${metadata.namespace}/${metadata.name}`}>
                    <Link href={objectHref(keyOfKind(ROUTES[kind as RouteKind]), metadata.namespace, metadata.name)} title={t.route.kinds[kind as RouteKind]}>{metadata.namespace} / {metadata.name}</Link>
                    {hosts.length ? <small>{format.list(hosts)}</small> : null}
                    {redirect ? <><ArrowRight size={13} aria-hidden/><span>{t.network.toHttps}</span></> : null}
                    {targets.length ? <><ArrowRight size={13} aria-hidden/><span>{targets.map((one: Target, i: number) => <Fragment key={`${one.what}/${one.namespace}/${one.name}`}>{i ? t.structure.comma : null}{target(one, metadata.namespace ?? '')}</Fragment>)}</span></> : null}
                </li>
            ))}
            {leads.length > FEW ? <li><Push small look="quiet" onPress={() => setAll(!all)}>{all ? t.network.fewerRoutes : t.network.moreRoutes(leads.length - FEW)}</Push></li> : null}
        </ul>
    )
}
