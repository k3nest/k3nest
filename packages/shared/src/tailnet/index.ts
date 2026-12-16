/**
 * The network of the external nodes: a tailnet of a control server of the person (headscale), in which the container is the
 * router of the virtual machines. What is written here holds on both sides
 */

import type {Finding, Reason} from '../index.js'

/**
 * The name of the cluster in the network: its tag is tag:<name>, its router <name>-router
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
 * What the person set. The key of the API is kept by k3nest and never told
 */
export interface TailnetSettings {
    url: string
    name: string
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
