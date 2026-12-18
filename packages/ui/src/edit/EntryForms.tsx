'use client'

import {Plus} from 'lucide-react'
import type {KubeObject} from 'shared/health'
import {useKindRight} from '../change/rights'
import {KINDS} from '../data/kinds'
import {useWords} from '../i18n'
import {keeping} from '../keep/keeping'
import {Link} from '../lib/Link'
import {useIngressClasses} from '../network/asking'
import {isUntaken} from '../network/ports'
import {Check} from '../parts/Check'
import {Field} from '../parts/Field'
import {Push} from '../parts/Push'
import {Select} from '../parts/Select'
import {emptyPort, isCovered, type IngressEntry, type PathEntry, type RuleEntry, type ServiceEntry, type ServicePort, type TlsEntry} from './entries'
import {ingressRedirectingOf, type IngressRedirecting, type Ways} from './secure'
import {Add, Cell, Drop, Pick, Table, useNames, Wrong} from './parts'
import s from './EditPage.module.css'

/*
 * The fields of a Service and of an Ingress: beside the workload they lead to, and on their own pages
 */

interface Of<T> {
    entry: T
    put: (next: Partial<T>) => void
    /**
     * What is said of a field of it
     */
    wrong: (field: string) => string | undefined
}

/**
 * To Kubernetes a Service without an address of its own is one of the type ClusterIP whose address is None. To people it is another type
 */
const HEADLESS: string = 'Headless'

const TYPES: readonly string[] = ['ClusterIP', HEADLESS, 'NodePort', 'LoadBalancer']

export const isOutside = ({type}: ServiceEntry): boolean => type === 'NodePort' || type === 'LoadBalancer'

export function ServiceType({entry: {type, headless, origin}, put}: Omit<Of<ServiceEntry>, 'wrong'>) {
    const {t} = useWords()
    const now: string = headless ? HEADLESS : type
    //Whether it has an address is settled when it is made
    const all: readonly string[] = !origin ? TYPES : headless ? [HEADLESS] : TYPES.filter((id: string) => id !== HEADLESS)
    return <Select label={t.editor.serviceKind} value={now} disabled={!!origin && headless} note={headless ? origin ? t.editor.fixed : t.editor.headlessNote : undefined} options={[...all, ...all.includes(now) ? [] : [now]].map((id: string) => ({id, text: t.editor.serviceOf[id] ?? id}))}
        onChange={(next: string) => put(next === HEADLESS ? {type: 'ClusterIP', headless: true} : {type: next, headless: false})}/>
}

/**
 * @param targets the ports the containers listen on, by name and by number
 */
export function ServicePorts({entry, put, wrong, targets}: Of<ServiceEntry> & { targets: readonly string[] }) {
    const {t} = useWords()
    const {ports} = entry
    const outside: boolean = isOutside(entry)
    return (
        <>
            <Table>{ports.map((port: ServicePort, i: number) => {
                const set = (next: Partial<ServicePort>): void => put({ports: ports.with(i, {...port, ...next})})
                const said: string | undefined = wrong(`port.${i}`)
                const {problem} = t.editor
                //Which of the fields it is about
                const at: string | undefined = !said ? undefined : said === problem.nodePort ? 'nodePort' : said === problem.port && /^\d+$/.test(port.port.trim()) ? 'target' : said === problem.required && port.port.trim() ? 'name' : 'port'
                return (
                    <div key={i} className={s.servicePort} data-outside={outside || undefined}>
                        <Cell label={t.editor.portName} value={port.name} wrong={at === 'name'} onChange={(name: string) => set({name})}/>
                        <Pick label={t.editor.protocol} value={port.protocol} options={['TCP', 'UDP', 'SCTP'].map((id: string) => ({id, text: id}))} onChange={(protocol: string) => set({protocol})}/>
                        <Cell label={t.editor.port} numeric value={port.port} wrong={at === 'port'} onChange={(next: string) => set({port: next})}/>
                        <Cell label={t.editor.target} value={port.target} options={targets} wrong={at === 'target'} onChange={(target: string) => set({target})}/>
                        {outside ? <Cell label={t.editor.nodePort} placeholder={t.editor.automatic} numeric value={port.nodePort} wrong={at === 'nodePort'} onChange={(nodePort: string) => set({nodePort})}/> : null}
                        <Drop label={t.edit.dropPort} onPress={() => put({ports: ports.toSpliced(i, 1)})}/>
                        <Wrong>{said}</Wrong>
                    </div>
                )
            })}</Table>
            {ports.length ? null : <Wrong>{wrong('port.0')}</Wrong>}
            <Add onPress={() => put({ports: [...ports, emptyPort()]})}>{t.editor.addPort}</Add>
        </>
    )
}

