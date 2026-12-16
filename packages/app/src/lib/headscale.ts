import {Buffer} from 'node:buffer'
import http, {type IncomingMessage} from 'node:http'
import https from 'node:https'
import {ControlServerException} from '../exceptions/ControlServerException.js'

/**
 * How long a call may take, in milliseconds
 */
const TIMEOUT: number = 15000

/**
 * The most an answer may have, in bytes: the list of the members of a large network is the biggest
 */
const LIMIT: number = 8 * 1024 * 1024

/**
 * A member of the network, as headscale tells it
 */
export interface Member {
    id: string
    name: string
    givenName: string
    nodeKey: string
    ipAddresses: string[]
    tags: string[]
    online: boolean
    availableRoutes: string[]
    approvedRoutes: string[]
}

export interface ApiKeyInfo {
    prefix: string
    expiration?: string
}

/**
 * The API of headscale, with a key that can do everything there: it is sent to the server only, in a header, and never put
 * into an error or a log. Tried against 0.29 (design/ui-research/5-external-nodes.md)
 */
export class Headscale {
    readonly #url: string

    readonly #key: string

    readonly #authority: string | undefined

    /**
     * @param url
     * @param key
     * @param authority the certificate its own one comes from, where that is not one every system knows
     */
    constructor(url: string, key: string, authority?: string) {
        this.#url = url.replace(/\/+$/, '')
        this.#key = key
        this.#authority = authority
    }

    /**
     * Its version. Needs no key
     */
    public async version(signal?: AbortSignal): Promise<string> {
        const answer: unknown = await this.call('GET', '/version', undefined, signal, false)
        return String((answer as { version?: unknown }).version ?? '')
    }

    /**
     * The keys of the API, which needs a valid one: the way to know whether the key is right
     */
    public async apiKeys(signal?: AbortSignal): Promise<ApiKeyInfo[]> {
        const answer = await this.call('GET', '/api/v1/apikey', undefined, signal) as { apiKeys?: { prefix?: string, expiration?: string }[] }
        return (answer.apiKeys ?? []).map(({prefix, expiration}): ApiKeyInfo => ({prefix: String(prefix ?? ''), ...(expiration ? {expiration: expiration} : {})}))
    }

    /**
     * Another key of the API, for another k3nest: each has its own
     * @param expires
     */
    public async makeApiKey(expires: Date, signal?: AbortSignal): Promise<string> {
        const {apiKey} = await this.call('POST', '/api/v1/apikey', {expiration: expires.toISOString()}, signal) as { apiKey?: string }
        if (!apiKey) throw new ControlServerException('The control server gave no key', {}, 0, '')
        return apiKey
    }

    /**
     * The policy, or null where there is none: headscale lets every member reach every other then
     */
    public async policy(signal?: AbortSignal): Promise<string | null> {
        try {
            const answer = await this.call('GET', '/api/v1/policy', undefined, signal) as { policy?: string }
            return answer.policy ?? null
        } catch (error) {
            //0.29 without a policy file: 500, reading policy from path ""
            if (error instanceof ControlServerException && error.status === 500 && /reading policy|no such file|not found/i.test(error.detail)) return null
            throw error
        }
    }

    /**
     * A key with which one machine joins, once, within the hour, with the tag of the cluster
     * @param tag
     */
    public async oneTimeKey(tag: string, signal?: AbortSignal): Promise<string> {
        const answer = await this.call('POST', '/api/v1/preauthkey', {
            aclTags: [tag],
            reusable: false,
            ephemeral: false,
            expiration: new Date(Date.now() + 3600_000).toISOString()
        }, signal) as { preAuthKey?: { key?: string } }
        const key: string | undefined = answer.preAuthKey?.key
        if (!key) throw new ControlServerException('The control server gave no key', {}, 0, '')
        return key
    }

    public async members(signal?: AbortSignal): Promise<Member[]> {
        const answer = await this.call('GET', '/api/v1/node', undefined, signal) as { nodes?: unknown[] }
        return (answer.nodes ?? []).map(memberOf)
    }

    /**
     * The member that has this node key, from tailscale status: the one sure way to find a machine
     * @param nodeKey
     */
    public async memberWithKey(nodeKey: string, signal?: AbortSignal): Promise<Member | undefined> {
        return (await this.members(signal)).find((member: Member): boolean => member.nodeKey === nodeKey)
    }

