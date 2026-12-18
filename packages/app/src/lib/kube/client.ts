import http, {type IncomingHttpHeaders, type IncomingMessage} from 'node:http'
import https from 'node:https'
import type {Socket} from 'node:net'
import {type Duplex, Readable} from 'node:stream'
import {WebSocket} from 'ws'
import {goJson, type KubeStatus} from 'shared/live'
import {GatewayException} from '../../exceptions/GatewayException.js'
import {KubeException} from '../../exceptions/KubeException.js'
import type {Eviction} from '../kubernetes.js'
import {impersonation, type Person} from './headers.js'
import type {KubeCredentials} from './kubeconfig.js'

/**
 * Where the API server is, and how long it may take
 */
export interface KubeEndpoint {
    host: string
    port: number
    /**
     * The name the certificate is checked for, when that is not the host
     */
    serverName?: string
    /**
     * In milliseconds: to connect, and from the end of a request to the beginning of its answer
     */
    connectTimeout: number
    answerTimeout: number
}

/**
 * What goes wrong between the supervisor and the API server, for who watches over the connection
 */
export interface KubeObserver {
    /**
     * It could not be reached, or the connection broke
     */
    unreachable(error: Error): void
    /**
     * A request was answered with 401. With the certificate of the administrator, the API server does not know it. With the
     * token of the gateway, it may be the token; but behind the API server there are others who answer, and their 401 is
     * passed on as it is: the node that has a log, or an API that somebody added
     */
    unauthorized(by: 'certificate' | 'token'): void
}

export interface KubeRequest {
    method?: string
    /**
     * With the query
     */
    url: string
    /**
     * Only the ones that say what is sent and what is wanted: see HEADERS
     */
    headers?: Record<string, string | undefined>
    body?: string | Buffer | Readable
    signal?: AbortSignal
}

export interface KubeUpgrade {
    socket: Duplex
    /**
     * What came right behind the headers
     */
    head: Buffer
    headers: IncomingHttpHeaders
}

export interface KubeList<T> {
    items: T[]
    resourceVersion: string
}

export interface JsonPatchOperation {
    op: 'test' | 'add' | 'replace' | 'remove' | 'move' | 'copy'
    path: string
    value?: unknown
    from?: string
}

/**
 * The headers a caller may set. Who the request is for is not among them: that is settled when the client is made
 */
const HEADERS: readonly string[] = ['accept', 'accept-encoding', 'content-type', 'content-length']

const UPGRADE_HEADERS: readonly string[] = ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol']

/**
 * A machine that loses its power closes no connection: the system asks whether it is still there after this time
 */
const KEEP_ALIVE: number = 15000

const JSON_TYPE: string = 'application/json'

/**
 * The longest answer read into memory, for the supervisor's own requests. What browsers ask for is passed on in pieces
 */
const LONGEST_ANSWER: number = 16 * 1024 * 1024

const PAGE: number = 500

const MOST_ITEMS: number = 10000

/**
 * The connections of one identity to the API server. Connections are never shared between identities: the API server looks
 * at the certificate of the connection first, so a request of a person on a connection of the administrator would be one of
 * the administrator
 */
class Connections {
    readonly #agent: https.Agent

    readonly #sockets: Set<Socket> = new Set()

