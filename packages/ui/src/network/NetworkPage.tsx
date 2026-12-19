'use client'

import {useMemo, useState, type ReactNode} from 'react'
import {Inbox, PackagePlus, Star} from 'lucide-react'
import type {NodeView} from 'shared'
import {TRAEFIK_CONTROLLER, type KubeObject} from 'shared/health'
import {isDefaultIngressClass} from 'shared/health'
import {useKindRight} from '../change/rights'
import {isAdministrator} from '../create/where'
import {keyOfKind, KINDS, pathOfKind} from '../data/kinds'
import type {ListState} from '../data/list'
import {orders, useList, useNodes, useReachable, useSnapshot} from '../data/store'
import {useWords} from '../i18n'
import {setQuery, useQuery} from '../lib/address'
import {Choice} from '../parts/Choice'
import {DataTable, type Column, type Row} from '../lists/DataTable'
import {NotYet} from '../lists/KindList'
import {ObjectActs} from '../lists/ObjectActs'
import {EmptyState} from '../overview/Empty'
import {IconPush, Push} from '../parts/Push'
import {StatusMark} from '../parts/StatusMark'
import {objectHref} from '../shell/nav'
import {saying} from '../shell/notice'
import {Page} from '../shell/Page'
import {useHasTraefik} from './asking'
import {Gateways} from './Gateways'
import {portsOf, waits, type OpenPort} from './ports'
import {seenAs} from './ways'
import {releaseOf} from './traefik'
import {TraefikWindow} from './TraefikWindow'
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
            {/*Without its class a controller that Helm has installed would still be there: its page uninstalls it*/}
            {releaseOf(classes.find(({metadata}: KubeObject) => metadata.name === row.name)!) ? null : <ObjectActs kind={KINDS.ingressClasses} line object={{metadata: {name: row.name, uid: row.uid}} as KubeObject}/>}
        </>
    )
    return <DataTable label={t.network.classes} columns={columns} rows={rows} acts={acts} empty={null}/>
}

function Ports({ports}: { ports: OpenPort[] }) {
    const {t} = useWords()
    const nodes: NodeView[] = useNodes()
    const columns: Column[] = useMemo(() => [{name: t.network.service}, {name: t.editor.namespace}, {name: t.object.kind}, {name: t.network.addresses, code: true}], [t])
    const rows: Row[] = useMemo(() => ports.map((one: OpenPort): Row => {
        const {port, protocol, namespace, service, type, addresses} = one
        const there: boolean = !waits(one)
        return {
            key: `${port}/${protocol}/${type}/${namespace}/${service}`, name: `${port}/${protocol}`, href: objectHref(keyOfKind(KINDS.services), namespace, service), mark: there ? 'ok' : 'warning', ...there ? {} : {why: t.network.taken},
            cells: [service, namespace, type, type === 'NodePort' ? t.network.everyNode : addresses.map((address: string) => seenAs(address, nodes)).join(', ')]
        }
    }), [ports, nodes, t])
    return <DataTable label={t.network.ports} columns={columns} rows={rows} aged={false} title={t.network.port} empty={<EmptyState icon={Inbox} title={t.network.noPorts}><p>{t.network.noPortsText}</p></EmptyState>}/>
}

type Part = 'classes' | 'gateways' | 'ports'

/**
 * How requests from outside get into the cluster: the ingress controllers there are, and who has the ports of the nodes
 */
export function NetworkPage() {
    const {t} = useWords()
    const administrator: boolean = useSnapshot(isAdministrator)
    const classes: ListState = useList({path: pathOfKind(KINDS.ingressClasses)})
    const ingresses: ListState = useList({path: pathOfKind(KINDS.ingresses)})
    const services: ListState = useList({path: pathOfKind(KINDS.services), fieldSelector: 'spec.type!=ClusterIP'})
    const ports: OpenPort[] = useMemo(() => portsOf(services.items ?? []), [services.items])
    const none: boolean = classes.items?.length === 0
    const waiting: number = none ? ingresses.items?.length ?? 0 : 0
    //One part at a time: the sidebar names them, or the switch where there is no sidebar
    const asked: string | undefined = useQuery('part')
    const part: Part = asked === 'ports' || asked === 'gateways' ? asked : 'classes'
    const offered: boolean = useHasTraefik()
    const reachable: boolean = useReachable('cluster')
    const [installing, setInstalling] = useState<boolean>(false)
    const can: boolean = administrator && !!orders().helm && offered && !!classes.items && !classes.items.some(({spec}: KubeObject) => spec?.controller === TRAEFIK_CONTROLLER)
    const install: ReactNode = can ? <Push look="main" icon={PackagePlus} isDisabled={!reachable} onPress={() => setInstalling(true)}>{t.network.install}</Push> : null
    return (
        <Page name={t.place.network}>
            <div className={s.page}>
                <div data-in-menu><Choice<Part> label={t.place.network} value={part} onChange={(next) => setQuery({part: next === 'classes' ? undefined : next})} options={[{id: 'classes', text: t.sub.ingressClasses}, {id: 'gateways', text: t.sub.gateways}, {id: 'ports', text: t.sub.ports}]}/></div>
                {part === 'classes' ? <section className={s.part}>
                    <div className={s.head}><h2>{t.network.classes}</h2>{none ? null : install}</div>
                    <p>{t.network.classesText}</p>
                    {!classes.items ? <NotYet state={classes}/> : none ? (
                        <div className={s.none}>
                            <EmptyState icon={Inbox} title={t.network.noController}><p>{t.network.noControllerText}</p>{waiting ? <p className={s.waiting}><StatusMark mark="warning" size={15} silent/>{t.network.waiting(waiting)}</p> : null}{install}</EmptyState>
                        </div>
                    ) : <Classes classes={classes.items} ingresses={ingresses.items}/>}
                </section> : part === 'gateways' ? <section className={s.part}>
                    <div className={s.head}><h2>{t.network.gateways}</h2></div>
                    <p>{t.network.gatewaysText}</p>
                    {classes.items ? <Gateways classes={classes.items}/> : <NotYet state={classes}/>}
                </section> : <section className={s.part}>
                    <div className={s.head}><h2>{t.network.ports}</h2></div>
                    <p>{t.network.portsText}</p>
                    {services.items ? <Ports ports={ports}/> : <NotYet state={services}/>}
                </section>}
            </div>
            {installing ? <TraefikWindow onClose={() => setInstalling(false)}/> : null}
        </Page>
    )
}
