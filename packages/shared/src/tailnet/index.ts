/**
 * The network of the external nodes: a tailnet of a control server of the person (headscale), in which the container is the
 * router of the virtual machines. What is written here holds on both sides
 */

import type {Finding, MachineCredentials, Reason} from '../index.js'

/**
 * The name of the cluster in the network: its tag is tag:<name>, its router <name>-router. It tells several clusters of one control server
 * apart, and nothing else: whoever has one only needs not know of it, so k3nest finds one by itself (user's decision, 2026-12-18)
 */
export const TAILNET_NAME: RegExp = /^[a-z][a-z0-9-]{0,40}[a-z0-9]$/

/**
 * An address of a control server: http or https, a host, a port and a path, nothing else
 */
export const CONTROL_URL: RegExp = /^https?:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[A-Za-z0-9._~\/-]*)?$/

/**
 * The keys of the API of headscale: hskey-api-… of 0.27 on, prefix.secret before
 */
export const API_KEY: RegExp = /^[A-Za-z0-9._-]{16,200}$/

export const tagOf = (name: string): string => `tag:${name}`

export const routerOf = (name: string): string => `${name}-router`

/**
 * A name that no other cluster has there
 * @param members the names and the tags of the others in the network
 */
export function freeName(members: ReadonlySet<string>): string {
    for (let i: number = 1; ; i++) {
        const name: string = i === 1 ? 'k3nest' : `k3nest-${i}`
        if (!members.has(routerOf(name)) && !members.has(tagOf(name))) return name
    }
}

/**
 * What the person set. The key of the API is kept by k3nest and never told
 */
export interface TailnetSettings {
    url: string
    name: string
    /**
     * The certificate of the authority that the certificate of the control server comes from, in PEM, where it is not one that every
     * system knows. Every member has to trust it
     */
    authority?: string
}

/**
 * The same as somebody gives it: without a name, k3nest keeps the one it has there, or takes a free one
 */
export type TailnetWish = Omit<TailnetSettings, 'name'> & { name?: string }

/**
 * One certificate in PEM
 */
export const AUTHORITY: RegExp = /^-----BEGIN CERTIFICATE-----\s[A-Za-z0-9+/=\s]{100,8000}-----END CERTIFICATE-----\s*$/

/**
 * A host to install headscale on. It is no node of the cluster, and stays apart from it (the user's rule, 2026-12-16)
 */
export interface HeadscaleOrder extends MachineCredentials {
    /**
     * Where its SSH server is, and where the members will reach it: a public address
     */
    host: string
    port: number
    hostKey: string
}

/**
 * What connects another k3nest to the same network: a file, given out once
 */
export interface TailnetExport {
    headscale: string
    certificate?: string
    key: string
}

/**
 * Read such a file; undefined when it is none
 * @param text
 */
export function tailnetExportOf(text: string): TailnetExport | undefined {
    try {
        const {headscale, certificate, key} = JSON.parse(text) as Partial<TailnetExport>
        if (typeof headscale !== 'string' || !CONTROL_URL.test(headscale) || typeof key !== 'string' || !API_KEY.test(key)) return undefined
        if (certificate !== undefined && (typeof certificate !== 'string' || !AUTHORITY.test(certificate))) return undefined
        return {headscale: headscale, key: key, ...certificate ? {certificate: certificate} : {}}
    } catch {
        return undefined
    }
}

/**
 * off: nothing is set. joining: the container is joining or leaving. on: it is a member and routes for the virtual
 * machines. failed: it is not, see failure
 */
export type TailnetState = 'off' | 'joining' | 'on' | 'failed'

export interface TailnetView {
    settings: TailnetSettings | null
    state: TailnetState
    failure?: Reason
    /**
     * The container in the network
     */
    router: {
        address?: string
        hostname: string
        online: boolean
    } | null
    /**
     * The ranges of the virtual machines, as the router offers them and as the control server lets them through
     */
    routes: {
        advertised: string[]
        approved: string[]
    }
    /**
     * The relays the control server gives. Those of Tailscale itself are never used
     */
    relays: { code: string, name: string, official: boolean }[]
    server: { version?: string } | null
    /**
     * Until when the key of the API is valid, where it says so
     */
    keyExpires?: string
    /**
     * The external nodes in it. While there are any, it can be neither left nor changed
     */
    nodes: string[]
    /**
     * Whether external machines can be added now
     */
    ready: boolean
    /**
     * Whether this container can be a router at all: not where the supervisor does not run the cluster
     */
    routing: boolean
}

/**
 * What a test of the settings found, changing nothing
 */
export interface TailnetTest {
    findings: Finding[]
    /**
     * Whether the settings can be taken
     */
    usable: boolean
}