    /**
     * @param endpoint
     * @param observer
     * @param authority
     * @param administrator whether they are those of the administrator, and not of the gateway
     * @param certificate
     */
    constructor(protected readonly endpoint: KubeEndpoint, protected readonly observer: KubeObserver, authority: string | undefined, protected readonly administrator: boolean, certificate?: { certificate?: string, key?: string }) {
        this.#agent = new https.Agent({
            keepAlive: true,
            maxFreeSockets: 16,
            //Closes the connections that are not in use before the API server does, after 90 seconds: a request sent while
            //it closes one would fail
            timeout: 60000,
            //The certificate of the API server is always checked, against the authority of the cluster alone
            ca: authority,
            cert: certificate?.certificate,
            key: certificate?.key,
            ...endpoint.serverName ? {servername: endpoint.serverName} : {}
        })
    }

    /**
     * Send a request
     * @param request
     * @param identity the headers of who it is for
     * @returns its answer, once the headers are there
     */
    public send(request: KubeRequest, identity: Record<string, string | string[]>): Promise<IncomingMessage> {
        return new Promise((resolve: (answer: IncomingMessage) => void, reject: (error: Error) => void): void => {
            const {body} = request
            const call = this.open(request, identity, HEADERS, reject)
            call.on('response', (answer: IncomingMessage): void => {
                if (answer.statusCode === 401) this.observer.unauthorized(this.administrator ? 'certificate' : 'token')
                resolve(answer)
            })
            if (!body || typeof body === 'string' || Buffer.isBuffer(body)) return void call.end(body)
            body.on('error', (error: Error): unknown => call.destroy(error)).pipe(call)
            //A browser that goes away in the middle of sending: half an object is not sent
            body.on('close', (): unknown => body.readableEnded || call.destroy(new Error('The request was not sent to its end')))
        })
    }

    /**
     * Turn a request into a connection that both sides write to
     * @param request
     * @param identity
     * @returns the connection; or the answer, when the API server refuses
     */
    public upgrade(request: KubeRequest, identity: Record<string, string | string[]>): Promise<KubeUpgrade | IncomingMessage> {
        return new Promise((resolve: (answer: KubeUpgrade | IncomingMessage) => void, reject: (error: Error) => void): void => {
            const call = this.open(request, {...identity, Connection: 'Upgrade', Upgrade: 'websocket'}, UPGRADE_HEADERS, reject)
            call.on('upgrade', (answer: IncomingMessage, socket: Duplex, head: Buffer): void => resolve({socket: socket, head: head, headers: answer.headers}))
            call.on('response', (answer: IncomingMessage): void => {
                if (answer.statusCode === 401) this.observer.unauthorized(this.administrator ? 'certificate' : 'token')
                resolve(answer)
            })
            call.end()
        })
    }

    /**
     * Open a WebSocket whose messages are read here
     * @param url
     * @param identity
     * @param protocol
     * @param longest a message may be, in bytes
     */
    public webSocket(url: string, identity: Record<string, string | string[]>, protocol: string, longest: number): WebSocket {
        return new WebSocket(`wss://${this.endpoint.host}:${this.endpoint.port}${url}`, protocol, {
            agent: this.#agent, headers: identity as Record<string, string>, perMessageDeflate: false, maxPayload: longest, handshakeTimeout: this.endpoint.connectTimeout + this.endpoint.answerTimeout
        })
    }

    /**
     * Break every connection, also those in use
     */
    public destroy(): void {
        this.#agent.destroy()
        for (const socket of this.#sockets) socket.destroy()
    }

    protected open(request: KubeRequest, identity: Record<string, string | string[]>, allowed: readonly string[], reject: (error: Error) => void): http.ClientRequest {
        const headers: Record<string, string | string[]> = {}
        for (const [name, value] of Object.entries(request.headers ?? {})) {
            if (!allowed.includes(name.toLowerCase())) throw new TypeError(`The header ${name} is not for a caller to set`)
            if (value !== undefined) headers[name] = value
        }
        const call = https.request({
            host: this.endpoint.host,
            port: this.endpoint.port,
            agent: this.#agent,
            method: request.method ?? 'GET',
            path: request.url,
            headers: {...headers, ...identity},
            signal: request.signal
        })
        let timer: NodeJS.Timeout | undefined
        const wait = (milliseconds: number, what: string): void => {
            clearTimeout(timer)
            timer = setTimeout((): unknown => call.destroy(Object.assign(new Error(what), {code: 'ETIMEDOUT'})), milliseconds)
        }
        call.on('socket', (socket: Socket): void => {
            if (!this.#sockets.has(socket)) {
                this.#sockets.add(socket)
                socket.setKeepAlive(true, KEEP_ALIVE)
                socket.once('close', (): unknown => this.#sockets.delete(socket))
            }
            if (!socket.connecting) return
            wait(this.endpoint.connectTimeout, 'The API server does not take the connection')
            socket.once('secureConnect', (): void => clearTimeout(timer))
        })
        call.on('finish', (): void => wait(this.endpoint.answerTimeout, 'The API server does not answer'))
        for (const event of ['response', 'upgrade', 'close']) call.on(event, (): void => clearTimeout(timer))
        call.on('error', (error: Error & { code?: string }): void => {
            if (request.signal?.aborted) return reject(request.signal.reason)
            //What went wrong is the body: too long, or its sender is gone
            const {body} = request
            if (body instanceof Readable && body.destroyed && !body.readableEnded) return reject(body.errored ?? error)
            this.observer.unreachable(error)
            reject(new GatewayException('E_CLUSTER_DOWN', `The Kubernetes API cannot be reached: ${error.message}`, {cause: error.code ?? 'E_UNKNOWN'}))
        })
        return call
    }
}

/**
 * The errors of Kubernetes have this form; what stands between may answer with something else
 */
export function statusOf(code: number, content: string): KubeStatus {
    try {
        const status: KubeStatus = JSON.parse(content)
        if (status?.kind === 'Status') return {...status, code: status.code ?? code}
    } catch {
        //Not JSON: told below as it is
    }
    return {kind: 'Status', apiVersion: 'v1', status: 'Failure', code: code, message: content.slice(0, 8192) || `HTTP ${code}`}
}

/**
 * Read an answer to its end
 * @param answer
 * @param longest in bytes
 */
export async function readAnswer(answer: Readable, longest: number): Promise<Buffer> {
    const chunks: Buffer[] = []
    let length: number = 0
    for await (const chunk of answer) {
        length += (chunk as Buffer).length
        //Leaving the loop destroys the answer, and its connection with it
        if (length > longest) throw new GatewayException('E_CLUSTER_ANSWER', 'The answer of Kubernetes is longer than {limit} bytes', {limit: longest})
        chunks.push(chunk as Buffer)
    }
    return Buffer.concat(chunks)
}

/**
 * What Kubernetes says in an answer that is an error
 * @param answer
 */
export async function readStatus(answer: IncomingMessage): Promise<KubeStatus> {
    return statusOf(answer.statusCode ?? 500, (await readAnswer(answer, 256 * 1024)).toString('utf8'))
}

/**
 * Speaks to the Kubernetes API for somebody, settled when it is made: there is no way to make a request without saying for
 * whom, nor to change it afterwards
 */
export class KubeClient {
    readonly #connections: Connections

    readonly #identity: () => Record<string, string | string[]>

    private constructor(connections: Connections, identity: () => Record<string, string | string[]>) {
        this.#connections = connections
        this.#identity = identity
    }

    /**
     * Make the clients for a cluster
     * @param endpoint
     * @param credentials
     * @param observer
     */
    public static connect(endpoint: KubeEndpoint, credentials: KubeCredentials, observer: KubeObserver): KubeCluster {
        const administrator: Connections = new Connections(endpoint, observer, credentials.authority, true, credentials)
        const gateway: Connections = new Connections(endpoint, observer, credentials.authority, false)
        return {
            supervisor: new KubeClient(administrator, (): Record<string, string> => credentials.token ? {Authorization: `Bearer ${credentials.token}`} : {}),
            person: (token: string, person: Person): KubeClient => {
                const headers: Record<string, string | string[]> = impersonation(person)
                return new KubeClient(gateway, (): Record<string, string | string[]> => ({Authorization: `Bearer ${token}`, ...headers}))
            },
            destroy: (): void => {
                administrator.destroy()
                gateway.destroy()
            }
        }
    }

    /**
     * Send a request, and get its answer as a stream, errors of Kubernetes too. The one who asks has to read it to its end,
     * or destroy it
     * @param request
     * @throws GatewayException when there is no answer
     */
    public send(request: KubeRequest): Promise<IncomingMessage> {
        return this.#connections.send(request, this.#identity())
    }

    /**
     * Open a WebSocket, without reading its frames
     * @param request
     * @returns the connection, or the answer when it is refused
     */
    public upgrade(request: KubeRequest): Promise<KubeUpgrade | IncomingMessage> {
        return this.#connections.upgrade(request, this.#identity())
    }

    /**
     * Open a WebSocket whose messages are read here, not passed on
     * @param url
     * @param protocol
     * @param longest a message may be, in bytes
     */
    public webSocket(url: string, protocol: string, longest: number): WebSocket {
        return this.#connections.webSocket(url, this.#identity(), protocol, longest)
    }

    /**
     * Ask for something in JSON
     * @param request an object as its body is sent as JSON
     * @throws KubeException when Kubernetes refuses
     */
    public async json<T>(request: Omit<KubeRequest, 'body' | 'headers'> & { body?: object, type?: string, accept?: string }): Promise<T> {
        const {body, type, accept, ...rest} = request
        const content: Buffer | undefined = body && Buffer.from(goJson(body))
        const answer: IncomingMessage = await this.send({
            ...rest,
            headers: {Accept: accept ?? JSON_TYPE, ...(content ? {'Content-Type': type ?? JSON_TYPE, 'Content-Length': String(content.length)} : {})},
            body: content
        })
        if (answer.statusCode! >= 300) throw new KubeException(await readStatus(answer))
        const text: string = (await readAnswer(answer, LONGEST_ANSWER)).toString('utf8')
        try {
            return JSON.parse(text) as T
        } catch {
            throw new GatewayException('E_CLUSTER_ANSWER', 'The answer of Kubernetes is no JSON')
        }
    }

    /**
     * Read a whole list, page by page
     * @param path without a query
     * @param query
     * @param signal
     */
    public async list<T>(path: string, query: Record<string, string> = {}, signal?: AbortSignal): Promise<KubeList<T>> {
        const items: T[] = []
        let next: string | undefined
        do {
            const parameters: URLSearchParams = new URLSearchParams({...query, limit: String(PAGE), ...(next ? {continue: next} : {})})
            const page = await this.json<{ metadata: { resourceVersion: string, continue?: string }, items?: T[] }>({url: `${path}?${parameters}`, signal: signal})
            items.push(...page.items ?? [])
            next = page.metadata.continue
            if (!next) return {items: items, resourceVersion: page.metadata.resourceVersion}
        } while (items.length < MOST_ITEMS)
        throw new GatewayException('E_CLUSTER_ANSWER', 'The list has more than {limit} objects', {limit: MOST_ITEMS})
    }

    /**
     * Make an object, or bring it to this state. The fields of others stay
     * @param path of the object, without a query
     * @param object
     * @param options force: also fields that somebody else has set
     */
    public apply<T>(path: string, object: object, options: { force?: boolean, dryRun?: boolean, signal?: AbortSignal } = {}): Promise<T> {
        const query: URLSearchParams = new URLSearchParams({fieldManager: 'k3nest', fieldValidation: 'Strict', ...(options.force ? {force: 'true'} : {}), ...(options.dryRun ? {dryRun: 'All'} : {})})
        //JSON is YAML
        return this.json<T>({method: 'PATCH', url: `${path}?${query}`, body: object, type: 'application/apply-patch+yaml', signal: options.signal})
    }

    /**
     * Change some fields. An operation "test" that fails leaves everything as it was: a KubeException with the code 422
     * @param path of the object, without a query
     * @param operations
     * @param options
     */
    public patch<T>(path: string, operations: JsonPatchOperation[], options: { dryRun?: boolean, signal?: AbortSignal } = {}): Promise<T> {
        const query: URLSearchParams = new URLSearchParams({fieldManager: 'k3nest', ...(options.dryRun ? {dryRun: 'All'} : {})})
        return this.json<T>({method: 'PATCH', url: `${path}?${query}`, body: operations, type: 'application/json-patch+json', signal: options.signal})
    }

    /**
     * Ask for a pod to be moved away, as kubectl drain does. That a budget refuses it for now is no error
     * @param pod the uid makes sure that it is still the same one: a StatefulSet makes another one by the same name
     * @param options
     */
    public async evict(pod: { namespace: string, name: string, uid?: string }, options: { gracePeriodSeconds?: number, dryRun?: boolean, signal?: AbortSignal } = {}): Promise<Eviction> {
        const {namespace, name, uid} = pod
        try {
            await this.json({
                method: 'POST',
                url: `/api/v1/namespaces/${encodeURIComponent(namespace)}/pods/${encodeURIComponent(name)}/eviction`,
                body: {
                    apiVersion: 'policy/v1',
                    kind: 'Eviction',
                    metadata: {namespace: namespace, name: name},
                    deleteOptions: {
                        ...(uid ? {preconditions: {uid: uid}} : {}),
                        ...(options.gracePeriodSeconds === undefined ? {} : {gracePeriodSeconds: options.gracePeriodSeconds}),
                        ...(options.dryRun ? {dryRun: ['All']} : {})
                    }
                },
                signal: options.signal
            })
            return {result: 'accepted'}
        } catch (error) {
            if (!(error instanceof KubeException)) throw error
            //409: there is a pod of this name, but another one
            if (error.code === 404 || error.code === 409) return {result: 'gone'}
            if (error.code === 429) return {result: 'refused', message: error.message}
            if (error.code === 500) return {result: 'misconfigured', message: error.message}
            throw error
        }
    }
}

/**
 * The clients for a cluster
 */
export interface KubeCluster {
    /**
     * Everything is allowed to it. Never for what a browser asks
     */
    readonly supervisor: KubeClient
    /**
     * @param token of the account of the gateway, which can do nothing but take the name of somebody else
     * @param person
     */
    person(token: string, person: Person): KubeClient
    /**
     * Break every connection
     */
    destroy(): void
}
