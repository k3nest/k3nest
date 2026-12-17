'use client'

import {useMemo} from 'react'
import {endpointsView, type EndpointsView, type EndpointView, type EntryView, type KubeObject, type NamespaceOverview} from 'shared/health'
import {keyOfKind, KINDS, pathOfKind, ROUTES} from '../data/kinds'
import type {ListState} from '../data/list'
import {useList, useNamespace} from '../data/store'
import {useWords, type Words} from '../i18n'
import {hrefOf, isPage} from '../lib/entry'
import {Link} from '../lib/Link'
import {StatusMark} from '../parts/StatusMark'
import {objectHref, podHref} from '../shell/nav'
import {Addresses} from './Addresses'
import {useEntryPorts} from './asking'
import o from '../lists/ObjectPage.module.css'
import s from './Network.module.css'

/**
 * What is behind a Service, followed
 */
function useBehind(namespace: string, name: string): { slices: ListState, behind: EndpointsView } {
    const slices: ListState = useList({path: pathOfKind(KINDS.slices, namespace), labelSelector: `kubernetes.io/service-name=${name}`})
    const behind: EndpointsView = useMemo(() => endpointsView(slices.items ?? []), [slices.items])
    return {slices, behind}
}

/**
 * Whether anything answers behind it, beside its name
 */
export function ServiceMark({object: {metadata: {name, namespace = ''}, spec}}: { object: KubeObject }) {
    const {slices, behind} = useBehind(namespace, name)
    return slices.items && spec?.type !== 'ExternalName' ? <StatusMark mark={behind.mark} size={22}/> : null
}

/**
 * A Service on its page: where it is reached, what is behind it, and what leads to it
 */
export function ServiceDetail({object}: { object: KubeObject }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const {name, namespace = ''} = object.metadata
    const {slices, behind} = useBehind(namespace, name)
    const overview: NamespaceOverview | undefined | null = useNamespace(namespace, 'kind')
    //Two rules of one route may be for the same address, such as one for each method
    const leading: EntryView[] = (overview?.entries ?? []).filter(({service, by, host, path}: EntryView, i: number, all: EntryView[]) => by && service === name
        && all.findIndex((one: EntryView) => one.service === service && one.by?.kind === by.kind && one.by.name === by.name && one.host === host && one.path === path) === i)
    const ports = useEntryPorts()
    const type: string = object.spec?.type ?? 'ClusterIP'
    return (
        <>
            <section className={o.box}>
                <h2>{t.service.ways}</h2>
                <Addresses service={object} inside/>
            </section>
            {type === 'ExternalName' ? null : (
                <section className={o.box}>
                    <h2>{t.service.backends}{behind.all.length ? <span className="num">{t.running.ready(behind.ready, behind.all.length)}</span> : null}</h2>
                    {!slices.items ? <p className={o.none}>{slices.reason ? reasons.text(slices.reason, words) : t.lists.reading}</p>
                        : behind.all.length ? (
                            <ul className={s.rows}>{behind.all.map(({address, ready, node, pod}: EndpointView) => (
                                <li key={pod ?? address}><StatusMark mark={ready ? 'ok' : 'warning'} size={14}/>{pod ? <Link href={podHref(namespace, pod)}>{pod}</Link> : null}<code>{address}</code><span className={s.faint}>{[ready ? undefined : t.service.notReady, node].filter(Boolean).join(' · ')}</span></li>
                            ))}</ul>
                        ) : <p className={s.warn} role="status"><StatusMark mark="warning" size={15} silent/>{t.service.noBackends}</p>}
                </section>
            )}
            <section className={o.box}>
                <h2>{t.service.leading}<span className="num">{leading.length || ''}</span></h2>
                {leading.length ? <ul className={s.rows}>{leading.map((entry: EntryView) => {
                    const {host, path, by, mark, reason} = entry
                    const address: string = `${host === '*' ? t.network.anyHost : host}${path === '/' ? '' : path}`
                    return <li key={`${by!.kind}/${by!.name}/${host}${path}`}><StatusMark mark={mark} size={14}/>{host === '*' && !path ? null : host.startsWith('*') || !isPage(entry) ? <code>{address}</code> : <a href={hrefOf(entry, ports)} target="_blank" rel="noreferrer">{address}</a>}
                        <span className={s.faint}>{t.removal.kinds[by!.kind]} <Link href={objectHref(keyOfKind(by!.kind === 'Ingress' ? KINDS.ingresses : ROUTES[by!.kind]), namespace, by!.name)}>{by!.name}</Link>{reason && mark !== 'ok' ? ` · ${reasons.text(reason, words)}` : ''}</span></li>
                })}</ul> : <p className={o.none}>{t.service.noLeading}</p>}
            </section>
        </>
    )
}
