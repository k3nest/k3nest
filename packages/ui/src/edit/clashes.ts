import type {KubeObject} from 'shared/health'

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

/**
 * Those of a route. One that only redirects stands beside the one that answers at the same address
 */
const addressesOfRoute = ({spec}: KubeObject): string[] => {
    const hosts: string[] = spec?.hostnames?.length ? spec.hostnames : ['']
    const paths: string[] = ((spec?.rules ?? []) as { matches?: { path?: { value?: string }, headers?: object[], method?: string, queryParams?: object[] }[], backendRefs?: object[] }[]).filter(({backendRefs}) => backendRefs?.length)
        //One for a certain header or method has its own requests
        .flatMap(({matches}) => matches?.length ? matches.filter(({headers, method, queryParams}) => !headers?.length && !method && !queryParams?.length).map(({path}) => path?.value ?? '/') : ['/'])
    return hosts.flatMap((host: string) => paths.map((path: string) => `${host}${path === '/' ? '' : path}`))
}

const addressesOf = (object: KubeObject): string[] => object.spec?.parentRefs ? addressesOfRoute(object) : addressesOfIngress(object)

const addressesOfIngress = ({spec}: KubeObject): string[] => ((spec?.rules ?? []) as Rule[]).flatMap(({host = '', http}: Rule) => (http?.paths ?? []).map(({path}) => `${host}${path === '/' || !path ? '' : path}`))

/**
 * The addresses of some Ingresses and HTTPRoutes that others have already. Those of the same name in the same namespace are the same
 * @param objects of any kind: only these two are looked at
 */
export function clashesOf(objects: readonly KubeObject[], all: readonly KubeObject[]): Clash[] {
    const found: Map<string, Clash> = new Map()
    for (const object of objects) {
        if (object.kind !== 'Ingress' && object.kind !== 'HTTPRoute') continue
        const mine: ReadonlySet<string> = new Set(addressesOf(object))
        for (const other of all) {
            if (other.metadata.name === object.metadata.name && other.metadata.namespace === object.metadata.namespace && !!other.spec?.parentRefs === !!object.spec?.parentRefs) continue
            for (const address of addressesOf(other)) {
                const by: string = `${other.metadata.namespace} / ${other.metadata.name}`
                if (mine.has(address)) found.set(`${address}|${by}`, {address, by})
            }
        }
    }
    return [...found.values()]
}
