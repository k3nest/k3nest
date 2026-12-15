import {isDefaultIngressClass, type KubeObject} from 'shared/health'

/**
 * Whether an Ingress of a class would be taken by nobody. Kubernetes makes it all the same, and says nothing
 * @param wanted nothing: the one that is the default
 */
export const isUntaken = (classes: readonly KubeObject[] | undefined, wanted: string): boolean =>
    !!classes && !classes.some((one: KubeObject) => wanted ? one.metadata.name === wanted : isDefaultIngressClass(one))

/**
 * A Service that is open on the nodes, port by port
 */
export interface OpenPort {
    port: number
    protocol: string
    namespace: string
    service: string
    addresses: string[]
}

/**
 * Who has which port of the nodes. Only one Service can have a port: the others wait, and have no address
 */
export function portsOf(services: readonly KubeObject[]): OpenPort[] {
    return services.filter(({spec}: KubeObject) => spec?.type === 'LoadBalancer').flatMap(({metadata, spec, status}: KubeObject): OpenPort[] => (spec.ports ?? []).map(({port, protocol = 'TCP'}: { port: number, protocol?: string }) => ({
        port, protocol, namespace: metadata.namespace ?? '', service: metadata.name, addresses: (status?.loadBalancer?.ingress ?? []).map(({ip, hostname}: { ip?: string, hostname?: string }) => ip ?? hostname ?? '').filter(Boolean)
    }))).sort((one: OpenPort, other: OpenPort) => one.port - other.port || Number(!one.addresses.length) - Number(!other.addresses.length) || one.service.localeCompare(other.service))
}
