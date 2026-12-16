import {isIP} from 'node:net'
import {parse} from 'yaml'
import {KubeconfigException} from '../../exceptions/KubeconfigException.js'

/**
 * Whom to trust, and who k3nest is for the API server: by a certificate, as in the kubeconfig of k3s, or by a token
 */
export interface KubeCredentials {
    /**
     * Without one: the authorities that every system knows
     */
    authority?: string
    certificate?: string
    key?: string
    token?: string
}

/**
 * A cluster that k3nest did not make, as its kubeconfig says it
 */
export interface OutsideCluster extends KubeCredentials {
    host: string
    port: number
    /**
     * The name its certificate is checked for, when that is not the host
     */
    serverName?: string
}

interface Named {
    name?: unknown
}

/**
 * Read the kubeconfig of a cluster k3nest did not make: what its current context names. Only what it holds itself is used:
 * programs it wants to run, files it points to and certificates that are not checked are refused
 * @param content
 */
export function readOutsideKubeconfig(content: string): OutsideCluster {
    const refuse = (what: string): never => {
        throw new KubeconfigException('The kubeconfig cannot be used: {what}', {what: what})
    }
    let file: Record<string, unknown>
    try {
        file = parse(content) as Record<string, unknown>
    } catch {
        //Why is not said: the error quotes the file, which opens the cluster
        return refuse('syntax')
    }
    const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' ? value as Record<string, unknown> : {}
    const named = (list: unknown, name: unknown, part: string): Record<string, unknown> => object(object((Array.isArray(list) ? list as Named[] : []).find((one: Named): boolean => one?.name === name))[part])
    const context: Record<string, unknown> = named(object(file).contexts, object(file)['current-context'], 'context')
    const cluster: Record<string, unknown> = named(object(file).clusters, context.cluster, 'cluster')
    const user: Record<string, unknown> = named(object(file).users, context.user, 'user')
    if (typeof cluster.server !== 'string') return refuse('context')
    if (cluster['insecure-skip-tls-verify'] === true) return refuse('insecure')
    if (cluster['proxy-url']) return refuse('proxy')
    if (cluster['certificate-authority'] || user['client-certificate'] || user['client-key'] || user.tokenFile) return refuse('files')
    const decoded = (value: unknown): string | undefined => {
        if (value === undefined || value === null || value === '') return undefined
        const text: string = Buffer.from(String(value), 'base64').toString('latin1')
        return text.includes('-----BEGIN ') ? text : refuse('damaged')
    }
    const certificate: string | undefined = decoded(user['client-certificate-data'])
    const key: string | undefined = decoded(user['client-key-data'])
    const token: string | undefined = typeof user.token === 'string' && /^[\x21-\x7e]+$/.test(user.token) ? user.token : undefined
    if (!token && !(certificate && key)) return refuse(user.exec || user['auth-provider'] ? 'program' : 'credentials')
    let url: URL
    try {
        url = new URL(cluster.server)
    } catch {
        return refuse('server')
    }
    if (url.protocol !== 'https:' || url.username || !['', '/'].includes(url.pathname) || url.search) return refuse('server')
    const authority: string | undefined = decoded(cluster['certificate-authority-data'])
    const serverName: unknown = cluster['tls-server-name']
    const host: string = url.hostname.replace(/^\[|]$/g, '')
    return {
        host: host,
        port: Number(url.port) || 443,
        ...authority ? {authority: authority} : {},
        ...typeof serverName === 'string' && serverName ? {serverName: serverName} : {},
        ...certificate && key ? {certificate: certificate, key: key} : {token: token!}
    }
}

/**
 * Where an API server is, as one writes it
 */
export const addressOf = ({host, port}: Pick<OutsideCluster, 'host' | 'port'>): string => `${isIP(host) === 6 ? `[${host}]` : host}:${port}`

/**
 * Read the kubeconfig that k3s writes: one cluster, one user, the files in it as base64. The address in it is not used, as
 * it is the one for a program outside of the container
 * @param content
 */
export function readKubeconfig(content: string): Required<Omit<KubeCredentials, 'token'>> {
    const field = (name: string): string => {
        const value: string | undefined = content.match(new RegExp(`^\\s*${name}:\\s*"?([A-Za-z0-9+/=]+)"?\\s*$`, 'm'))?.[1]
        const decoded: string = Buffer.from(value ?? '', 'base64').toString('latin1')
        //What it holds is not said: it opens the whole cluster
        if (!decoded.includes('-----BEGIN ')) throw new TypeError(`The kubeconfig has no ${name}`)
        return decoded
    }
    return {authority: field('certificate-authority-data'), certificate: field('client-certificate-data'), key: field('client-key-data')}
}
