import type {FixedNetwork} from './nodes.js'

/**
 * The first and the last address of an IPv4 range such as 10.42.0.0/16, as numbers
 */
function bounds(range: string): [number, number] {
    const [address, length] = range.split('/')
    const size: number = 2 ** (32 - Number(length))
    const value: number = address.split('.').reduce((sum: number, part: string): number => sum * 256 + Number(part), 0)
    const first: number = value - value % size
    return [first, first + size - 1]
}

/**
 * Whether two IPv4 ranges have addresses in common
 * @param one
 * @param other
 */
export function overlap(one: string, other: string): boolean {
    const [first, last] = bounds(one)
    const [otherFirst, otherLast] = bounds(other)
    return first <= otherLast && otherFirst <= last
}

/**
 * Whether the address of a range is its first one: 10.42.0.0/16, not 10.42.3.0/16
 * @param range
 */
export function isNetwork(range: string): boolean {
    return bounds(range)[0] === bounds(`${range.split('/')[0]}/32`)[0]
}

/**
 * So many clusters can share a network with the ranges from here
 */
const SETS: number = 22

/**
 * The ranges of a cluster beside the others in one network: what it has, when nobody else uses that, or the first set that is free.
 * They go together, as a cluster without a node shows only the range of its machines: the pods it will have follow from that
 * @param own
 * @param taken by the others
 */
export function freeNetwork(own: Pick<FixedNetwork, 'prefix' | 'pods' | 'services'>, taken: readonly string[]): Pick<FixedNetwork, 'prefix' | 'pods' | 'services'> {
    const sets = [own, ...Array.from({length: SETS}, (_: unknown, index: number) => ({prefix: `10.${89 + index}.0`, pods: `10.${42 + 2 * index}.0.0/16`, services: `10.${43 + 2 * index}.0.0/16`}))]
    const free = sets.find(({prefix, pods, services}): boolean => !taken.some((other: string): boolean => [`${prefix}.0/24`, pods, services].some((range: string): boolean => overlap(range, other))))
    if (!free) throw new Error('all the ranges k3nest can choose from are used in the network')
    return {prefix: free.prefix, pods: free.pods, services: free.services}
}
