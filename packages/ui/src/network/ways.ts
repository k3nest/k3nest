import type {NodeView} from 'shared'
import type {KubeObject} from 'shared/health'
import {addressesOf, type NodeAddress} from '../nodes/addresses.ts'

/**
 * How a Service is reached
 */
export interface Ways {
    /**
     * From the pods: by its name, and by its address where it has one
     */
    inside: string[]
    /**
     * From other devices, with the node each address is of
     */
    outside: { address: string, node?: string, host?: true }[]
    /**
     * The virtual machines that have the ports open, but no address anybody outside of the container could use
     */
    closed: string[]
    /**
     * It asks for addresses, and has got none yet
     */
    waiting: boolean
}

/**
 * The machine the container runs on, as this browser reaches it, and its ports that lead to the ports 80 and 443 of the nodes
 */
export interface HostPorts {
    name: string
    http: number
    https: number
}

interface Port {
    port: number
    nodePort?: number
    protocol?: string
}

/**
 * @param nodes those of the cluster, where k3nest has made them
 * @param host undefined where the container leads nowhere: in front of a cluster it did not make
 */
export function waysTo({metadata, spec, status}: KubeObject, nodes: readonly NodeView[], host?: HostPorts): Ways {
    const {type = 'ClusterIP', clusterIP, externalName} = (spec ?? {}) as { type?: string, clusterIP?: string, externalName?: string }
    const ports = (spec?.ports ?? []) as Port[]
    const called: string = `${metadata.name}.${metadata.namespace}.svc`
    if (type === 'ExternalName') return {inside: [called], outside: externalName ? [{address: externalName}] : [], closed: [], waiting: false}
    const at = (host: string, of: (port: Port) => number | undefined): string[] => ports.flatMap((port: Port) => of(port) ? [`${host.includes(':') ? `[${host}]` : host}:${of(port)}`] : [])
    const inside: string[] = [...at(called, ({port}) => port), ...clusterIP && clusterIP !== 'None' ? at(clusterIP, ({port}) => port) : []]
    if (type !== 'NodePort' && type !== 'LoadBalancer') return {inside, outside: [], closed: [], waiting: false}
    const given: string[] = ((status?.loadBalancer?.ingress ?? []) as { ip?: string, hostname?: string }[]).map(({ip, hostname}) => ip ?? hostname ?? '').filter(Boolean)
    const balanced: boolean = type === 'LoadBalancer'
    const of = ({port, nodePort}: Port): number | undefined => balanced ? port : nodePort
    //k3s opens the ports on the nodes: their addresses inside the cluster are what the status says, and nobody else can use those
    const mine: ReadonlySet<string> = new Set(nodes.flatMap(({address, external}: NodeView) => [address, external?.tailnet ?? ''].filter(Boolean)))
    const others: string[] = given.filter((address: string) => !mine.has(address))
    const outside: Ways['outside'] = others.flatMap((host: string) => at(host, of).map((address: string) => ({address})))
    //The way to virtual machines that have no address of their own outside
    if (host && balanced && given.length) for (const [inner, outer] of [[80, host.http], [443, host.https]]) if (ports.some(({port, protocol = 'TCP'}: Port) => port === inner && protocol === 'TCP')) outside.push({address: `${host.name}:${outer}`, host: true})
    const closed: string[] = []
    const open: readonly NodeView[] = balanced ? nodes.filter(({address, external}: NodeView) => given.includes(address) || given.includes(external?.tailnet ?? '')) : nodes
    for (const node of open) {
        const {kind, value}: NodeAddress = addressesOf(node)[0]
        if (kind === 'cluster' && node.kind === 'vm') closed.push(node.name)
        else outside.push(...at(value, of).map((address: string) => ({address, node: node.name})))
    }
    return {inside, outside, closed, waiting: balanced && !given.length}
}
