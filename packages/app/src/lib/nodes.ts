import {type Architecture, LEFT_OUT, MACHINE_NAME, type NodeRole, type Operation, type Reason} from 'shared'

/**
 * What a virtual machine is made with. Its name comes from the index, which is never used twice: a volume on the disk of a
 * node is bound to its name, and a new node by the name of a former one would take it over, empty. Its address comes from
 * the slot, which is used again
 */
export interface VirtualMachine {
    index: number
    slot: number
    cpus: number
    /**
     * In MiB
     */
    memory: number
    /**
     * As qemu-img takes it, such as 20G
     */
    disk: string
}

/**
 * A virtual machine of k3nest
 */
export interface VmNode {
    name: string
    kind: 'vm'
    role: NodeRole
    architecture: Architecture
    /**
     * pending from before its disk is made until it was ready and has written everything to its disk. A node that is pending
     * and has a disk is not used, and nothing is done to it until someone decides: when the power goes during the first boot
     * or the installation, anything may be damaged, in the system as in k3s (seen: empty SSH host keys, empty certificates,
     * half a database)
     */
    installation: 'pending' | 'complete'
    /**
     * Why the installation did not complete
     */
    failure?: Reason
    /**
     * It is being taken out: nobody joins it or turns to it any more
     */
    leaving?: true
    vm: VirtualMachine
    /**
     * Its address in the local network, which the container has for it. It stays when the node is built again
     */
    lan?: string
    added: { at: string, by: Operation['by'] }
}

/**
 * A machine of somebody that joined the cluster from outside, through the network of the external nodes. k3nest enters it
 * over SSH, as its own account with a key made for this machine only; what it put there is in /var/lib/k3nest/manifest.json
 * on the machine
 */
export interface ExternalNode {
    name: string
    kind: 'external'
    role: NodeRole
    architecture: Architecture
    /**
     * pending until it was ready and its pods reached the others
     */
    installation: 'pending' | 'complete'
    failure?: Reason
    /**
     * It is being taken out: nobody joins it or turns to it any more
     */
    leaving?: true
    external: {
        /**
         * Where its SSH server was reached directly
         */
        host: string
        port: number
        /**
         * /etc/machine-id: the same machine is not added twice
         */
        machineId: string
        /**
         * PRETTY_NAME of /etc/os-release
         */
        os: string
        /**
         * In the network, once it has joined
         */
        tailnet?: { address: string, nodeKey: string }
    }
    added: { at: string, by: Operation['by'] }
}

/**
 * A node of the cluster
 */
export type NodeRecord = VmNode | ExternalNode

export const isVm = (node: NodeRecord): node is VmNode => node.kind === 'vm'

export const isExternal = (node: NodeRecord): node is ExternalNode => node.kind === 'external'

/**
 * Whether the cluster was recovered without this server: it is never switched on again as it is
 * @param node
 */
export const isLeftOut = ({failure}: NodeRecord): boolean => failure?.code === LEFT_OUT

/**
 * The size of a virtual machine
 */
export type MachineSize = Pick<VirtualMachine, 'cpus' | 'memory' | 'disk'>

/**
 * What cannot be changed any more once the cluster is made
 */
export interface FixedNetwork {
    prefix: string
    domain: string
    pods: string
    services: string
}

/**
 * The content of nodes.json
 */
export interface ClusterRecord {
    version: 1
    /**
     * The number of the next node. It only grows
     */
    nextIndex: number
    created: { at: string }
    network: FixedNetwork
    nodes: NodeRecord[]
}

/**
 * The names of the nodes. They lead to directories: what is read from a file is checked against this, as a person may have
 * edited it
 */
export const NODE_NAME: RegExp = /^node\d+$/

/**
 * The names of external nodes: as Kubernetes takes them, short, and never one of a virtual machine
 */
export const EXTERNAL_NAME: RegExp = MACHINE_NAME

/**
 * The highest slot: the addresses above .199 are left to load balancers
 */
export const LAST_SLOT: number = 189

/**
 * The slot of a new node: its index, so that node7 has the address .17, as long as it is free
 * @param index
 * @param nodes
 * @returns undefined when all are taken
 */
export function freeSlot(index: number, nodes: readonly NodeRecord[]): number | undefined {
    const taken: Set<number> = new Set(nodes.filter(isVm).map((node: VmNode): number => node.vm.slot))
    if (index <= LAST_SLOT && !taken.has(index)) return index
    for (let slot: number = 1; slot <= LAST_SLOT; slot++) if (!taken.has(slot)) return slot
    return undefined
}

/**
 * The command that does something as root in a node, whatever quotes there are in it
 * @param lines
 */
export function asRoot(lines: readonly string[]): string {
    return `sudo sh -euc '${lines.join('; ').replaceAll("'", "'\\''")}'`
}
