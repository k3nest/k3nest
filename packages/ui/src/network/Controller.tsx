'use client'

import {useMemo, useState, type ReactNode} from 'react'
import {Settings2, Trash2} from 'lucide-react'
import {isDefaultIngressClass, MARKS, TRAEFIK_CONTROLLER, type KubeObject, type Mark, type NamespaceOverview, type PodView, type RouteKind, type WorkloadGroup, type WorkloadView} from 'shared/health'
import {isAdministrator} from '../create/where'
import {keyOfKind, KINDS, pathOfKind, ROUTES} from '../data/kinds'
import type {ListState} from '../data/list'
import {orders, useList, useNamespace, useReachable, useSnapshot} from '../data/store'
import {useKeptByK3s} from '../helm/asking'
import {releaseHref, type HelmTarget} from '../helm/model'
import {useWords, type Words} from '../i18n'
import {Link} from '../lib/Link'
import {roomy, useScreen} from '../lib/size'
import {ObjectActs} from '../lists/ObjectActs'
import {Window} from '../parts/Float'
import {IconPush, Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {objectHref, podHref} from '../shell/nav'
import {Addresses} from './Addresses'
import {useInstallation, useRoutesOf} from './asking'
import {INSTANCE, isOfK3s, releaseOf} from './traefik'
import {TraefikWindow} from './TraefikWindow'
import {uninstalling} from './uninstalling'
import o from '../lists/ObjectPage.module.css'
import s from './Network.module.css'

/**
 * The workloads of the controller, as they are judged everywhere
 */
function useRunning(namespace: string | undefined, workloads: readonly KubeObject[]): WorkloadView[] {
    const overview: NamespaceOverview | undefined | null = useNamespace(namespace ?? '', 'kind')
    return (overview?.groups ?? []).flatMap((group: WorkloadGroup) => group.workloads).filter((one: WorkloadView) => workloads.some(({metadata}: KubeObject) => metadata.name === one.name))
}

/**
 * How the controller is, beside the name of its class
 */
export function ControllerMark({object}: { object: KubeObject }) {
    const namespace: string | undefined = releaseOf(object)?.namespace
    const running: WorkloadView[] = useRunning(namespace, useInstallation(namespace, object.metadata.labels?.[INSTANCE]).workloads)
    const worst: Mark | undefined = MARKS.find((mark: Mark) => running.some((one: WorkloadView) => one.mark === mark))
    return worst ? <StatusMark mark={worst} size={22}/> : null
}

/**
 * The controller behind a class of Ingresses: the ports it is open at, whether it runs, and who uses it
 */
export function Controller({object}: { object: KubeObject }) {
    const words: Words = useWords()
    const {t, reasons} = words
    const release: HelmTarget | undefined = releaseOf(object)
    const namespace: string | undefined = release?.namespace
    const {name, labels} = object.metadata
    const {service, workloads, known} = useInstallation(namespace, labels?.[INSTANCE])
    const ingresses: ListState = useList({path: pathOfKind(KINDS.ingresses)})
    const usual: boolean = isDefaultIngressClass(object)
    const may: boolean = useSnapshot(isAdministrator) && !!orders().helm
    const {routes, without} = useRoutesOf(object)
    const mine: KubeObject[] = useMemo(() => (ingresses.items ?? []).filter(({spec}: KubeObject) => spec?.ingressClassName ? spec.ingressClassName === name : usual), [ingresses.items, name, usual])
    const running: WorkloadView[] = useRunning(namespace, workloads)
    const ports = (service?.spec?.ports ?? []) as { name?: string, port: number, protocol?: string }[]
    const usualName: Readonly<Record<string, string>> = {web: 'HTTP', websecure: 'HTTPS'}
    return (
        <>
            {release && known ? (
                <section className={o.box}>
                    <h2>{t.network.doors}</h2>
                    {ports.length ? <dl className={s.doors}>{ports.map(({name: called = '', port, protocol = 'TCP'}) => <div key={`${port}/${protocol}`}><dt>{usualName[called] ?? called}</dt><dd>{port}{protocol === 'TCP' ? '' : `/${protocol}`}</dd></div>)}</dl> : <p className={o.none}>{t.network.noDoors}</p>}
                    {service ? <Addresses service={service}/> : null}
                    {may ? <p className={s.faint}><Link href={releaseHref(release)} className={s.link}>{t.addons.manage}</Link></p> : null}
                </section>
            ) : null}
            {running.length ? (
                <section className={o.box}>
                    <h2>{t.workload.pods}<span className="num">{t.running.ready(running.reduce((sum: number, {ready}: WorkloadView) => sum + ready, 0), running.reduce((sum: number, {wanted}: WorkloadView) => sum + (wanted ?? 0), 0))}</span></h2>
                    <ul className={s.rows}>{running.flatMap(({pods}: WorkloadView) => pods).map((pod: PodView) => <li key={pod.name}><StatusMark mark={pod.mark} size={14}/><Link href={podHref(namespace!, pod.name)}>{pod.name}</Link><span className={s.faint}>{pod.reason && pod.mark !== 'ok' ? reasons.text(pod.reason, words) : pod.node}</span></li>)}</ul>
                </section>
            ) : null}
            <section className={o.box}>
                <h2>{t.network.usedBy}<span className="num">{ingresses.items ? mine.length + routes.length : ''}</span></h2>
                {mine.length + routes.length ? <ul className={s.rows}>{routes.map(({kind, metadata, spec}: KubeObject) => (
                    <li key={metadata.uid}><Link href={objectHref(keyOfKind(ROUTES[kind as RouteKind]), metadata.namespace, metadata.name)}>{metadata.namespace} / {metadata.name}</Link><span className={s.faint}>{t.route.kinds[kind as RouteKind]} · {((spec?.hostnames ?? [t.network.anyHost]) as string[]).join(', ')}</span></li>
                ))}{mine.map(({metadata, spec}: KubeObject) => (
                    <li key={metadata.uid}><Link href={objectHref(keyOfKind(KINDS.ingresses), metadata.namespace, metadata.name)}>{metadata.namespace} / {metadata.name}</Link><span className={s.faint}>{t.removal.kinds.Ingress} · {((spec?.rules ?? []) as { host?: string }[]).map(({host}) => host ?? t.network.anyHost).join(', ')}</span></li>
                ))}</ul> : <p className={o.none}>{t.network.usedByNone}</p>}
                {without ? <p className={s.warn} role="status"><StatusMark mark="warning" size={15} silent/>{t.network.without}<Link href="/network/?part=gateways" className={s.link}>{t.network.makeGateway}</Link></p> : null}
                <p className={s.faint}>{t.network.howTo(name)}</p>
            </section>
        </>
    )
}

/**
 * What can be done with the controller on the page of its class. Deleting the class alone would leave the controller, so that is there only
 * where Helm does not know it
 */
export function ControllerActs({object, onRemoved}: { object: KubeObject, onRemoved: () => void }) {
    const {t} = useWords()
    const may: boolean = useSnapshot(isAdministrator) && !!orders().helm
    const reachable: boolean = useReachable('cluster')
    const small: boolean = !roomy(useScreen())
    const release: HelmTarget | undefined = releaseOf(object)
    const kept: boolean = useKeptByK3s().has(`${release?.namespace}/${release?.release}`)
    const {service} = useInstallation(release?.namespace, object.metadata.labels?.[INSTANCE])
    const [open, setOpen] = useState<'settings' | 'asking'>()
    const close = (): void => setOpen(undefined)
    if (!release) return <ObjectActs kind={KINDS.ingressClasses} object={object} onRemoved={onRemoved}/>
    if (!may || kept) return null
    const title: string = t.helm.uninstallOf(release.release)
    const window: ReactNode = open === 'settings' ? <TraefikWindow former={{target: release, service}} onClose={close}/>
        : open === 'asking' ? (
            <Window open alert onClose={close} title={title} width={480} foot={<div className={s.foot}><Push onPress={close}>{t.action.cancel}</Push><Push look="danger" onPress={() => {
                close()
                uninstalling.set(release)
            }}>{t.helm.uninstall}</Push></div>}><p>{t.network.uninstallText}</p></Window>
        ) : null
    return (
        <>
            {small ? <IconPush icon={Trash2} size={19} label={t.helm.uninstall} isDisabled={!reachable} onPress={() => setOpen('asking')}/> : <Push icon={Trash2} look="bad" isDisabled={!reachable} onPress={() => setOpen('asking')}>{t.helm.uninstall}</Push>}
            {object.spec?.controller !== TRAEFIK_CONTROLLER || !isOfK3s(object) ? null : small ? <IconPush icon={Settings2} size={19} label={t.network.settings} isDisabled={!reachable} onPress={() => setOpen('settings')}/> : <Push icon={Settings2} look="main" isDisabled={!reachable} onPress={() => setOpen('settings')}>{t.network.settings}</Push>}
            {window}
        </>
    )
}
