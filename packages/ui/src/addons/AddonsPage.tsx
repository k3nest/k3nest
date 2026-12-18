'use client'

import {useEffect, useMemo, useState, type ReactNode} from 'react'
import {PackagePlus} from 'lucide-react'
import type {NodeView} from 'shared'
import {TRAEFIK_CONTROLLER, type KubeObject} from 'shared/health'
import {isAdministrator} from '../create/where'
import {keyOfKind, KINDS, pathOfKind} from '../data/kinds'
import type {ListState} from '../data/list'
import {orders, useList, useNodes, useReachable, useSnapshot} from '../data/store'
import {installHref} from '../helm/model'
import {useWords} from '../i18n'
import {Link, useGo} from '../lib/Link'
import {NotYet} from '../lists/KindList'
import {useHasTraefik} from '../network/asking'
import {TraefikWindow} from '../network/TraefikWindow'
import {Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {objectHref} from '../shell/nav'
import {Page} from '../shell/Page'
import {ADDONS, isThere, KINDS_OF_ADDONS, SNAPSHOT_DEFINITION, type Addon, type AddonKind, type Present} from './catalogue'
import s from '../storage/Storage.module.css'

/**
 * What can be installed in the cluster, by kind, and whether it is there. Installing goes to the form of Helm, with what the
 * cluster needs filled in, which the person sees before anything is done
 */
export function AddonsPage() {
    const {t} = useWords()
    const go = useGo()
    const reachable: boolean = useReachable('cluster')
    const may: boolean = useSnapshot(isAdministrator) && !!orders().helm
    const machines: NodeView[] = useNodes()
    const nodes: number = machines.length
    //The chart of Traefik comes from k3s itself
    const k3s: boolean = useHasTraefik()
    const [installing, setInstalling] = useState<boolean>(false)
    const offered: readonly Addon[] = k3s ? ADDONS : ADDONS.filter(({id}: Addon) => id !== 'traefik')
    const classes: ListState = useList({path: pathOfKind(KINDS.ingressClasses)})
    const drivers: ListState = useList({path: pathOfKind(KINDS.csiDrivers)})
    const definitions: ListState = useList({path: pathOfKind(KINDS.definitions), fieldSelector: `metadata.name=${SNAPSHOT_DEFINITION}`})
    //Everybody may read them: whether they answer says whether something serves them
    const metrics: ListState = useList({path: '/apis/metrics.k8s.io/v1beta1/nodes', every: 60_000, rank: 3})
    const present: Present = useMemo(() => ({
        ingressControllers: new Set((classes.items ?? []).map(({spec}: KubeObject) => String(spec?.controller ?? ''))),
        csiDrivers: new Set((drivers.items ?? []).map(({metadata}: KubeObject) => metadata.name)),
        definitions: new Set((definitions.items ?? []).map(({metadata}: KubeObject) => metadata.name)),
        metricsApi: !!metrics.items
    }), [classes.items, drivers.items, definitions.items, metrics.items])
    const known: boolean = !!classes.items && !!drivers.items && !!definitions.items && (!!metrics.items || !!metrics.reason)
    //The other pages lead to a kind of them
    useEffect(() => {
        if (!known || !location.hash) return
        document.getElementById(location.hash.slice(1))?.scrollIntoView({block: 'start'})
    }, [known])
    //What can be done with Traefik stands on the page of its class
    const traefik: string = objectHref(keyOfKind(KINDS.ingressClasses), undefined, classes.items?.find(({spec}: KubeObject) => spec?.controller === TRAEFIK_CONTROLLER)?.metadata.name ?? '')
    const card = (addon: Addon): ReactNode => {
        const {id, chart, namespace, values} = addon
        const there: boolean = isThere(addon, present)
        const {name, text} = id === 'traefik' || id === 'snapshots' || id === 'metrics' ? t.addons.of[id] : t.storage.driverOf[id]
        return (
            <li key={id} className={s.driver}>
                <div><b>{name}</b><p>{text}</p></div>
                <div className={s.state}>
                    {there ? <span className={s.on}><StatusMark mark="ok" size={14} silent/>{t.storage.installed}</span> : <span className={s.off}>{t.storage.notInstalled}</span>}
                    {there ? id === 'traefik' ? <Link href={traefik} className={s.link}>{t.addons.manageIt}</Link> : may ? <Link href="/helm/" className={s.link}>{t.addons.manage}</Link> : null
                        : may ? <Push small look="main" icon={PackagePlus} isDisabled={!reachable} onPress={() => id === 'traefik' ? setInstalling(true) : go(installHref(chart, {...namespace ? {namespace} : {}, ...values ? {values: values(nodes)} : {}}))}>{t.storage.install}</Push> : null}
                </div>
            </li>
        )
    }
    return (
        <Page name={t.place.addons}>
            <div className={s.page}>
                <p className={s.intro}>{may ? t.addons.text : t.addons.textOthers}</p>
                {!known ? <NotYet state={classes.items ? drivers.items ? definitions : drivers : classes}/> : KINDS_OF_ADDONS.filter((kind: AddonKind) => offered.some((addon: Addon) => addon.kind === kind)).map((kind: AddonKind) => (
                    <section key={kind} id={kind} className={s.part}>
                        <h2>{t.addons.kinds[kind]}</h2>
                        <p>{t.addons.kindText[kind]}</p>
                        <ul className={s.drivers}>{offered.filter((addon: Addon) => addon.kind === kind).map(card)}</ul>
                    </section>
                ))}
            </div>
            {installing ? <TraefikWindow onClose={() => setInstalling(false)}/> : null}
        </Page>
    )
}
