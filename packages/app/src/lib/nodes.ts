import type {Architecture, NodeRole, Operation, Reason} from 'shared'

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
    vm: VirtualMachine
    added: { at: string, by: Operation['by'] }
}

/**
 * A node of the cluster. The machines that k3nest does not own will be the second kind
 */
export type NodeRecord = VmNode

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
    created: { at: string, nodes: number } & MachineSize
    network: FixedNetwork
    nodes: NodeRecord[]
}

/**
 * The names of the nodes. They lead to directories: what is read from a file is checked against this, as a person may have
 * edited it
 */
export const NODE_NAME: RegExp = /^node\d+$/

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
    const taken: Set<number> = new Set(nodes.map((node: NodeRecord): number => node.vm.slot))
    if (index <= LAST_SLOT && !taken.has(index)) return index
    for (let slot: number = 1; slot <= LAST_SLOT; slot++) if (!taken.has(slot)) return slot
    return undefined
}
