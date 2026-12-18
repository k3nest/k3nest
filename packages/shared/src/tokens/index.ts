import type {Role} from '../index.js'

/**
 * What lets a program of an AI in over MCP, as one account: it may what the account may, for as long as the account may it (user's
 * decision, 2026-12-18). Its secret is shown once
 */
export interface AccessToken {
    id: string
    /**
     * What it is for, in the words of who made it
     */
    purpose: string
    account: { name: string, displayName: string }
    /**
     * What the account may now
     */
    role: Role
    /**
     * The name of who made it
     */
    by: string
    createdAt: string
    /**
     * Not there when it holds until it is revoked
     */
    expiresAt?: string
    /**
     * When it was last used, to the hour. Not there when it never was
     */
    usedAt?: string
}

/**
 * The order to make one
 */
export interface AccessTokenOrder {
    purpose: string
    /**
     * The id of the account
     */
    account: string
    /**
     * One of CREDENTIAL_DAYS; 0: until it is revoked
     */
    days: number
}

export interface NewAccessToken {
    token: AccessToken
    secret: string
}

/**
 * Where the programs connect, on the port of the pages
 */
export const MCP_PATH: string = '/mcp'
