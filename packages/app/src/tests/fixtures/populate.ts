import type {Architecture, Operation} from 'shared'
import type {NodeRegistry} from '../../components/NodeRegistry.js'
import type {MachineSize} from '../../lib/nodes.js'

/**
 * A cluster as people make it: a server, then agents, all virtual machines
 */
export async function populate(list: NodeRegistry, count: number, architecture: Architecture = 'aarch64', by: Operation['by'] = {kind: 'supervisor'}, size: Partial<MachineSize> = {}): Promise<void> {
    await list.create()
    for (let i: number = 0; i < count; i++) await list.add({cpus: 2, memory: 2048, disk: '20G', ...size}, i ? 'agent' : 'server', architecture, by, new Set())
}