export function ServiceWays({entry: {sticky}, put}: Omit<Of<ServiceEntry>, 'wrong'>) {
    const {t} = useWords()
    return <Check label={t.editor.sticky} note={t.editor.stickyNote} value={sticky} onChange={(next: boolean) => put({sticky: next})}/>
}

export function IngressClass({entry: {className}, put}: Omit<Of<IngressEntry>, 'wrong'>) {
    const {t} = useWords()
    const classes: readonly KubeObject[] | undefined = useIngressClasses()
    const names: string[] = (classes ?? []).map(({metadata}: KubeObject) => metadata.name)
    //Kubernetes makes it all the same, and says nothing
    const untaken: boolean = isUntaken(classes, className)
    return <Select label={t.editor.className} value={className} onChange={(next: string) => put({className: next})} note={untaken ? <span className={s.untaken}>{names.length ? t.network.untaken : t.network.untakenNone} <Link href="/network/">{t.network.open}</Link></span> : undefined}
        options={[{id: '', text: t.editor.byDefault}, ...[...new Set([...names, ...className ? [className] : []])].map((id: string) => ({id, text: id}))]}/>
}

/**
 * The ports of a Service that is known, as an Ingress can name them
 */
export const portsOfService = (services: readonly KubeObject[], name: string): string[] =>
    ((services.find(({metadata}: KubeObject) => metadata.name === name.trim())?.spec?.ports ?? []) as { name?: string, port?: number }[]).flatMap(({name: called, port}) => [String(port ?? ''), called ?? '']).filter(Boolean)

/**
 * @param services the names to choose from
 * @param usual the Service that is meant when none is named
 * @param first a new path
 */
