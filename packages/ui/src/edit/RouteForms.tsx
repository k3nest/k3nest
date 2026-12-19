'use client'

import {useState} from 'react'
import {allowsFrom, gatewayView, isOpen, takesHost, takesKind, type KubeObject, type ListenerView} from 'shared/health'
import {useKindRight} from '../change/rights'
import {KINDS} from '../data/kinds'
import {useWords} from '../i18n'
import {Link} from '../lib/Link'
import {isOfTraefik, useDoors, useGatewayClasses, useGateways} from '../network/asking'
import {HostWindow, securePortOf} from '../network/HostWindow'
import {Check} from '../parts/Check'
import {Choice} from '../parts/Choice'
import {Combo} from '../parts/Combo'
import {Select} from '../parts/Select'
import {HOST, text} from './objects'
import {Add, Cell, Drop, Pick, Table, Wrong} from './parts'
import {gateOf, redirectingOf, securedOf, type Gate, type Redirecting, type Ways} from './secure'
import {CALL_TYPES, hasMatches, hostsOf, idOfGateway, isNear, newMatch, newRedirect, newRouteRule, PATH_TYPES, REDIRECT_CODES, SCHEMES, type BackendEntry, type MatchEntry, type RedirectEntry, type RouteEntry, type RouteRuleEntry} from './routes'
import s from './EditPage.module.css'

/*
 * The fields of a route: of an HTTPRoute beside the workload it leads to, and of every kind on its own page
 */

interface Of {
    entry: RouteEntry
    put: (next: Partial<RouteEntry>) => void
    wrong: (field: string) => string | undefined
}

export function RouteGateway({entry: {gateway, kind}, put, wrong, namespace}: Of & { namespace: string }) {
    const {t} = useWords()
    const gateways: readonly KubeObject[] | undefined = useGateways()
    const classes: readonly KubeObject[] | undefined = useGatewayClasses()
    const known: string[] = (gateways ?? []).map(idOfGateway)
    const one: KubeObject | undefined = gateways?.find((each: KubeObject) => idOfGateway(each) === gateway)
    //Kubernetes takes a route for a Gateway that is not there, or that nobody looks after, without a word
    const lost: boolean = !!gateways && (gateway ? !one || !isOpen(one, classes) : !known.length)
    const without: boolean = !!one && takesKind(one, kind, classes) === false
    const refuses: boolean = !!one && allowsFrom(one, namespace, kind) === false
    return <Select label={t.route.gateway} value={gateway} onChange={(next: string) => put({gateway: next, listener: ''})} wrong={wrong('gateway')}
        note={without && !lost ? <span className={s.untaken}>{t.route.gatewayWithout(t.route.kinds[kind])} <Link href="/network/?part=gateways">{t.network.open}</Link></span> : refuses && !lost ? <span className={s.untaken}>{t.route.gatewayRefuses}</span> : lost ? <span className={s.untaken}>{known.length ? t.route.gatewayLost : t.route.noGateway} <Link href="/network/?part=gateways">{t.network.open}</Link></span> : undefined}
        options={[...new Set([...known, ...gateway ? [gateway] : []])].map((id: string) => ({id, text: id.split('/')[1], note: id.split('/')[0]}))}/>
}

/**
 * The listener of a route that has no host: the port is all there is to tell it by
 */
export function RouteListener({entry: {gateway, kind, listener}, put, wrong}: Of) {
    const {t} = useWords()
    const classes: readonly KubeObject[] | undefined = useGatewayClasses()
    const one: KubeObject | undefined = useGateways()?.find((each: KubeObject) => idOfGateway(each) === gateway)
    const doors = useDoors(kind === 'UDPRoute' ? 'UDP' : 'TCP')
    const all: ListenerView[] = one ? gatewayView(one, classes).listeners.filter(({kinds}: ListenerView) => kinds.includes(kind)) : []
    const ours: boolean = !!one && isOfTraefik(one, classes)
    return <Select label={t.route.listener} value={listener} onChange={(next: string) => put({listener: next})} disabled={!all.length && !listener} wrong={wrong('listener')}
        options={[...all.map(({name, port}: ListenerView) => ({id: name, text: String((ours ? doors.find(({inner}) => inner === port)?.outer : undefined) ?? port), note: name})), ...listener && !all.some(({name}: ListenerView) => name === listener) ? [{id: listener, text: listener}] : []]}/>
}

