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
