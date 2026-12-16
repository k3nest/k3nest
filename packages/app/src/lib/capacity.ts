import type {Finding} from 'shared'
import type {MachineSize} from './nodes.js'

/**
 * What the host has, and what our machines may still take of it. The memory in MiB, the disk in bytes
 */
export interface HostFacts {
    cpus: number
    /**
     * How much memory can be given out now, within the limit of the container when it has one
     */
    memoryAvailable: number
    memoryTotal: number
    /**
     * What the machines that run, or are about to, have not taken yet of what they may take
     */
    memoryPromised: number
    /**
     * The virtual processors of the nodes there are
     */
    cpusGiven: number
    diskFree: number
    /**
     * How much the disks of the nodes there are may still grow
     */
    diskPromised: number
    kvm: boolean
}

/**
 * What QEMU takes beside the memory of the guest, in MiB. With software emulation, above all its translated code: 1 GiB
 */
const OVERHEAD: Record<'kvm' | 'tcg', number> = {kvm: 256, tcg: 1280}

/**
 * How much memory has to be left to the host, in MiB
 */
const MEMORY_RESERVE: number = 512

/**
 * How much free disk a new node needs at least, in bytes: the system, k3s and its images
 */
const DISK_NEEDED: number = 5 * 1024 ** 3

/**
 * How much memory a machine may take in all, in MiB
 * @param memory of the guest
 * @param kvm
 */
export function memoryOf(memory: number, kvm: boolean): number {
    return memory + OVERHEAD[kvm ? 'kvm' : 'tcg']
}

/**
 * A size as qemu-img takes it, in bytes
 * @param size such as 20G
 */
export function bytesOf(size: string): number {
    const [, number, unit] = size.match(/^(\d+)([KMGT]?)$/)!
    return Number(number) * 1024 ** ' KMGT'.indexOf(unit || ' ')
}

/**
 * Whether the host has room for new nodes
 * @param facts
 * @param size of each
 * @param count
 */
export function assessCapacity(facts: HostFacts, size: MachineSize, count: number): Finding[] {
    return assessAll(facts, Array.from({length: count}, (): MachineSize => size))
}

/**
 * Whether the host has room for new nodes of several sizes together
 * @param facts
 * @param sizes of each
 */
export function assessAll(facts: HostFacts, sizes: readonly MachineSize[]): Finding[] {
    const sum = (value: (size: MachineSize) => number): number => sizes.reduce((total: number, size: MachineSize): number => total + value(size), 0)
    const count: number = sizes.length
    const diskWanted: number = sum(({disk}: MachineSize): number => bytesOf(disk))
    const cpusWanted: number = sum(({cpus}: MachineSize): number => cpus)
    const wanted: number = sum(({memory}: MachineSize): number => memoryOf(memory, facts.kvm))
    const left: number = facts.memoryAvailable - facts.memoryPromised - wanted
    const memory: Record<string, number> = {wanted: wanted, available: Math.round(facts.memoryAvailable), promised: Math.round(facts.memoryPromised), left: Math.round(left), reserve: MEMORY_RESERVE}
    const gibibytes = (bytes: number): number => Math.round(bytes / 1024 ** 3 * 10) / 10
    const disk: Record<string, number> = {
        wanted: gibibytes(diskWanted),
        needed: gibibytes(DISK_NEEDED * count),
        free: gibibytes(facts.diskFree),
        promised: gibibytes(facts.diskPromised)
    }
    const cpus: Record<string, number> = {wanted: cpusWanted, given: facts.cpusGiven, host: facts.cpus}
    return [
        left < MEMORY_RESERVE ? {code: 'MEMORY_SHORT', level: 'blocker', group: 'host', params: memory}
            : left < facts.memoryTotal / 10 ? {code: 'MEMORY_TIGHT', level: 'warning', group: 'host', params: memory}
                : {code: 'MEMORY_OK', level: 'ok', group: 'host', params: memory},
        facts.diskFree < DISK_NEEDED * count ? {code: 'DISK_SHORT', level: 'blocker', group: 'host', params: disk}
            //The disks are thin: they take what is written to them
            : diskWanted + facts.diskPromised > facts.diskFree ? {code: 'DISK_TIGHT', level: 'warning', group: 'host', params: disk}
                : {code: 'DISK_OK', level: 'ok', group: 'host', params: disk},
        sizes.some(({cpus: each}: MachineSize): boolean => each > facts.cpus) ? {code: 'CPU_SHORT', level: 'blocker', group: 'host', params: cpus}
            : cpusWanted + facts.cpusGiven > facts.cpus * 2 ? {code: 'CPU_TIGHT', level: 'warning', group: 'host', params: cpus}
                : {code: 'CPU_OK', level: 'ok', group: 'host', params: cpus},
        ...(facts.kvm ? [] : [{code: 'NO_KVM', level: 'warning' as const, group: 'host' as const}])
    ]
}
