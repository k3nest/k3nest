/**
 * The rules of the image cache: what the nodes may ask it, where it asks in their place, what it forgets first, and how the
 * nodes are told about it. containerd says in each request, as ?ns=, for which registry it asks: one address serves them all
 */

/**
 * The registries the cache stands in for, unless the environment says otherwise: those that most images come from
 */
export const CACHED_REGISTRIES: readonly string[] = ['docker.io', 'registry.k8s.io', 'ghcr.io', 'quay.io']

/**
 * Where the cache listens on the bridge, and the most it keeps, in GiB, unless the environment says otherwise
 */
export const CACHE_PORT: number = 5000

export const CACHE_SIZE: number = 20

/**
 * A registry as containerd names it: a host name with a dot in it, and maybe a port
 */
export const REGISTRY_NAME: RegExp = /^(?=.{4,253}(:|$))[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+(:\d{1,5})?$/

/**
 * A list of them, as the environment gives it
 */
export const REGISTRY_LIST: RegExp = /^[a-z0-9.:-]+(,[a-z0-9.:-]+)*$/

/**
 * The name of a repository, as the distribution specification has it. Without two dots in a row: none is a way out of a directory
 */
export const REPOSITORY: RegExp = /^(?=.{1,255}$)[a-z0-9]+((\.|_|__|-+)[a-z0-9]+)*(\/[a-z0-9]+((\.|_|__|-+)[a-z0-9]+)*)*$/

export const TAG: RegExp = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/

/**
 * Only SHA-256: the cache checks what it keeps
 */
export const DIGEST: RegExp = /^sha256:[a-f0-9]{64}$/

/**
 * What a registry answers when it does not have something. containerd then asks the registry itself
 */
export const UNKNOWN: Readonly<Record<'manifest' | 'blob', string>> = {manifest: 'MANIFEST_UNKNOWN', blob: 'BLOB_UNKNOWN'}

/**
 * Where the cache asks for a registry. Docker Hub answers under another name than the one in the names of its images
 * @param registry
 */
export function upstreamOf(registry: string): string {
    return registry === 'docker.io' ? 'https://registry-1.docker.io' : `https://${registry}`
}

/**
 * What a node asks for
 */
export type Wanted =
    | { kind: 'base' }
    | { kind: 'manifest' | 'blob', registry: string, repository: string, reference: string }

/**
 * Read a request. Anything else is unknown: a manifest by its tag or digest, a blob by its digest, and the base the clients
 * look at first
 * @param url the path with its query
 */
export function wantedOf(url: string): Wanted | undefined {
    const [pathname, query = ''] = url.split('?', 2)
    if (pathname === '/v2/' || pathname === '/v2') return {kind: 'base'}
    const found: RegExpMatchArray | null = /^\/v2\/(.+)\/(manifests|blobs)\/([^/]+)$/.exec(pathname)
    if (!found) return undefined
    const [, repository, kind, reference] = found
    const registry: string | null = new URLSearchParams(query).get('ns')
    if (!registry || !REGISTRY_NAME.test(registry) || !REPOSITORY.test(repository)) return undefined
    if (!DIGEST.test(reference) && (kind === 'blobs' || !TAG.test(reference))) return undefined
    return {kind: kind === 'blobs' ? 'blob' : 'manifest', registry: registry, repository: repository, reference: reference}
}

/**
 * The way to a token that a registry names in its answer 401
 */
export interface Challenge {
    realm: string
    service?: string
    scope?: string
}

/**
 * Read WWW-Authenticate. Only a token is understood: a registry that wants a password is not one the cache asks
 * @param header
 * @param secure whether the token has to come over HTTPS: only the tests have their registry on HTTP
 */
export function challengeOf(header: string | null, secure: boolean = true): Challenge | undefined {
    if (!header || !/^Bearer\s/i.test(header)) return undefined
    const values: Record<string, string> = Object.fromEntries([...header.matchAll(/(\w+)="([^"]*)"/g)].map(([, name, value]): [string, string] => [name.toLowerCase(), value]))
    if (!values.realm?.startsWith('https://') && (secure || !values.realm?.startsWith('http://'))) return undefined
    return {realm: values.realm, ...(values.service ? {service: values.service} : {}), ...(values.scope ? {scope: values.scope} : {})}
}

/**
 * Whether a client takes what a manifest is, by its Accept
 * @param accept
 * @param type
 */
export function accepts(accept: string, type: string): boolean {
    const taken: string[] = accept.split(',').map((one: string): string => one.split(';')[0].trim()).filter(Boolean)
    return !taken.length || taken.includes('*/*') || taken.includes(type)
}

/**
 * The right to read the repository a path of the distribution API names, for a token
 * @param pathname
 */
export function scopeOf(pathname: string): string | undefined {
    const found: RegExpMatchArray | null = /^\/v2\/(.+)\/(manifests|blobs)\/[^/]+$/.exec(pathname)
    return found ? `repository:${found[1]}:pull` : undefined
}

/**
 * What is kept, and when it was used last
 */
export interface Kept {
    key: string
    size: number
    used: number
}

/**
 * What goes once more is kept than allowed: what was used longest ago, until a tenth of the room is free again, so that it is not
 * done for each new file
 * @param kept
 * @param limit in bytes
 */
export function toForget(kept: readonly Kept[], limit: number): string[] {
    let total: number = kept.reduce((sum: number, one: Kept): number => sum + one.size, 0)
    if (total <= limit) return []
    const goal: number = Math.floor(limit * 0.9)
    const gone: string[] = []
    for (const one of [...kept].sort((a: Kept, b: Kept): number => a.used - b.used)) {
        if (total <= goal) break
        gone.push(one.key)
        total -= one.size
    }
    return gone
}

/**
 * /etc/rancher/k3s/registries.yaml of a node: k3s writes from it what containerd reads, with the registry itself behind the
 * cache, so that a node pulls as before where the cache does not answer
 * @param registries
 * @param endpoint such as http://10.89.0.1:5000
 */
export function registriesConfiguration(registries: readonly string[], endpoint: string): string {
    return ['mirrors:', ...registries.flatMap((registry: string): string[] => [`  "${registry}":`, '    endpoint:', `      - "${endpoint}"`])].join('\n') + '\n'
}
