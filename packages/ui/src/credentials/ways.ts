import type {NodeView} from 'shared'

/**
 * A way for the programs to the API server: right to a server that is a machine elsewhere, or through the port of the container of
 * k3nest, which is the only one to the virtual machines in it
 */
export interface Way {
    /**
     * The server, or nothing for the container
     */
    server?: string
    address: string
}

/**
 * The ways there are, the one to propose first: where every server is elsewhere, nothing has to go through k3nest
 * @param nodes
 * @param host at which k3nest is open in this browser
 * @param port at which its container publishes the API server
 */
export function waysOf(nodes: readonly NodeView[], host: string, port: number): Way[] {
    const servers: NodeView[] = nodes.filter(({role, installation}: NodeView) => role === 'server' && installation === 'installed')
    const direct: Way[] = servers.filter(({external}: NodeView) => !!external).map(({name, external}: NodeView) => ({server: name, address: `${external!.host}:6443`}))
    const through: Way = {address: `${host}:${port}`}
    return direct.length && direct.length === servers.length ? [...direct, through] : [through, ...direct]
}
