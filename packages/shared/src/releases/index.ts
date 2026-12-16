/**
 * Where the files of k3s are downloaded from: the releases of k3s at GitHub, the mirror Rancher keeps for China, or an address with the
 * same files as GitHub, at <url>/<version>/<file>
 */
export type K3sSource = { from: 'github' | 'mirror' } | { from: 'custom', url: string }

export const K3S_SOURCES = ['github', 'mirror', 'custom'] as const

/**
 * An address files are downloaded from: http or https, a host, a port and a path, which may hold another address. No name and password:
 * the address stands in the log
 */
export const SOURCE_URL: RegExp = /^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~:%\/-]*)?$/

export function sameSource(one: K3sSource, other: K3sSource): boolean {
    return one.from === other.from && (one.from !== 'custom' || other.from === 'custom' && one.url === other.url)
}
