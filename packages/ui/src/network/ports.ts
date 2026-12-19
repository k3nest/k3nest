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
    /**
     * NodePort: the number Kubernetes opens on every node. A LoadBalancer has such numbers too, beside its own ports
     */
    type: 'LoadBalancer' | 'NodePort'
    /**
     * Those of the nodes that answer there. Of a NodePort that is every node, and there are none here
     */
    addresses: string[]
}

interface ServicePort {
    port: number
    nodePort?: number
    protocol?: string
}

/**
 * Whether a Service has not got its port: another one may have it
 */
export const waits = ({type, addresses}: OpenPort): boolean => type === 'LoadBalancer' && !addresses.length

/**
 * Who has which port of the nodes. Only one Service can have a port: the others wait, and have no address
 */
export function portsOf(services: readonly KubeObject[]): OpenPort[] {
    return services.filter(({spec}: KubeObject) => spec?.type === 'LoadBalancer' || spec?.type === 'NodePort').flatMap(({metadata, spec, status}: KubeObject): OpenPort[] => {
        const of = {namespace: metadata.namespace ?? '', service: metadata.name}
        const addresses: string[] = (status?.loadBalancer?.ingress ?? []).map(({ip, hostname}: { ip?: string, hostname?: string }) => ip ?? hostname ?? '').filter(Boolean)
        return ((spec.ports ?? []) as ServicePort[]).flatMap(({port, nodePort, protocol = 'TCP'}: ServicePort): OpenPort[] => [
            ...spec.type === 'LoadBalancer' ? [{...of, port, protocol, type: 'LoadBalancer' as const, addresses}] : [],
            ...nodePort ? [{...of, port: nodePort, protocol, type: 'NodePort' as const, addresses: []}] : []
        ])
    }).sort((one: OpenPort, other: OpenPort) => one.port - other.port || Number(waits(one)) - Number(waits(other)) || one.service.localeCompare(other.service))
}
