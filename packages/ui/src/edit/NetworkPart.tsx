'use client'

import {Trash2} from 'lucide-react'
import {KINDS} from '../data/kinds'
import {useWords} from '../i18n'
import {Check} from '../parts/Check'
import {Field} from '../parts/Field'
import {IconPush, Push} from '../parts/Push'
import {Select} from '../parts/Select'
import {newKey, type Bundle, type IngressEntry, type PathEntry, type RuleEntry, type ServiceEntry, type ServicePort} from './model'
import {Add, Cell, Drop, Group, Pick, Table, useNames, Wrong, type PartProps} from './parts'
import s from './EditPage.module.css'

const TYPES: readonly string[] = ['ClusterIP', 'NodePort', 'LoadBalancer']

const CLASSES = {group: 'networking.k8s.io', version: 'v1', resource: 'ingressclasses', kind: 'IngressClass', namespaced: false} as const

/**
 * How it is reached: the Services that lead to its pods, and the Ingresses that lead to those
 */
export function NetworkPart({draft, change, wrong, namespace, name, bundle, fresh}: PartProps & { name: string, bundle: Bundle, fresh: boolean }) {
    const {t} = useWords()
    const {services, ingresses, containers} = draft
    const classes: string[] = useNames(CLASSES, undefined)
    const secrets: string[] = useNames(KINDS.secrets, namespace)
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
    const putService = (key: string, next: Partial<ServiceEntry>): void => change({services: services.map((each: ServiceEntry) => each.key === key ? {...each, ...next} : each)})
    const putIngress = (key: string, next: Partial<IngressEntry>): void => change({ingresses: ingresses.map((each: IngressEntry) => each.key === key ? {...each, ...next} : each)})
    const firstPath = (): PathEntry => ({path: '/', type: 'Prefix', service: services[0]?.name ?? '', port: services[0]?.ports[0]?.port ?? ''})
    const addService = (): void => change({services: [...services, {
        key: newKey(), name: taken(bundle.services, services), type: 'ClusterIP', headless: false, sticky: false,
        //What the containers listen on is known already
        ports: ports.length ? ports.map((port) => ({name: port.name.trim() || (ports.length > 1 ? `port-${port.port.trim()}` : ''), protocol: port.protocol, port: port.port.trim(), target: port.name.trim() || port.port.trim(), nodePort: ''})) : [{name: '', protocol: 'TCP', port: '', target: '', nodePort: ''}]
    }]})
    return (
        <div className={s.groups}>
            <div className={s.column}>
                <div className={s.head}><div><h2>{t.editor.services}</h2><p className={s.note}>{t.editor.servicesNote}</p></div><Push onPress={addService}>{t.editor.addService}</Push></div>
                {services.length ? null : <p className={s.empty}>{t.editor.noServices}</p>}
                {services.map((service: ServiceEntry, n: number) => {
                    const {key, type, headless, sticky, origin} = service
                    const outside: boolean = type === 'NodePort' || type === 'LoadBalancer'
                    return (
                        <Group key={key} title={service.name || usual(n) || '—'} aside={<IconPush icon={Trash2} size={16} label={t.editor.dropService(service.name)} onPress={() => change({services: services.filter((each: ServiceEntry) => each.key !== key)})}/>}>
                            <div className={s.two}>
                                <Field label={t.editor.name} code value={service.name} placeholder={usual(n)} isReadOnly={!!origin} onChange={(next: string) => putService(key, {name: next})} wrong={wrong(key, 'name')}/>
                                <Select label={t.editor.serviceKind} value={type} onChange={(next: string) => putService(key, {type: next, ...next === 'ClusterIP' ? {} : {headless: false}})} options={[...TYPES, ...TYPES.includes(type) ? [] : [type]].map((id: string) => ({id, text: t.editor.serviceOf[id] ?? id}))}/>
                            </div>
                            <div className={s.inner}>
                                <h4>{t.edit.port}</h4>
                                <Table>{service.ports.map((port: ServicePort, i: number) => {
                                    const set = (next: Partial<ServicePort>): void => putService(key, {ports: service.ports.with(i, {...port, ...next})})
                                    const said: string | undefined = wrong(key, `port.${i}`)
                                    return (
                                        <div key={i} className={s.servicePort} data-outside={outside || undefined}>
                                            <Cell label={t.editor.portName} value={port.name} onChange={(next: string) => set({name: next})}/>
                                            <Pick label={t.editor.protocol} value={port.protocol} options={['TCP', 'UDP', 'SCTP'].map((id: string) => ({id, text: id}))} onChange={(protocol: string) => set({protocol})}/>
                                            <Cell label={t.editor.port} numeric value={port.port} wrong={!!said} onChange={(next: string) => set({port: next})}/>
                                            <Cell label={t.editor.target} value={port.target} options={ports.flatMap((each) => [each.name.trim(), each.port.trim()]).filter(Boolean)} onChange={(target: string) => set({target})}/>
                                            {outside ? <Cell label={t.editor.nodePort} placeholder={t.editor.automatic} numeric value={port.nodePort} onChange={(nodePort: string) => set({nodePort})}/> : null}
                                            <Drop label={t.edit.dropPort} onPress={() => putService(key, {ports: service.ports.toSpliced(i, 1)})}/>
                                            <Wrong>{said}</Wrong>
                                        </div>
                                    )
                                })}</Table>
                                {service.ports.length ? null : <Wrong>{wrong(key, 'port.0')}</Wrong>}
                                <Add onPress={() => putService(key, {ports: [...service.ports, {name: '', protocol: 'TCP', port: '', target: '', nodePort: ''}]})}>{t.editor.addPort}</Add>
                            </div>
                            {type === 'ClusterIP' && (!origin || headless) ? <Check label={t.editor.headless} note={origin ? t.editor.fixed : t.editor.headlessNote} value={headless} disabled={!!origin} onChange={(next: boolean) => putService(key, {headless: next})}/> : null}
                            <Check label={t.editor.sticky} note={t.editor.stickyNote} value={sticky} onChange={(next: boolean) => putService(key, {sticky: next})}/>
                        </Group>
                    )
                })}
            </div>
            <div className={s.column}>
                <div className={s.head}><div><h2>{t.editor.ingresses}</h2><p className={s.note}>{services.length ? t.editor.ingressesNote : t.editor.needsService}</p></div><Push isDisabled={!services.length} onPress={() => change({ingresses: [...ingresses, {key: newKey(), name: taken(bundle.ingresses, ingresses), className: '', rules: [{host: '', paths: [firstPath()]}], tls: []}]})}>{t.editor.addIngress}</Push></div>
                {ingresses.length ? null : <p className={s.empty}>{t.editor.noIngresses}</p>}
                {ingresses.map((ingress: IngressEntry, n: number) => {
                    const {key, rules, tls, origin, className} = ingress
                    const putRule = (r: number, next: Partial<RuleEntry>): void => putIngress(key, {rules: rules.with(r, {...rules[r], ...next})})
                    return (
                        <Group key={key} title={ingress.name || usual(n) || '—'} aside={<IconPush icon={Trash2} size={16} label={t.editor.dropIngress(ingress.name)} onPress={() => change({ingresses: ingresses.filter((each: IngressEntry) => each.key !== key)})}/>}>
                            <div className={s.two}>
                                <Field label={t.editor.name} code value={ingress.name} placeholder={usual(n)} isReadOnly={!!origin} onChange={(next: string) => putIngress(key, {name: next})} wrong={wrong(key, 'name')}/>
                                <Select label={t.editor.className} value={className} onChange={(next: string) => putIngress(key, {className: next})} options={[{id: '', text: t.editor.byDefault}, ...[...new Set([...classes, ...className ? [className] : []])].map((id: string) => ({id, text: id}))]}/>
                            </div>
                            {rules.map((rule: RuleEntry, r: number) => (
                                <div key={r} className={s.inner}>
                                    <div className={s.row}><Field label={t.editor.host} code value={rule.host} placeholder={t.editor.anyHost} onChange={(host: string) => putRule(r, {host})} wrong={wrong(key, `host.${r}`)}/>{rules.length > 1 ? <Drop label={t.editor.dropHost} onPress={() => putIngress(key, {rules: rules.toSpliced(r, 1)})}/> : null}</div>
                                    <Table>{rule.paths.map((path: PathEntry, p: number) => {
                                        const set = (next: Partial<PathEntry>): void => putRule(r, {paths: rule.paths.with(p, {...path, ...next})})
                                        const said: string | undefined = wrong(key, `path.${r}.${p}`)
                                        if (path.origin?.backend?.resource) return <p key={p} className={s.note}><code>{path.path}</code> {t.editor.otherBackend}</p>
                                        return (
                                            <div key={p} className={s.path}>
                                                <Cell label={t.editor.route} value={path.path} wrong={!!said} onChange={(next: string) => set({path: next})}/>
                                                <Pick label={t.editor.match} value={path.type} options={Object.entries(t.editor.matchOf).map(([id, text]) => ({id, text}))} onChange={(type: string) => set({type})}/>
                                                <Cell label={t.editor.services} value={path.service} placeholder={services[0]?.name || usual(0) || t.editor.services} options={[...new Set([...services.map((each: ServiceEntry, i: number) => each.name || usual(i)), ...bundle.services.map(({metadata}) => metadata.name)])].filter(Boolean)} onChange={(service: string) => set({service})}/>
                                                <Cell label={t.editor.port} value={path.port} onChange={(port: string) => set({port})}/>
                                                <Drop label={t.editor.drop} onPress={() => putRule(r, {paths: rule.paths.toSpliced(p, 1)})}/>
                                                <Wrong>{said}</Wrong>
                                            </div>
                                        )
                                    })}</Table>
                                    <Add onPress={() => putRule(r, {paths: [...rule.paths, firstPath()]})}>{t.editor.addPath}</Add>
                                </div>
                            ))}
                            <Add onPress={() => putIngress(key, {rules: [...rules, {host: '', paths: [firstPath()]}]})}>{t.editor.addHost}</Add>
                            <div className={s.inner}>
                                <h4>{t.editor.tls}</h4>
                                <Table>{tls.map((each, i: number) => (
                                    <div key={i} className={s.pair}>
                                        <Cell label={t.editor.tlsHosts} value={each.hosts} onChange={(hosts: string) => putIngress(key, {tls: tls.with(i, {...each, hosts})})}/>
                                        <Cell label={t.editor.tlsSecret} value={each.secret} options={secrets} onChange={(secret: string) => putIngress(key, {tls: tls.with(i, {...each, secret})})}/>
                                        <Drop label={t.editor.dropRow(i + 1)} onPress={() => putIngress(key, {tls: tls.toSpliced(i, 1)})}/>
                                    </div>
                                ))}</Table>
                                <Add onPress={() => putIngress(key, {tls: [...tls, {hosts: rules.map(({host}: RuleEntry) => host.trim()).filter(Boolean).join(', '), secret: ''}]})}>{t.editor.addTls}</Add>
                            </div>
                        </Group>
                    )
                })}
            </div>
        </div>
    )
}
