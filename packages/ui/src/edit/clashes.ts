import type {KubeObject} from 'shared/health'
import {hasHosts, isRouteKind, type RawMatch} from './routes.ts'

export interface Clash {
    /**
     * The host and the path, empty when it is every host
     */
    address: string
    /**
     * Who has it: <namespace> / <name>
     */
    by: string
}

interface Rule {
    host?: string
    http?: { paths?: { path?: string }[] }
}

const kindOf = ({kind, spec}: KubeObject): string => kind ?? (spec?.parentRefs ? 'HTTPRoute' : 'Ingress')

/**
 * Those of a route. One that only redirects stands beside the one that answers at the same address
 */
function addressesOfRoute(route: KubeObject): string[] {
    const {metadata, spec} = route
    const kind: string = kindOf(route)
    //The port is all it has
    if (isRouteKind(kind) && !hasHosts(kind)) return ((spec?.parentRefs ?? []) as { name: string, namespace?: string, sectionName?: string, port?: number }[]).map(({name, namespace = metadata.namespace, sectionName, port}) => `${namespace}/${name}:${sectionName ?? port ?? ''}/${kind.slice(0, 3)}`)
    const hosts: string[] = spec?.hostnames?.length ? spec.hostnames : ['']
    //Told apart from the others by the port: plain HTTP for the same host stands beside it
    if (kind === 'TLSRoute') return hosts.map((host: string) => `${host}/TLS`)
    const paths: string[] = ((spec?.rules ?? []) as { matches?: RawMatch[], backendRefs?: object[] }[]).filter(({backendRefs}) => backendRefs?.length)
        //One for a certain header or method has its own requests
        .flatMap(({matches}) => matches?.length ? matches.filter(({headers, method, queryParams}) => !headers?.length && typeof method !== 'string' && !queryParams?.length).map(({path, method}) => typeof method === 'object' ? `/${method.service ?? '*'}${method.method ? `/${method.method}` : ''}` : path?.value ?? '/') : ['/'])
    return hosts.flatMap((host: string) => paths.map((path: string) => `${host}${path === '/' ? '' : path}`))
}

const addressesOf = (object: KubeObject): string[] => kindOf(object) === 'Ingress' ? addressesOfIngress(object) : addressesOfRoute(object)

const addressesOfIngress = ({spec}: KubeObject): string[] => ((spec?.rules ?? []) as Rule[]).flatMap(({host = '', http}: Rule) => (http?.paths ?? []).map(({path}) => `${host}${path === '/' || !path ? '' : path}`))

/**
 * The addresses of some Ingresses and routes that others have already. Those of the same name in the same namespace are the same
 * @param objects of any kind: only these are looked at
 */
export function clashesOf(objects: readonly KubeObject[], all: readonly KubeObject[]): Clash[] {
    const found: Map<string, Clash> = new Map()
    for (const object of objects) {
        if (object.kind !== 'Ingress' && !isRouteKind(object.kind)) continue
        const mine: ReadonlySet<string> = new Set(addressesOf(object))
        for (const other of all) {
            if (other.metadata.name === object.metadata.name && other.metadata.namespace === object.metadata.namespace && kindOf(other) === kindOf(object)) continue
            for (const address of addressesOf(other)) {
                const by: string = `${other.metadata.namespace} / ${other.metadata.name}`
                if (mine.has(address)) found.set(`${address}|${by}`, {address, by})
            }
        }
    }
    return [...found.values()]
}
