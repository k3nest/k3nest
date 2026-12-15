'use client'

import {useMemo, useState, type ReactNode} from 'react'
import {Inbox, PackagePlus, Star} from 'lucide-react'
import type {KubeObject} from 'shared/health'
import {isDefaultIngressClass} from 'shared/health'
import {TRAEFIK, TRAEFIK_CRD, TRAEFIK_KINDS} from 'shared/helm'
import {ingressPorts} from '../api/session'
import {useKindRight} from '../change/rights'
import {isAdministrator} from '../create/where'
import {keyOfKind, KINDS, pathOfKind} from '../data/kinds'
import type {ListState} from '../data/list'
import {orders, useList, useReachable, useSnapshot} from '../data/store'
import {installHref} from '../helm/model'
import {useWords} from '../i18n'
import {useGo} from '../lib/Link'
import {DataTable, type Column, type Row} from '../lists/DataTable'
import {NotYet} from '../lists/KindList'
import {ObjectActs} from '../lists/ObjectActs'
import {EmptyState} from '../overview/Empty'
import {IconPush, Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {objectHref} from '../shell/nav'
import {saying} from '../shell/notice'
import {Page} from '../shell/Page'
import {portsOf, type OpenPort} from './ports'
import s from './Network.module.css'

/**
 * The same class, with or without being the one for whoever names none
 */
const withDefault = (one: KubeObject, yes: boolean): KubeObject => {
    const {'ingressclass.kubernetes.io/is-default-class': _before, ...annotations} = one.metadata.annotations ?? {}
    return {...one, metadata: {...one.metadata, annotations: {...annotations, ...yes ? {'ingressclass.kubernetes.io/is-default-class': 'true'} : {}}}}
}

function Classes({classes, ingresses}: { classes: readonly KubeObject[], ingresses: readonly KubeObject[] | undefined }) {
    const {t} = useWords()
    const may: boolean = useKindRight(KINDS.ingressClasses, undefined, 'update')
    const [busy, setBusy] = useState<string>()
    const usual: string | undefined = classes.find(isDefaultIngressClass)?.metadata.name
    const columns: Column[] = useMemo(() => [{name: t.network.controller, code: true}, {name: t.network.usual}, {name: t.network.used}], [t])
    const rows: Row[] = useMemo(() => classes.map((one: KubeObject): Row => {
        const {name, uid, creationTimestamp, labels} = one.metadata
        const used: number | undefined = ingresses?.filter(({spec}: KubeObject) => spec?.ingressClassName ? spec.ingressClassName === name : name === usual).length
        return {key: name, name, uid, at: creationTimestamp, labels, href: objectHref(keyOfKind(KINDS.ingressClasses), undefined, name), cells: [String(one.spec?.controller ?? ''), name === usual ? t.network.yes : '', used === undefined ? '' : String(used)]}
    }), [classes, ingresses, usual, t])
    /**
     * One after the other: two that are the default are none, as Kubernetes then takes neither
     */
    const choose = async (name: string): Promise<void> => {
        setBusy(name)
        try {
            const {alter} = orders().manager!
            for (const one of classes) if (isDefaultIngressClass(one) && one.metadata.name !== name) await alter(KINDS.ingressClasses, one, withDefault(one, false))
            const next: KubeObject = classes.find(({metadata}: KubeObject) => metadata.name === name)!
            await alter(KINDS.ingressClasses, next, withDefault(next, true))
        } finally {
            setBusy(undefined)
        }
    }
    const acts = (row: Row): ReactNode => (
        <>
            {may && row.name !== usual ? <IconPush icon={Star} size={15} label={t.network.makeUsual(row.name)} isPending={busy === row.name} onPress={() => saying(choose(row.name))}/> : null}
            <ObjectActs kind={KINDS.ingressClasses} line object={{metadata: {name: row.name, uid: row.uid}} as KubeObject}/>
        </>
    )
    return <DataTable label={t.network.classes} columns={columns} rows={rows} acts={acts} empty={null}/>
}

function Ports({ports}: { ports: OpenPort[] }) {
    const {t} = useWords()
    const outside = ingressPorts.use()
    const columns: Column[] = useMemo(() => [{name: t.network.service}, {name: t.editor.namespace}, {name: t.network.addresses, code: true}, {name: t.network.outside}], [t])
    const rows: Row[] = useMemo(() => ports.map(({port, protocol, namespace, service, addresses}: OpenPort): Row => {
        const there: boolean = addresses.length > 0
        return {
            key: `${port}/${protocol}/${namespace}/${service}`, name: `${port}/${protocol}`, href: objectHref(keyOfKind(KINDS.services), namespace, service), mark: there ? 'ok' : 'warning', ...there ? {} : {why: t.network.taken},
            cells: [service, namespace, addresses.join(', '), there && protocol === 'TCP' && port === 80 ? String(outside.http) : there && protocol === 'TCP' && port === 443 ? String(outside.https) : '']
        }
    }), [ports, outside, t])
    return <DataTable label={t.network.ports} columns={columns} rows={rows} aged={false} title={t.network.port} empty={<EmptyState icon={Inbox} title={t.network.noPorts}><p>{t.network.noPortsText}</p></EmptyState>}/>
}

/**
 * How requests from outside get into the cluster: the ingress controllers there are, and who has the ports of the nodes
 */
export function NetworkPage() {
    const {t} = useWords()
    const go = useGo()
    const administrator: boolean = useSnapshot(isAdministrator)
    const reachable: boolean = useReachable('cluster')
    const classes: ListState = useList({path: pathOfKind(KINDS.ingressClasses)})
    const ingresses: ListState = useList({path: pathOfKind(KINDS.ingresses)})
    const services: ListState = useList({path: pathOfKind(KINDS.services), fieldSelector: 'spec.type=LoadBalancer'})
    const ports: OpenPort[] = useMemo(() => portsOf(services.items ?? []), [services.items])
    const none: boolean = classes.items?.length === 0
    const waiting: number = none ? ingresses.items?.length ?? 0 : 0
    //The chart of Traefik refuses to be installed without its definitions, which k3s leaves out with it
    const may: boolean = administrator && !!orders().helm
    const definitions: ListState = useList(may && none ? {path: pathOfKind(KINDS.definitions), fieldSelector: `metadata.name=${TRAEFIK_KINDS}`} : undefined)
    const first: string = definitions.items?.length === 0 ? installHref(TRAEFIK_CRD, {namespace: 'traefik', then: TRAEFIK}) : installHref(TRAEFIK)
    //Where they cannot be read, the form of Traefik says what is missing
    const install: ReactNode = may ? <Push look="main" icon={PackagePlus} isDisabled={!reachable || !definitions.items && !definitions.reason} onPress={() => go(first)}>{t.network.install}</Push> : null
    return (
        <Page name={t.place.network}>
            <div className={s.page}>
                <section className={s.part}>
                    <h2>{t.network.classes}</h2>
                    <p>{t.network.classesText}</p>
                    {!classes.items ? <NotYet state={classes}/> : none ? (
                        <div className={s.none}>
                            <EmptyState icon={Inbox} title={t.network.noController}><p>{t.network.noControllerText}</p>{waiting ? <p className={s.waiting}><StatusMark mark="warning" size={15} silent/>{t.network.waiting(waiting)}</p> : null}{install}</EmptyState>
                        </div>
                    ) : <Classes classes={classes.items} ingresses={ingresses.items}/>}
                </section>
                <section className={s.part}>
                    <h2>{t.network.ports}</h2>
                    <p>{t.network.portsText}</p>
                    {services.items ? <Ports ports={ports}/> : <NotYet state={services}/>}
                </section>
            </div>
        </Page>
    )
}