export function IngressRules({entry, put, wrong, services, usual = '', first, portsOf, namespace}: Of<IngressEntry> & { services: readonly string[], usual?: string, first: () => PathEntry, portsOf: (service: string) => string[], namespace: string }) {
    const {t} = useWords()
    const {rules, tls} = entry
    const putRule = (r: number, next: Partial<RuleEntry>): void => put({rules: rules.with(r, {...rules[r], ...next})})
    const secrets: string[] = useNames(KINDS.secrets, namespace, 'type=kubernetes.io/tls')
    const makes: boolean = useKindRight(KINDS.secrets, namespace, 'create')
    //Most hosts of one Ingress have one certificate, for all of them
    const usualSecret: string = rules.findLast(({secret}: RuleEntry) => secret)?.secret ?? ''
    return (
        <>
            {rules.map((rule: RuleEntry, r: number) => (
                <div key={r} className={s.inner}>
                    <div className={s.row}><Field label={t.editor.host} code value={rule.host} placeholder={t.editor.anyHost} onChange={(host: string) => putRule(r, {host})} wrong={wrong(`host.${r}`)}/>{rules.length > 1 ? <Drop label={t.editor.dropHost} onPress={() => put({rules: rules.toSpliced(r, 1)})}/> : null}</div>
                    <div className={s.secured}>
                        {rule.secret === undefined && isCovered(rule.host, tls) ? <Check label="HTTPS" value disabled note={t.editor.covered} onChange={() => undefined}/> : <Check label="HTTPS" value={rule.secret !== undefined} onChange={(on: boolean) => putRule(r, {secret: on ? usualSecret : undefined})}/>}
                        {rule.secret === undefined ? null : <Pick label={t.editor.tlsSecret} value={rule.secret} placeholder={t.network.chooseCertificate} wrong={wrong(`secret.${r}`)} onChange={(secret: string) => putRule(r, {secret})} options={[...new Set([...secrets, ...rule.secret ? [rule.secret] : []])].map((id: string) => ({id, text: id}))}/>}
                        {rule.secret === undefined || !makes ? null : <Push small look="quiet" icon={Plus} onPress={() => keeping.set({kind: 'Secret', namespace, form: 'tls', onMade: (secret: string) => put({rules: rules.with(r, {...rules[r], secret})})})}>{t.network.newCertificate}</Push>}
                    </div>
                    {rule.secret !== undefined && secrets.length === 0 && !rule.secret ? <p className={s.note}>{makes ? t.network.noCertificatesMake : t.network.noCertificates}</p> : null}
                    <Table>{rule.paths.map((path: PathEntry, p: number) => {
                        const set = (next: Partial<PathEntry>): void => putRule(r, {paths: rule.paths.with(p, {...path, ...next})})
                        const said: string | undefined = wrong(`path.${r}.${p}`)
                        const {problem} = t.editor
                        const at: string | undefined = !said ? undefined : said === problem.port ? 'port' : said === problem.unknownService || said === problem.required ? 'service' : 'path'
                        if (path.origin?.backend?.resource) return <p key={p} className={s.note}><code>{path.path}</code> {t.editor.otherBackend}</p>
                        return (
                            <div key={p} className={s.path}>
                                <Cell label={t.editor.route} value={path.path} wrong={at === 'path'} onChange={(next: string) => set({path: next})}/>
                                <Pick label={t.editor.match} value={path.type} options={Object.entries(t.editor.matchOf).map(([id, text]) => ({id, text}))} onChange={(type: string) => set({type})}/>
                                <Cell label={t.editor.services} value={path.service} placeholder={usual || t.editor.services} options={services} wrong={at === 'service'} onChange={(service: string) => set({service})}/>
                                <Cell label={t.editor.port} value={path.port} options={portsOf(path.service.trim() || usual)} wrong={at === 'port'} onChange={(port: string) => set({port})}/>
                                <Drop label={t.editor.drop} onPress={() => putRule(r, {paths: rule.paths.toSpliced(p, 1)})}/>
                                <Wrong>{said}</Wrong>
                            </div>
                        )
                    })}</Table>
                    <Add onPress={() => putRule(r, {paths: [...rule.paths, first()]})}>{t.editor.addPath}</Add>
                </div>
            ))}
            <Wrong>{wrong('rules')}</Wrong>
            <Add onPress={() => put({rules: [...rules, {host: '', paths: [first()]}]})}>{t.editor.addHost}</Add>
        </>
    )
}

/**
 * The certificates that are not for the host of one rule, such as one for all hosts of a domain. Kubernetes has them in one list
 */
export function IngressTls({entry: {tls}, put, namespace}: Omit<Of<IngressEntry>, 'wrong'> & { namespace: string }) {
    const {t} = useWords()
    const secrets: string[] = useNames(KINDS.secrets, namespace, 'type=kubernetes.io/tls')
    return (
        <>
            <Table>{tls.map((each: TlsEntry, i: number) => (
                <div key={i} className={s.pair}>
                    <Cell label={t.editor.tlsHosts} value={each.hosts} onChange={(hosts: string) => put({tls: tls.with(i, {...each, hosts})})}/>
                    <Cell label={t.editor.tlsSecret} value={each.secret} options={secrets} onChange={(secret: string) => put({tls: tls.with(i, {...each, secret})})}/>
                    <Drop label={t.editor.dropRow(i + 1)} onPress={() => put({tls: tls.toSpliced(i, 1)})}/>
                </div>
            ))}</Table>
        </>
    )
}

/**
 * Whether requests over HTTP are sent on to HTTPS. That is a matter of the whole Ingress, and of its controller
 */
export function IngressRedirect({entry, put, ways}: Omit<Of<IngressEntry>, 'wrong'> & { ways: Ways }) {
    const {t} = useWords()
    const now: IngressRedirecting = ingressRedirectingOf(entry, ways)
    //Nothing to say while it has no HTTPS, or nothing is known yet
    if (!entry.rules.some(({secret}: RuleEntry) => secret !== undefined) && !entry.tls.length || !now.can && !now.why) return null
    return <Check label={t.route.redirect} value={now.on} disabled={!now.can} note={now.why ? t.editor.redirectWhy[now.why] : now.on ? t.route.redirectOn : t.route.redirectOff} onChange={(redirect: boolean) => put({redirect})}/>
}
