'use client'

import {allowsFrom, isOpen, takesSecurely, type KubeObject} from 'shared/health'
import {useWords} from '../i18n'
import {Link} from '../lib/Link'
import {useGatewayClasses, useGateways} from '../network/asking'
import {Field} from '../parts/Field'
import {Select} from '../parts/Select'
import {Add, Cell, Drop, Pick, Table, Wrong} from './parts'
import {hostsOf, idOfGateway, isNear, newRouteRule, PATH_TYPES, type BackendEntry, type MatchEntry, type RouteEntry, type RouteRuleEntry} from './routes'
import s from './EditPage.module.css'

/*
 * The fields of an HTTPRoute: beside the workload it leads to, and on its own page
 */

interface Of {
    entry: RouteEntry
    put: (next: Partial<RouteEntry>) => void
    wrong: (field: string) => string | undefined
}

export function RouteGateway({entry: {gateway}, put, wrong, namespace}: Of & { namespace: string }) {
    const {t} = useWords()
    const gateways: readonly KubeObject[] | undefined = useGateways()
    const classes: readonly KubeObject[] | undefined = useGatewayClasses()
    const known: string[] = (gateways ?? []).map(idOfGateway)
    const one: KubeObject | undefined = gateways?.find((each: KubeObject) => idOfGateway(each) === gateway)
    //Kubernetes takes a route for a Gateway that is not there, or that nobody looks after, without a word
    const lost: boolean = !!gateways && (gateway ? !one || !isOpen(one, classes) : !known.length)
    const refuses: boolean = !!one && allowsFrom(one, namespace) === false
    return <Select label={t.route.gateway} value={gateway} onChange={(next: string) => put({gateway: next})} wrong={wrong('gateway')}
        note={refuses && !lost ? <span className={s.untaken}>{t.route.gatewayRefuses}</span> : lost ? <span className={s.untaken}>{known.length ? t.route.gatewayLost : t.route.noGateway} <Link href="/network/?part=gateways">{t.network.open}</Link></span> : undefined}
        options={[...new Set([...known, ...gateway ? [gateway] : []])].map((id: string) => ({id, text: id.split('/')[1], note: id.split('/')[0]}))}/>
}

/**
 * The hosts of a route, and which of them are reached over HTTPS: the certificate is a matter of the Gateway
 */
export function RouteHosts({entry: {gateway, hosts}, put, wrong}: Of) {
    const {t, format} = useWords()
    const gateways: readonly KubeObject[] | undefined = useGateways()
    const one: KubeObject | undefined = gateways?.find((each: KubeObject) => idOfGateway(each) === gateway)
    const plain: string[] = one ? hostsOf(hosts).filter((host: string) => !takesSecurely(one, host)) : []
    return (
        <>
            <Field label={t.editor.host} code value={hosts} placeholder={t.editor.anyHost} onChange={(next: string) => put({hosts: next})} note={t.route.hostsNote} wrong={wrong('hosts')}/>
            {plain.length && !wrong('hosts') ? <p className={s.note} role="status">{t.route.onlyHttp(format.list(plain))}</p> : null}
        </>
    )
}

/**
 * @param services the names to choose from
 * @param usual the Service that is meant when none is named
 * @param first what a new rule leads to
 */
export function RouteRules({entry, put, wrong, namespace, services, usual = '', first, portsOf}: Of & { namespace: string, services: readonly string[], usual?: string, first: () => { service: string, port: string }, portsOf: (service: string) => string[] }) {
    const {t} = useWords()
    const {rules} = entry
    const {problem} = t.editor
    const putRule = (r: number, next: Partial<RouteRuleEntry>): void => put({rules: rules.with(r, {...rules[r], ...next})})
    const add = (): BackendEntry => ({...first(), weight: ''})
    return (
        <>
            {rules.map(({matches, backends, origin}: RouteRuleEntry, r: number) => (
                <div key={r} className={s.inner}>
                    <div className={s.ruleHead}><h4>{t.route.rule(r + 1)}</h4>{rules.length > 1 ? <Drop label={t.route.dropRule(r + 1)} onPress={() => put({rules: rules.toSpliced(r, 1)})}/> : null}</div>
                    <Table>{matches.map((match: MatchEntry, m: number) => {
                        const set = (next: Partial<MatchEntry>): void => putRule(r, {matches: matches.with(m, {...match, ...next})})
                        const said: string | undefined = wrong(`match.${r}.${m}`)
                        return (
                            <div key={m} className={s.match} data-alone={matches.length < 2 || undefined}>
                                <Cell label={t.editor.route} value={match.path} wrong={!!said} onChange={(path: string) => set({path})}/>
                                <Pick label={t.editor.match} value={match.type} options={PATH_TYPES.map((id: string) => ({id, text: t.route.matchOf[id]}))} onChange={(type: string) => set({type})}/>
                                {matches.length > 1 ? <Drop label={t.editor.drop} onPress={() => putRule(r, {matches: matches.toSpliced(m, 1)})}/> : null}
                                <Wrong>{said}</Wrong>
                            </div>
                        )
                    })}</Table>
                    <Add onPress={() => putRule(r, {matches: [...matches, {path: '/', type: 'PathPrefix'}]})}>{t.editor.addPath}</Add>
                    <Table>{backends.map((backend: BackendEntry, b: number) => {
                        const set = (next: Partial<BackendEntry>): void => putRule(r, {backends: backends.with(b, {...backend, ...next})})
                        const [service, port, weight]: (string | undefined)[] = ['back', 'port', 'weight'].map((field: string) => wrong(`${field}.${r}.${b}`))
                        const shared: boolean = backends.length > 1
                        if (!isNear(backend.origin, namespace)) return <p key={b} className={s.note}><code>{backend.origin!.namespace ? `${backend.origin!.namespace}/` : ''}{backend.service}</code> {t.route.otherBackend}</p>
                        return (
                            <div key={b} className={s.backend} data-shared={shared || undefined} data-alone={!shared && !origin?.filters?.length || undefined}>
                                <Cell label={t.editor.services} value={backend.service} placeholder={usual || t.editor.services} options={services} wrong={!!service} onChange={(next: string) => set({service: next})}/>
                                <Cell label={t.editor.port} value={backend.port} options={portsOf(backend.service.trim() || usual).filter((port: string) => /^\d+$/.test(port))} wrong={!!port} onChange={(next: string) => set({port: next})}/>
                                {shared ? <Cell label={t.route.weight} numeric value={backend.weight} placeholder="1" wrong={!!weight} onChange={(next: string) => set({weight: next})}/> : null}
                                {shared || origin?.filters?.length ? <Drop label={t.editor.drop} onPress={() => putRule(r, {backends: backends.toSpliced(b, 1)})}/> : null}
                                <Wrong>{service ?? (port === problem.port ? t.network.portWrong.port : port) ?? weight}</Wrong>
                            </div>
                        )
                    })}</Table>
                    <Wrong>{wrong(`rule.${r}`)}</Wrong>
                    <Add onPress={() => putRule(r, {backends: [...backends, add()]})}>{t.route.addBackend}</Add>
                    {backends.length > 1 ? <p className={s.note}>{t.route.weightNote}</p> : null}
                </div>
            ))}
            <Wrong>{wrong('rules')}</Wrong>
            <div className={s.inner}><Add onPress={() => {
                const {service, port} = first()
                put({rules: [...rules, newRouteRule(service, port)]})
            }}>{t.route.addRule}</Add></div>
        </>
    )
}
