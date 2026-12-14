import type {IncomingMessage} from 'node:http'
import {BlockList, isIP, isIPv4} from 'node:net'
import type {TLSSocket} from 'node:tls'

/**
 * Who sent a request, and how it reached k3nest: as its connection shows, or as a trusted reverse proxy says
 */
export interface Peer {
    /**
     * The address of the browser
     */
    address: string
    /**
     * Whether the browser speaks HTTPS
     */
    secure: boolean
    /**
     * The host and the port in the address bar
     */
    host: string
    /**
     * What the Origin header of our own pages is
     */
    origin: string
}

/**
 * An address without the form IPv4 has on an IPv6 socket
 * @param address
 */
export function plainAddress(address: string | undefined): string {
    return (address ?? '').replace(/^::ffff:(?=\d+\.)/i, '')
}

/**
 * A list of addresses and networks, such as 172.18.0.5 or 172.18.0.0/16
 * @param entries
 */
export function networks(entries: readonly string[]): BlockList {
    const list: BlockList = new BlockList()
    for (const entry of entries) {
        const [address, prefix] = entry.split('/')
        const family = isIPv4(address) ? 'ipv4' : 'ipv6'
        if (!isIP(address) || (prefix !== undefined && !/^\d{1,3}$/.test(prefix))) throw new TypeError(`"${entry}" is neither an address nor a network`)
        if (prefix === undefined) list.addAddress(address, family)
        else list.addSubnet(address, Number(prefix), family)
    }
    return list
}

/**
 * Whether an address is in a list
 * @param list
 * @param address
 */
export function contains(list: BlockList, address: string): boolean {
    return !!isIP(address) && list.check(address, isIPv4(address) ? 'ipv4' : 'ipv6')
}

function last(header: string | string[] | undefined): string | undefined {
    return [header].flat().join(',').split(',').at(-1)?.trim() || undefined
}

/**
 * Read who sent a request. The headers of a proxy count only when the connection comes from a trusted one: anybody can send
 * them
 * @param request
 * @param proxies the trusted ones
 */
export function peerOf(request: IncomingMessage, proxies: BlockList): Peer {
    let address: string = plainAddress(request.socket.remoteAddress)
    let secure: boolean = (request.socket as TLSSocket).encrypted === true
    let host: string = request.headers.host ?? ''
    if (contains(proxies, address)) {
        //What a trusted proxy added is at the end; before it stands whatever the browser claimed
        const passed: string[] = [request.headers['x-forwarded-for']].flat().join(',').split(',').map((part: string): string => plainAddress(part.trim())).filter(Boolean)
        while (passed.length && contains(proxies, address)) address = passed.pop()!
        secure = last(request.headers['x-forwarded-proto']) === 'https'
        host = last(request.headers['x-forwarded-host']) ?? host
    }
    return {address: address.slice(0, 45), secure: secure, host: host, origin: `${secure ? 'https' : 'http'}://${host.toLowerCase()}`}
}

/**
 * The name of the cookie of a session. Cookies are not separated by port: without it in the name, two k3nest on one host
 * would sign each other out. Over HTTPS the prefix has the browser refuse one that an application on another port of the host
 * wrote; over plain HTTP a browser keeps no cookie with it
 * @param peer
 */
export function cookieName({host, secure}: Pick<Peer, 'host' | 'secure'>): string {
    const port: string | undefined = /:(\d{1,5})$/.exec(host)?.[1]
    return `${secure ? '__Host-' : ''}k3nest${port ? `-${port}` : ''}`
}

/**
 * The cookie of the session in a request
 * @param request
 * @param peer who sent it
 */
export function sessionCookie(request: IncomingMessage, peer: Pick<Peer, 'host' | 'secure'>): string | undefined {
    const name: string = cookieName(peer)
    for (const part of (request.headers.cookie ?? '').split(';')) {
        const [key, value] = part.trim().split('=')
        if (key === name && value) return value
    }
    return undefined
}

/**
 * The Set-Cookie header of a session
 * @param peer whose browser it is for
 * @param cookie empty to take it away
 */
export function setSessionCookie(peer: Pick<Peer, 'host' | 'secure'>, cookie: string): string {
    return `${cookieName(peer)}=${cookie}; Path=/; ${peer.secure ? 'Secure; ' : ''}HttpOnly; SameSite=Strict${cookie ? '' : '; Max-Age=0'}`
}