/**
 * The hosts of a route. Which of them are reached over TLS is a matter of the Gateway: see RouteHttps for HTTPS
 */
export function RouteHosts({entry: {gateway, kind, hosts}, put, wrong}: Of) {
    const {t, format} = useWords()
    const gateways: readonly KubeObject[] | undefined = useGateways()
    const one: KubeObject | undefined = gateways?.find((each: KubeObject) => idOfGateway(each) === gateway)
    const encrypted: boolean = kind === 'TLSRoute'
    //Those the Gateway has, for a route of this kind
    const known: string[] = one ? gatewayView(one).listeners.flatMap(({host, kinds}: ListenerView) => host && kinds.includes(kind) ? [host] : []) : []
    const plain: string[] = one && encrypted ? hostsOf(hosts).filter((host: string) => !takesHost(one, host, kind)) : []
    return (
        <>
            <div className={s.proposed}>
                <span>{t.editor.host}</span>
                <Combo tall label={t.editor.host} value={hosts} options={known} placeholder={encrypted ? undefined : t.editor.anyHost} onChange={(next: string) => put({hosts: next})} wrong={!!wrong('hosts')}/>
                {wrong('hosts') ? <Wrong>{wrong('hosts')}</Wrong> : <small>{hostsOf(hosts).some((host: string) => host.startsWith('*.')) ? t.route.wildNote : t.route.hostsNote}</small>}
            </div>
            {plain.length && !wrong('hosts') ? <p className={s.note} role="status">{t.route.noTls(format.list(plain))}</p> : null}
        </>
    )
}

/**
 * Whether the hosts of a route are reached over HTTPS, as in Kuboard v3. The certificate is one of the Gateway, which may have it already:
 * switched on, the window of the page Gateways adds it there at once, and switched off it stays, as other routes may use it. And whether
 * requests over HTTP are sent on to HTTPS
 */
export function RouteHttps({entry, put, namespace, ways}: Omit<Of, 'wrong'> & { namespace: string, ways: Ways }) {
    const {t, format} = useWords()
    const {kind, gateway, hosts} = entry
    const gate: Gate | undefined = gateOf(ways.gates, gateway)
    const classes: readonly KubeObject[] | undefined = useGatewayClasses()
    const doors = useDoors()
    const may: boolean = useKindRight(KINDS.gateways, gate?.gateway.metadata.namespace, 'update')
    const [adding, setAdding] = useState<string>()
    if (!gate || kind !== 'HTTPRoute' && kind !== 'GRPCRoute') return null
    const valid: boolean = hostsOf(hosts).every((host: string) => HOST.test(host))
    const {missing, plain} = securedOf(hosts, gate)
    const secure: boolean = !missing.length
    const port: number | undefined = securePortOf(gate.gateway, classes, doors)
    const named = (hosts: string[]): string => format.list(hosts.map((host: string) => host || t.network.allHosts))
    const now: Redirecting = redirectingOf(entry, ways.gates)!
    return (
        <>
            <Check label="HTTPS" value={secure} disabled={secure || !valid || !may || !port} note={secure ? t.route.httpsThere : !valid ? undefined : may && port ? t.route.httpsAdd(named(missing.slice(0, 1))) : t.route.httpsMissing(named(missing))} onChange={() => setAdding(missing[0])}/>
            {kind === 'HTTPRoute' && secure && plain !== undefined ? <Check label={t.route.redirect} value={now.on} disabled={!now.can} note={!now.can ? t.route.redirectApart : now.on ? t.route.redirectOn : t.route.redirectOff} onChange={(redirect: boolean) => put({redirect})}/> : null}
            {adding === undefined ? null : <HostWindow gateway={gate.gateway} port={port!} tls={false} host={adding} space={namespace} onClose={() => setAdding(undefined)}/>}
        </>
    )
}