    /**
     * Let the routes of a member through. It replaces those it had: all are given each time
     * @param id
     * @param routes
     */
    public async approve(id: string, routes: string[], signal?: AbortSignal): Promise<Member> {
        const answer = await this.call('POST', `/api/v1/node/${encodeURIComponent(id)}/approve_routes`, {routes: routes}, signal) as { node?: unknown }
        return memberOf(answer.node ?? {})
    }

    /**
     * Take a member out of the network. It cannot come back without a new key
     * @param id
     */
    public async remove(id: string, signal?: AbortSignal): Promise<void> {
        await this.call('DELETE', `/api/v1/node/${encodeURIComponent(id)}`, undefined, signal)
    }

    protected async call(method: string, path: string, body: unknown, signal: AbortSignal | undefined, authorized: boolean = true): Promise<unknown> {
        const limit: AbortSignal = AbortSignal.timeout(TIMEOUT)
        let response: IncomingMessage
        try {
            response = await this.send(method, path, body, signal ? AbortSignal.any([signal, limit]) : limit, authorized)
        } catch (error) {
            signal?.throwIfAborted()
            const detail: string = limit.aborted ? 'no answer in 15 seconds' : (error as { code?: string }).code ?? (error as Error).message
            throw new ControlServerException('The control server cannot be reached: {detail}', {detail: detail}, 0, detail)
        }
        const status: number = response.statusCode ?? 0
        const text: string = await readLimited(response)
        //Nor is it followed anywhere else: the key goes to this server only
        if (status < 200 || status > 299) {
            const detail: string = messageOf(text) || response.statusMessage || ''
            throw new ControlServerException('The control server refused {method} {path}: {status} {detail}', {method: method, path: path, status: status, detail: detail}, status, detail)
        }
        try {
            return JSON.parse(text)
        } catch {
            throw new ControlServerException('The control server did not answer with JSON: is {url} headscale?', {url: this.#url}, status, text.slice(0, 200))
        }
    }

    protected send(method: string, path: string, body: unknown, signal: AbortSignal, authorized: boolean): Promise<IncomingMessage> {
        const content: string | undefined = body === undefined ? undefined : JSON.stringify(body)
        const url: URL = new URL(this.#url + path)
        return new Promise((resolve: (response: IncomingMessage) => void, reject: (error: Error) => void): void => {
            const options: https.RequestOptions = {
                method: method,
                headers: {
                    accept: 'application/json',
                    ...(authorized ? {authorization: `Bearer ${this.#key}`} : {}),
                    ...(content === undefined ? {} : {'content-type': 'application/json', 'content-length': String(Buffer.byteLength(content))})
                },
                signal: signal,
                ...this.#authority ? {ca: this.#authority} : {}
            }
            const request: http.ClientRequest = url.protocol === 'https:' ? https.request(url, options, resolve) : http.request(url, options, resolve)
            request.on('error', reject)
            request.end(content)
        })
    }
}

async function readLimited(response: IncomingMessage): Promise<string> {
    const parts: Buffer[] = []
    let size: number = 0
    for await (const part of response) {
        size += (part as Buffer).length
        //Leaving the loop ends the connection
        if (size > LIMIT) throw new ControlServerException('The answer of the control server is too large', {}, response.statusCode ?? 0, '')
        parts.push(part as Buffer)
    }
    return Buffer.concat(parts).toString('utf8')
}

function messageOf(text: string): string {
    try {
        return String((JSON.parse(text) as { message?: unknown }).message ?? '').slice(0, 300)
    } catch {
        return text.trim().slice(0, 300)
    }
}

const strings = (value: unknown): string[] => Array.isArray(value) ? value.map(String) : []

export function memberOf(raw: unknown): Member {
    const node = raw as Record<string, unknown>
    return {
        id: String(node.id ?? ''),
        name: String(node.name ?? ''),
        givenName: String(node.givenName ?? node.name ?? ''),
        nodeKey: String(node.nodeKey ?? ''),
        ipAddresses: strings(node.ipAddresses),
        tags: [...strings(node.tags), ...strings(node.validTags), ...strings(node.forcedTags)].filter((tag: string, index: number, all: string[]): boolean => all.indexOf(tag) === index),
        online: node.online === true,
        availableRoutes: strings(node.availableRoutes),
        approvedRoutes: strings(node.approvedRoutes)
    }
}
