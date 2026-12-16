/**
 * What lets another program, such as kubectl, into the cluster: an account of its own for each, so that each can be taken back
 * alone
 */

/**
 * What a credential allows. administrator: everything, in the whole cluster. viewer: to look at everything but the Secrets. The
 * others are about one namespace: editor changes what runs there
 */
export type CredentialRight = 'administrator' | 'viewer' | 'namespaceEditor' | 'namespaceViewer'

export const CREDENTIAL_RIGHTS: readonly CredentialRight[] = ['administrator', 'viewer', 'namespaceEditor', 'namespaceViewer']

export const isOfNamespace = (right: CredentialRight): boolean => right === 'namespaceEditor' || right === 'namespaceViewer'

/**
 * Who may change what runs in these has the whole cluster: the editor of a namespace is never one of them
 */
export const SYSTEM_NAMESPACES: readonly string[] = ['kube-system', 'kube-public', 'kube-node-lease']

/**
 * How long one can hold, in days. 0: until it is revoked (the user's wish, 2026-12-16)
 */
export const CREDENTIAL_DAYS: readonly number[] = [1, 7, 30, 90, 365, 0]

/**
 * What it is for, in the words of who makes it
 */
export const CREDENTIAL_PURPOSE: RegExp = /^(?=.*\S)[^\p{C}]{1,60}$/u

/**
 * Where the programs reach the API server: a name or an IPv4 address, and a port
 */
export const API_ADDRESS: RegExp = /^(?=.{1,253}(:|$))([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*(:([1-9]\d{0,3}|[1-5]\d{4}|6[0-4]\d{3}|65[0-4]\d{2}|655[0-2]\d|6553[0-5]))?$/

export interface Credential {
    id: string
    purpose: string
    right: CredentialRight
    namespace?: string
    /**
     * The name of who made it
     */
    by: string
    createdAt: string
    /**
     * Not there when it holds until it is revoked
     */
    expiresAt?: string
}

/**
 * The order to make one
 */
export interface CredentialOrder {
    purpose: string
    right: CredentialRight
    namespace?: string
    days: number
    /**
     * Where the programs reach the API server
     */
    address: string
}

/**
 * GET /api/credentials
 */
export interface CredentialsView {
    /**
     * The port at which the API server is reached from outside, as far as k3nest knows
     */
    port: number
    /**
     * Where a cluster that k3nest did not make is reached
     */
    address?: string
    credentials: Credential[]
}

/**
 * The kubeconfig is shown this once: k3nest does not keep it
 */
export interface NewCredential {
    credential: Credential
    kubeconfig: string
}