/**
 * The redirects that browsers remember
 */
const LASTING: ReadonlySet<string> = new Set(['301', '308'])

/**
 * Where a rule sends to
 */
function Redirect({entry, said: [host, port], put}: { entry: RedirectEntry, said: (string | undefined)[], put: (next: Partial<RedirectEntry>) => void }) {
    const {t} = useWords()
    const {problem} = t.editor
    //What is there and is none of the usual ones stays, and can be seen
    const schemes: readonly string[] = entry.origin && !entry.origin.scheme ? ['', ...SCHEMES] : SCHEMES
    const codes: readonly string[] = REDIRECT_CODES.includes(text(entry.origin?.statusCode ?? 302)) ? REDIRECT_CODES : [...REDIRECT_CODES, text(entry.origin?.statusCode)]
    return (
        <>
            <Table>
                <div className={s.redirect}>
                    <Pick label={t.editor.protocol} value={entry.scheme} options={schemes.map((id: string) => ({id, text: id ? id.toUpperCase() : t.route.sameScheme}))} onChange={(scheme: string) => put({scheme})}/>
                    <Cell label={t.route.target} value={entry.host} wrong={!!host} onChange={(next: string) => put({host: next})}/>
                    <Cell label={t.edit.port} numeric value={entry.port} placeholder={t.route.usualPort} wrong={!!port} onChange={(next: string) => put({port: next})}/>
                    <Pick label={t.route.lasting} value={entry.status} options={codes.map((id: string) => ({id, text: t.route.lastingOf[id] ?? id}))} onChange={(status: string) => put({status})}/>
                    <Wrong>{host ?? (port === problem.port ? t.network.portWrong.port : port)}</Wrong>
                </div>
            </Table>
            <p className={s.note}>{entry.origin?.path ? t.route.sendNoteQuery : t.route.sendNote}</p>
            {LASTING.has(entry.status) ? <p className={s.note}>{t.route.sendNoteLasting}</p> : null}
        </>
    )
}

/**
 * @param services the names to choose from
 * @param usual the Service that is meant when none is named
 * @param first what a new rule leads to
 * @param redirects whether a rule may send to another address: not beside a workload, as it would lead to that no more
 */
