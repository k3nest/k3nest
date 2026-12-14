import {Component} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import {readFile, stat, statfs} from 'node:fs/promises'
import {availableParallelism, totalmem} from 'node:os'
import type {Finding} from 'shared'
import {assessCapacity, bytesOf, type HostFacts, memoryOf} from '../lib/capacity.js'
import type {MachineSize, NodeRecord} from '../lib/nodes.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {Host} from './Host.js'
import type {Machines} from './Machines.js'
import type {NodeRegistry} from './NodeRegistry.js'

const MEBIBYTE: number = 1024 ** 2

/**
 * What the host still has room for
 */
export class HostCapacity extends Component {
    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('host')
    protected readonly host: Host

    @Inject('registry')
    protected readonly registry: NodeRegistry

    @Inject('machines')
    protected readonly machines: Machines

    /**
     * Whether there is room for new nodes
     * @param size of each
     * @param count
     * @param without the node the room is for, when it is in the list already
     */
    public async assess(size: MachineSize, count: number, without?: string): Promise<Finding[]> {
        return assessCapacity(await this.facts(without), size, count)
    }

    /**
     * @param without a node that does not count
     */
    public async facts(without?: string): Promise<HostFacts> {
        const {kvm} = this.host.plan
        const processes: Map<string, number> = this.machines.processes
        let memoryPromised: number = 0
        let diskPromised: number = 0
        let cpusGiven: number = 0
        for (const node of this.registry.nodes.filter(({name}: NodeRecord): boolean => name !== without)) {
            cpusGiven += node.vm.cpus
            const disk: string = `${this.spec.nodeDirectory(node.name)}/disk.qcow2`
            const used: number = await stat(disk).then(({blocks}): number => blocks * 512, (): number => 0)
            diskPromised += Math.max(0, bytesOf(node.vm.disk) - used)
            const pid: number | undefined = processes.get(node.name)
            //It cannot be started, only made again
            if (!pid && node.failure) continue
            //One that is down on its own counts: it can be started
            const resident: number = pid ? await residentMemory(pid) : 0
            memoryPromised += Math.max(0, memoryOf(node.vm.memory, kvm) - resident)
        }
        const {bavail, bsize} = await statfs(this.spec.storage)
        return {
            cpus: availableParallelism(),
            memoryAvailable: await availableMemory(),
            memoryTotal: totalMemory(),
            memoryPromised: memoryPromised,
            cpusGiven: cpusGiven,
            diskFree: bavail * bsize,
            diskPromised: diskPromised,
            kvm: kvm
        }
    }
}

/**
 * The memory limit of the container in MiB, undefined when it has none: the system says a number beyond any memory then
 */
function memoryLimit(): number | undefined {
    const limit: number = process.constrainedMemory()
    return limit > 0 && limit < totalmem() ? limit / MEBIBYTE : undefined
}

function totalMemory(): number {
    return memoryLimit() ?? totalmem() / MEBIBYTE
}

/**
 * How much memory can be given out, in MiB
 */
async function availableMemory(): Promise<number> {
    const available: number = Number((await readFile('/proc/meminfo', 'utf8')).match(/^MemAvailable: *(\d+) kB/m)?.[1] ?? 0) / 1024
    const limit: number | undefined = memoryLimit()
    if (limit === undefined) return available
    //What the container has read or written of its files counts as its memory, but it is given back when it is needed
    const used: number = Number(await readFile('/sys/fs/cgroup/memory.current', 'utf8').catch((): string => '0'))
    const cache: number = Number((await readFile('/sys/fs/cgroup/memory.stat', 'utf8').catch((): string => '')).match(/^inactive_file (\d+)/m)?.[1] ?? 0)
    return Math.min(available, limit - (used - cache) / MEBIBYTE)
}

/**
 * How much memory a process has now, in MiB
 */
async function residentMemory(pid: number): Promise<number> {
    return Number((await readFile(`/proc/${pid}/status`, 'utf8').catch((): string => '')).match(/^VmRSS:\s*(\d+) kB/m)?.[1] ?? 0) / 1024
}
