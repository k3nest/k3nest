import {redirectsFor, routesThrough, type KubeObject, type WorkloadKind} from 'shared/health'
import type {RawBackend} from '../edit/routes.ts'
import {selects} from '../edit/objects.ts'

/**
 * What a route leads to in the end. workload: it runs the application. service: there is one, but none of the workloads is behind it, such
 * as with the pods of an operator. missing: the route names a Service that is not there. other: it is no Service
 */
export type Target = { namespace?: string, name: string } & ({ what: 'workload', kind: WorkloadKind } | { what: 'service' | 'missing' | 'other' })

/**
 * A route that uses a host of a Gateway, and where it leads
 */
export interface Lead {
    route: KubeObject
    /**
     * Its hosts, where they say more than the one of the Gateway
     */
    hosts: string[]
    targets: Target[]
    /**
     * It sends requests over HTTP on to HTTPS, for another route
     */
    redirect?: true
}

/**
 * @param services of all namespaces, as the workloads; undefined while they are not known
 * @param workloads with their kind
 */
export function leadsOf(gateway: KubeObject, {name, host}: { name: string, host?: string }, routes: readonly KubeObject[], services: readonly KubeObject[] | undefined, workloads: readonly KubeObject[]): Lead[] {
    return routesThrough(gateway, name, routes).map((route: KubeObject): Lead => {
        const {metadata: {namespace = ''}, spec} = route
        const backends: RawBackend[] = ((spec?.rules ?? []) as { backendRefs?: RawBackend[] }[]).flatMap(({backendRefs = []}) => backendRefs)
        const targets: Map<string, Target> = new Map()
        for (const backend of services ? backends : []) {
            const at: string = backend.namespace ?? namespace
            if (backend.group || (backend.kind ?? 'Service') !== 'Service') {
                targets.set(`other/${at}/${backend.name}`, {what: 'other', namespace: at, name: backend.name})
                continue
            }
            const service: KubeObject | undefined = services!.find(({metadata}: KubeObject) => metadata.name === backend.name && metadata.namespace === at)
            const behind: KubeObject[] = service ? workloads.filter(({metadata, spec: of}: KubeObject) => metadata.namespace === at && selects(service.spec?.selector, of?.template?.metadata?.labels)) : []
            for (const {kind, metadata} of behind) targets.set(`${kind}/${at}/${metadata.name}`, {what: 'workload', kind: kind as WorkloadKind, namespace: at, name: metadata.name})
            if (!behind.length) targets.set(`${at}/${backend.name}`, {what: service ? 'service' : 'missing', namespace: at, name: backend.name})
        }
        const hosts: string[] = (spec?.hostnames ?? []) as string[]
        return {route, hosts: hosts.length === 1 && hosts[0] === host ? [] : hosts, targets: [...targets.values()], ...redirectsFor(route) ? {redirect: true as const} : {}}
    }).sort((one: Lead, other: Lead) => `${one.route.metadata.namespace}/${one.route.metadata.name}`.localeCompare(`${other.route.metadata.namespace}/${other.route.metadata.name}`))
}

/**
 * What stands in the line of a host, to look through and to sort by
 */
export const textOf = ({route: {metadata}, hosts, targets}: Lead): string => [`${metadata.namespace}/${metadata.name}`, ...hosts, ...targets.map(({name}: Target) => name)].join(' ')