export function RouteRules({entry, put, wrong, namespace, services, usual = '', first, portsOf, redirects}: Of & { namespace: string, services: readonly string[], usual?: string, first: () => { service: string, port: string }, portsOf: (service: string) => string[], redirects?: boolean }) {
    const {t} = useWords()
    const {kind, rules} = entry
    const {problem} = t.editor
    //The others only pass on what comes in: one rule, and nothing to match
    const looks: boolean = hasMatches(kind)
    const putRule = (r: number, next: Partial<RouteRuleEntry>): void => put({rules: rules.with(r, {...rules[r], ...next})})
    const add = (): BackendEntry => ({...first(), weight: ''})
    return (
        <>
            {rules.map(({matches, backends, redirect, origin}: RouteRuleEntry, r: number) => (
                <div key={r} className={s.inner}>
                    {looks ? <div className={s.ruleHead}><h4>{t.route.rule(r + 1)}</h4>{rules.length > 1 ? <Drop label={t.route.dropRule(r + 1)} onPress={() => put({rules: rules.toSpliced(r, 1)})}/> : null}</div> : null}
                    {looks ? <Table>{matches.map((match: MatchEntry, m: number) => {
                        const set = (next: Partial<MatchEntry>): void => putRule(r, {matches: matches.with(m, {...match, ...next})})
                        const said: string | undefined = wrong(`match.${r}.${m}`)
                        return (
                            <div key={m} className={s.match} data-alone={matches.length < 2 || undefined} data-call={!!match.call || undefined}>
                                {match.call ? <>
                                    <Cell label={t.route.service} value={match.call.service} placeholder={t.route.anyService} wrong={!!said} onChange={(service: string) => set({call: {...match.call!, service}})}/>
                                    <Cell label={t.route.method} value={match.call.method} placeholder={t.route.anyMethod} wrong={!!said} onChange={(method: string) => set({call: {...match.call!, method}})}/>
                                </> : <Cell label={t.editor.route} value={match.path} wrong={!!said} onChange={(path: string) => set({path})}/>}
                                <Pick label={t.editor.match} value={match.type} options={(match.call ? CALL_TYPES : PATH_TYPES).map((id: string) => ({id, text: t.route.matchOf[id]}))} onChange={(type: string) => set({type})}/>
                                {matches.length > 1 ? <Drop label={t.editor.drop} onPress={() => putRule(r, {matches: matches.toSpliced(m, 1)})}/> : null}
                                <Wrong>{said}</Wrong>
                            </div>
                        )
                    })}</Table> : null}
                    {looks ? <Add onPress={() => putRule(r, {matches: [...matches, newMatch(kind)]})}>{kind === 'GRPCRoute' ? t.route.addCall : t.editor.addPath}</Add> : null}
                    {kind === 'HTTPRoute' && (redirects || redirect) ? <div><Choice<'pass' | 'redirect'> label={t.route.does} value={redirect ? 'redirect' : 'pass'} options={[{id: 'pass', text: t.route.passOn}, {id: 'redirect', text: t.route.sendTo}]}
                        onChange={(next: 'pass' | 'redirect') => putRule(r, next === 'redirect' ? {redirect: newRedirect()} : {redirect: undefined, backends: backends.length ? backends : [add()]})}/></div> : null}
                    {redirect ? <Redirect entry={redirect} said={[wrong(`to.${r}`), wrong(`toPort.${r}`)]} put={(next: Partial<RedirectEntry>) => putRule(r, {redirect: {...redirect, ...next}})}/> : <><Table>{backends.map((backend: BackendEntry, b: number) => {
                        const set = (next: Partial<BackendEntry>): void => putRule(r, {backends: backends.with(b, {...backend, ...next})})
                        const [service, port, weight]: (string | undefined)[] = ['back', 'port', 'weight'].map((field: string) => wrong(`${field}.${r}.${b}`))
                        const shared: boolean = backends.length > 1
                        //Only a filter that may answer by itself leaves a rule without any
                        const alone: boolean = !shared && (!origin?.filters?.length || origin.filters.some(({type}) => type === 'RequestRedirect'))
                        if (!isNear(backend.origin, namespace)) return <p key={b} className={s.note}><code>{backend.origin!.namespace ? `${backend.origin!.namespace}/` : ''}{backend.service}</code> {t.route.otherBackend}</p>
                        return (
                            <div key={b} className={s.backend} data-shared={shared || undefined} data-alone={alone || undefined}>
                                <Cell label={t.editor.services} value={backend.service} placeholder={usual || t.editor.services} options={services} wrong={!!service} onChange={(next: string) => set({service: next})}/>
                                <Cell label={t.editor.port} value={backend.port} options={portsOf(backend.service.trim() || usual).filter((port: string) => /^\d+$/.test(port))} wrong={!!port} onChange={(next: string) => set({port: next})}/>
                                {shared ? <Cell label={t.route.weight} numeric value={backend.weight} placeholder="1" wrong={!!weight} onChange={(next: string) => set({weight: next})}/> : null}
                                {!alone ? <Drop label={t.editor.drop} onPress={() => putRule(r, {backends: backends.toSpliced(b, 1)})}/> : null}
                                <Wrong>{service ?? (port === problem.port ? t.network.portWrong.port : port) ?? weight}</Wrong>
                            </div>
                        )
                    })}</Table>
                    <Wrong>{wrong(`rule.${r}`)}</Wrong>
                    <Add onPress={() => putRule(r, {backends: [...backends, add()]})}>{t.route.addBackend}</Add>
                    {backends.length > 1 ? <p className={s.note}>{t.route.weightNote}</p> : null}</>}
                </div>
            ))}
            <Wrong>{wrong('rules')}</Wrong>
            {looks ? <div className={s.inner}><Add onPress={() => {
                const {service, port} = first()
                put({rules: [...rules, newRouteRule(service, port, kind)]})
            }}>{t.route.addRule}</Add></div> : null}
        </>
    )
}
