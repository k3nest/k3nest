'use client'

import {Trash2} from 'lucide-react'
import type {KubeObject} from 'shared/health'
import {useWords} from '../i18n'
import {useUsualGateway, useWays} from '../network/asking'
import {Field} from '../parts/Field'
import {IconPush, Push} from '../parts/Push'
import {portsFor, type IngressEntry, type PathEntry, type ServiceEntry} from './entries'
import {IngressClass, IngressRedirect, IngressRules, IngressTls, portsOfService, ServicePorts, ServiceType, ServiceWays} from './EntryForms'
import {followed} from './follow'
import {usualService, type Bundle} from './model'
import {newKey} from './objects'
import {Group, type PartProps} from './parts'
import {RouteGateway, RouteHosts, RouteHttps, RouteRules} from './RouteForms'
import {emptyRoute, hiddenInRoute, idOfGateway, newRouteRule, type RouteEntry} from './routes'
import s from './EditPage.module.css'

/**
 * How it is reached: the Services that lead to its pods, and the HTTPRoutes and Ingresses that lead to those. Where a Gateway works, a
 * new way in is a route; what there is of the other kind stays in sight (user's decision, 2026-12-17)
 */
export function NetworkPart({draft, change, wrong, namespace, name, bundle, fresh}: PartProps & { name: string, bundle: Bundle, fresh: boolean }) {
    const {t} = useWords()
    const {services, ingresses, routes, containers} = draft
    const open: KubeObject | undefined = useUsualGateway(namespace)
    const ways = useWays()
    const ports = containers.filter(({init}) => !init).flatMap(({draft: each}) => each.ports).filter(({port}) => port.trim())
    //The first of each is called like a new workload, whose name may still change
    const usual = (i: number): string => fresh && !i ? name : ''
    const taken = (all: readonly { metadata: { name: string } }[], now: readonly { name: string }[]): string => {
        if (fresh && !now.length || !name) return ''
        const used: ReadonlySet<string> = new Set([...all.map(({metadata}) => metadata.name), ...now.map((each) => each.name)])
        for (let i: number = 1; ; i++) {
            const free: string = i === 1 ? name : `${name}-${i}`
            if (!used.has(free)) return free
        }
    }
    const calledBy = (service: ServiceEntry, i: number): string => fresh ? usualService(service, i, name) : ''
    //What leads to it follows its ports and its name
    const putService = (key: string, next: Partial<ServiceEntry>): void => {
        const at: number = services.findIndex((each: ServiceEntry) => each.key === key)
        const before: ServiceEntry = services[at]
        const after: ServiceEntry = {...before, ...next}
        const all: ServiceEntry[] = services.with(at, after)
        const elsewhere: ReadonlySet<string> = new Set([...all.filter((_, i: number) => i !== at).map((each: ServiceEntry, i: number) => each.name || calledBy(each, i < at ? i : i + 1)), ...bundle.services.map(({metadata}) => metadata.name).filter((one: string) => one !== before.origin?.metadata.name)])
        change({services: all, ...followed({routes, ingresses}, before, after, before.name || calledBy(before, at), after.name || calledBy(after, at), at === 0, elsewhere)})
    }
    const putIngress = (key: string, next: Partial<IngressEntry>): void => change({ingresses: ingresses.map((each: IngressEntry) => each.key === key ? {...each, ...next} : each)})
    const putRoute = (key: string, next: Partial<RouteEntry>): void => change({routes: routes.map((each: RouteEntry) => each.key === key ? {...each, ...next} : each)})
    const firstBackend = (): { service: string, port: string } => ({service: services[0]?.name ?? '', port: services[0]?.ports[0]?.port ?? ''})
    const firstPath = (): PathEntry => ({path: '/', type: 'Prefix', service: services[0]?.name ?? '', port: services[0]?.ports[0]?.port ?? ''})
    //What is typed here counts before what is there already
    const portsOf = (called: string): string[] => {
        const mine: ServiceEntry | undefined = services.find((each: ServiceEntry, i: number) => (each.name || calledBy(each, i)) === called)
        return mine ? mine.ports.flatMap(({port, name: named}) => [port.trim(), named.trim()]).filter(Boolean) : portsOfService(bundle.services, called)
    }
    const addService = (): void => change({services: [...services, {
        key: newKey(), name: taken(bundle.services, services), type: 'ClusterIP', headless: false, sticky: false,
        //What the containers listen on is known already
        ports: portsFor(ports)
    }]})
    const first: string = services[0] && (services[0].name || calledBy(services[0], 0))
    const known: string[] = [...new Set([...services.map((each: ServiceEntry, i: number) => each.name || calledBy(each, i)), ...bundle.services.map(({metadata}) => metadata.name)])].filter(Boolean)
    const addRoute = (): void => {
        const {service, port} = firstBackend()
        change({routes: [...routes, {...emptyRoute('HTTPRoute', idOfGateway(open!)), name: taken(bundle.routes, routes), rules: [newRouteRule(service, port)]}]})
    }
    return (
        <div className={s.groups}>
            <div className={s.column}>
                <div className={s.head}><div><h2>{t.editor.services}</h2><p className={s.note}>{t.editor.servicesNote}</p></div><Push onPress={addService}>{t.editor.addService}</Push></div>
                {services.length ? null : <p className={s.empty}>{t.editor.noServices}</p>}
                {services.map((service: ServiceEntry, n: number) => {
                    const {key, origin} = service
                    const of = {entry: service, put: (next: Partial<ServiceEntry>) => putService(key, next), wrong: (field: string) => wrong(key, field)}
                    return (
                        <Group key={key} title={service.name || calledBy(service, n) || '—'} aside={<IconPush icon={Trash2} size={16} label={t.editor.dropService(service.name)} onPress={() => change({services: services.filter((each: ServiceEntry) => each.key !== key)})}/>}>
                            <div className={s.two}>
                                <Field label={t.editor.name} code value={service.name} placeholder={calledBy(service, n)} isReadOnly={!!origin} onChange={(name: string) => putService(key, {name})} wrong={wrong(key, 'name')}/>
                                <ServiceType {...of}/>
                            </div>
                            <div className={s.inner}><h4>{t.edit.port}</h4><ServicePorts {...of} targets={ports.flatMap((each) => [each.name.trim(), each.port.trim()]).filter(Boolean)}/></div>
                            <ServiceWays {...of}/>
                        </Group>
                    )
                })}
            </div>
            <div className={s.column}>
                {open || routes.length ? (
                    <>
                        <div className={s.head}><div><h2>{t.route.title}</h2><p className={s.note}>{services.length ? t.route.note : t.editor.needsService}</p></div><Push isDisabled={!services.length || !open} onPress={addRoute}>{t.route.add}</Push></div>
                        {routes.length ? null : <p className={s.empty}>{t.route.none}</p>}
                        {routes.map((route: RouteEntry, n: number) => {
                            const {key, origin} = route
                            const of = {entry: route, put: (next: Partial<RouteEntry>) => putRoute(key, next), wrong: (field: string) => wrong(key, field)}
                            return (
                                <Group key={key} title={route.name || usual(n) || '—'} aside={<IconPush icon={Trash2} size={16} label={t.route.drop(route.name)} onPress={() => change({routes: routes.filter((each: RouteEntry) => each.key !== key)})}/>}>
                                    {origin && hiddenInRoute(origin, 'HTTPRoute', route.partner).length ? <p className={s.hidden}>{t.editor.hidden(hiddenInRoute(origin, 'HTTPRoute', route.partner).join(', '))}</p> : null}
                                    <div className={s.two}>
                                        <Field label={t.editor.name} code value={route.name} placeholder={usual(n)} isReadOnly={!!origin} onChange={(name: string) => putRoute(key, {name})} wrong={wrong(key, 'name')}/>
                                        <RouteGateway {...of} namespace={namespace}/>
                                    </div>
                                    <RouteHosts {...of}/>
                                    <RouteHttps {...of} namespace={namespace} ways={ways}/>
                                    <RouteRules {...of} namespace={namespace} usual={first} first={firstBackend} portsOf={portsOf} services={known}/>
                                </Group>
                            )
                        })}
                    </>
                ) : null}
                {open && !ingresses.length ? null : <div className={s.head}><div><h2>{t.editor.ingresses}</h2><p className={s.note}>{services.length ? t.editor.ingressesNote : t.editor.needsService}</p></div><Push isDisabled={!services.length} onPress={() => change({ingresses: [...ingresses, {key: newKey(), name: taken(bundle.ingresses, ingresses), className: '', rules: [{host: '', paths: [firstPath()]}], tls: []}]})}>{t.editor.addIngress}</Push></div>}
                {open || ingresses.length ? null : <p className={s.empty}>{t.editor.noIngresses}</p>}
                {ingresses.map((ingress: IngressEntry, n: number) => {
                    const {key, origin} = ingress
                    const of = {entry: ingress, put: (next: Partial<IngressEntry>) => putIngress(key, next), wrong: (field: string) => wrong(key, field)}
                    return (
                        <Group key={key} title={ingress.name || usual(n) || '—'} aside={<IconPush icon={Trash2} size={16} label={t.editor.dropIngress(ingress.name)} onPress={() => change({ingresses: ingresses.filter((each: IngressEntry) => each.key !== key)})}/>}>
                            <div className={s.two}>
                                <Field label={t.editor.name} code value={ingress.name} placeholder={usual(n)} isReadOnly={!!origin} onChange={(name: string) => putIngress(key, {name})} wrong={wrong(key, 'name')}/>
                                <IngressClass {...of}/>
                            </div>
                            <IngressRules {...of} usual={first} first={firstPath} portsOf={portsOf} services={known} namespace={namespace}/>
                            {ingress.tls.length ? <div className={s.inner}><h4>{t.editor.tlsOthers}</h4><IngressTls {...of} namespace={namespace}/></div> : null}
                            <IngressRedirect {...of} ways={ways}/>
                        </Group>
                    )
                })}
            </div>
        </div>
    )
}
