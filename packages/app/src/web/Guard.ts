import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import type {IncomingMessage, ServerResponse} from 'node:http'
import type {BlockList} from 'node:net'
import {KEY_HEADER, PERMISSIONS, POLLING_HEADER} from 'shared/access'
import type {AccessTokens} from '../components/AccessTokens.js'
import type {Audit} from '../components/Audit.js'
import type {Sessions} from '../components/Sessions.js'
import type {Tickets} from '../components/Tickets.js'
import {AccessException} from '../exceptions/AccessException.js'
import {contains, networks, type Peer, peerOf, sessionCookie} from './peer.js'
import {refuse} from './responder.js'
import type {RawRoute, Session, TargetHandler, Ticket} from './types.js'

/**
 * Everything of the API that answers without a session. The rest is refused, whether it exists or not
 */
const PUBLIC: ReadonlySet<string> = new Set(['GET /api/setup', 'GET /api/brand', 'POST /api/session', 'POST /api/enter'])

const READS: ReadonlySet<string> = new Set(['GET', 'HEAD'])

/**
 * The size of a body somebody may send who is not signed in
 */
const PUBLIC_BODY: number = 16 * 1024

/**
 * How long nothing may move on a connection whose request has passed the door
 */
const PATIENCE: number = 120000

/**
 * How long a call has to end once its token opens nothing any more
 */
const ENDING: number = 2000

const WITH_TICKET: RegExp = /^\/api\/(channel|download)\/([\w-]{1,100})$/

/**
 * What a request proved
 */
export interface Access {
    session: Session
    /**
     * When it came with a ticket in the place of the key
     */
    ticket?: Ticket
}

/**
 * Where a request keeps the number its session is found by. Not the session: lakutata gives the actions a proxy of the request
 * and of everything that is read from it
 */
const NUMBER: unique symbol = Symbol('number')

type Numbered = IncomingMessage & { [NUMBER]?: number }

function pathOf(request: IncomingMessage): string {
    //Express takes the path a handler is mounted at off the url, and keeps the whole one here
    return ((request as { originalUrl?: string }).originalUrl ?? request.url ?? '').split('?')[0]
}

/**
 * The one door of the API. It stands in front of everything else that answers under /api: the actions, the raw routes and the
 * WebSockets, which no middleware of the actions would see
 */
export class Guard extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('sessions')
    protected readonly sessions: Sessions

    @Inject('tickets')
    protected readonly tickets: Tickets

    @Inject('audit')
    protected readonly audit: Audit

    @Inject('accessTokens')
    protected readonly tokens: AccessTokens

    /**
     * The reverse proxies whose headers are believed: addresses and networks
     */
    @Configurable(DTO.Array(DTO.String()))
    protected readonly trustedProxies: string[] = []

    /**
     * How long the body of somebody may take who is not signed in, in milliseconds
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly publicPatience: number = 10000

    #proxies: BlockList

    readonly #routes: Map<string, RawRoute> = new Map()

    /**
     * The sessions of the requests that are being answered
     */
    readonly #admitted: Map<number, Session> = new Map()

    #count: number = 0

    /**
     * Told when a request has shown whom its connection belongs to
     */
    #recognised: (request: IncomingMessage, session: Session) => void = (): void => undefined

    protected async init(): Promise<void> {
        this.#proxies = networks(this.trustedProxies)
    }

    /**
     * Be told when a request has shown whom its connection belongs to
     * @param recognised
     */
    public onRecognised(recognised: (request: IncomingMessage, session: Session) => void): void {
        this.#recognised = recognised
    }

    /**
     * Whether people come through a reverse proxy
     */
    public get behindProxy(): boolean {
        return this.trustedProxies.length > 0
    }

    /**
     * Whether an address is the one of a reverse proxy whose headers are believed
     * @param address
     */
    public isProxy(address: string): boolean {
        return contains(this.#proxies, address)
    }

    /**
     * Answer the requests under a path as they come, once they have passed the door
     * @param prefix such as /api/k8s
     * @param route
     */
    public mount(prefix: string, route: RawRoute): void {
        if (!/^\/api(\/[a-z0-9-]+)+$/.test(prefix) || this.#routes.has(prefix)) throw new Error(`Nothing can be mounted at ${prefix}`)
        this.#routes.set(prefix, route)
    }

    /**
     * Who sent a request
     * @param request
     */
    public peer(request: IncomingMessage): Peer {
        return peerOf(request, this.#proxies)
    }

    /**
     * The session of a request that has passed the door
     * @param request
     */
    public sessionOf(request: IncomingMessage): Session | undefined {
        return this.#admitted.get((request as Numbered)[NUMBER] ?? 0)
    }

    /**
     * Who a request belongs to: for HTTP and for the WebSockets. The cookie alone is never enough, as the applications of the
     * cluster on the same host get it too. With it comes the key of the page, or a ticket where the browser cannot send a
     * header; the ticket is used up by this
     * @param request
     */
    public authenticate(request: IncomingMessage): Access | undefined {
        const cookie: string | undefined = sessionCookie(request, this.peer(request))
        const session: Session | undefined = cookie ? this.sessions.byCookie(cookie) : undefined
        if (!session) return undefined
        const access: Access | undefined = this.prove(request, session)
        if (access) this.#recognised(request, session)
        return access
    }

    protected prove(request: IncomingMessage, session: Session): Access | undefined {
        const [, kind, id] = WITH_TICKET.exec(pathOf(request)) ?? []
        if (kind === 'channel' || kind === 'download') {
            const ticket: Ticket | undefined = this.tickets.redeem(id, kind, session)
            return ticket && {session: session, ticket: ticket}
        }
        const key: string | string[] | undefined = request.headers[KEY_HEADER.toLowerCase()]
        return typeof key === 'string' && this.sessions.hasKey(session, key) ? {session: session} : undefined
    }

    /**
     * Refuse what a page of another site sends
     * @param request
     * @param required whether the browser always says where the page is from
     */
    public checkOrigin(request: IncomingMessage, required: boolean = false): void {
        const {origin, 'sec-fetch-site': site} = request.headers
        if (typeof site === 'string' && site !== 'same-origin') throw new AccessException('E_ORIGIN')
        const peer: Peer = this.peer(request)
        if (origin === undefined ? !required : origin.toLowerCase() === peer.origin) return
        //The right page, but opened over HTTPS that ends before k3nest, at something whose word is not taken
        throw new AccessException(!peer.secure && origin?.toLowerCase() === `https://${peer.host.toLowerCase()}` ? 'E_PROXY' : 'E_ORIGIN')
    }

    /**
     * Let a request under /api through, answer it here, or refuse it
     * @param request
     * @param response
     * @param next
     */
    public async handle(request: IncomingMessage, response: ServerResponse, next: () => void): Promise<void> {
        try {
            const path: string = pathOf(request)
            const method: string = request.method ?? ''
            const open: boolean = PUBLIC.has(`${method} ${path.replace(/\/$/, '')}`)
            const route: RawRoute | undefined = this.routeOf(path)
            if (!READS.has(method)) {
                this.checkOrigin(request)
                this.checkBody(request, open, route)
            }
            if (open) {
                this.hurry(request, response)
                return next()
            }
            //The ticket of a WebSocket is good for an upgrade only, that of a download for one GET: neither is used up here
            if (WITH_TICKET.test(path) && (method !== 'GET' || !path.startsWith('/api/download/'))) throw new AccessException('E_SIGN_IN')
            const access: Access | undefined = this.authenticate(request)
            if (!access) throw new AccessException('E_SIGN_IN')
            this.admit(request, response, access.session)
            request.socket.setTimeout(PATIENCE)
            if (access.ticket) return await this.download(access.ticket, request, response)
            if (!request.headers[POLLING_HEADER.toLowerCase()]) access.session.touch()
            if (!route) return next()
            this.permit(access.session, route.permission, request)
            request.url = (request as { originalUrl?: string }).originalUrl ?? request.url
            await route.handle(request, response, access.session)
        } catch (error) {
            //A raw handler may fail in the middle of its answer: there is nobody left to tell then
            if (response.headersSent || response.destroyed) {
                this.log.debug('An answer broke off: %s', (error as Error)?.message)
                return void response.destroy()
            }
            this.refused(error, request)
            //A stranger does not get to send the rest of a large body
            if (!this.sessionOf(request) && !READS.has(request.method ?? '')) response.setHeader('Connection', 'close')
            refuse(response, error, this.log)
        }
    }

    /**
     * Let the program of an AI through, which comes with a token and no browser. The token opens nothing else: the pages and their API take
     * a session
     * @param request
     * @param response
     * @param next
     */
    public async handleProgram(request: IncomingMessage, response: ServerResponse, next: () => void): Promise<void> {
        try {
            const session: Session | undefined = await this.tokens.sessionOf(request.headers.authorization)
            if (response.destroyed) return
            if (!session) {
                //Not read, so it must not stay on the connection as if it were the next request
                response.writeHead(401, {'WWW-Authenticate': 'Bearer', 'Content-Type': 'application/json', Connection: 'close'}).end(JSON.stringify({error: 'unauthorized', error_description: 'A token of k3nest is needed, and this is none, or none that holds any more'}))
                return
            }
            this.#recognised(request, session)
            this.admit(request, response, session)
            request.socket.setTimeout(PATIENCE)
            //What is called ends by itself and says so. A stream that only listens would stay open
            const end = (): void => void setTimeout((): void => void (response.writableEnded || response.destroy()), ENDING).unref()
            session.signal.addEventListener('abort', end)
            response.once('close', (): void => session.signal.removeEventListener('abort', end))
            next()
        } catch (error) {
            refuse(response, error, this.log)
        }
    }

    /**
     * Close the connection of a stranger whose body takes too long: while it waits, it has a place at the door
     * @param request
     * @param response
     */
    protected hurry(request: IncomingMessage, response: ServerResponse): void {
        const timer: NodeJS.Timeout = setTimeout((): void => void (request.complete || request.destroy()), this.publicPatience).unref()
        response.once('close', (): void => clearTimeout(timer))
    }

    /**
     * Throw unless a session has a permission, and the password was typed recently where that takes it
     * @param session
     * @param permission
     * @param request
     */
    public permit(session: Session, permission: RawRoute['permission'], request: IncomingMessage): void {
        if (session.signal.aborted) throw new AccessException('E_SIGN_IN')
        if (this.sessions.mustChangePassword(session)) throw new AccessException('E_PASSWORD_CHANGE')
        if (!session.may(permission)) throw new AccessException('E_FORBIDDEN', {permission: permission})
        const {fresh} = PERMISSIONS[permission]
        if (fresh === 'always' || (fresh === 'write' && !READS.has(request.method ?? ''))) session.requireFresh()
    }

    /**
     * Note in the audit log that somebody was refused what their role does not allow. Having to sign in, or to type the
     * password again, is nothing to note
     * @param error
     * @param request
     * @param tool what the program of an AI asked for: the path is the same for all
     */
    public refused(error: unknown, request: IncomingMessage, tool?: string): void {
        if (!(error instanceof AccessException) || !['E_FORBIDDEN', 'E_ORIGIN', 'E_PROXY'].includes(error.errno)) return
        //The path of a ticket is a secret
        const path: string = WITH_TICKET.test(pathOf(request)) ? '/api/channel' : pathOf(request)
        this.audit.record({action: 'request', result: 'refused', reason: error.errno, session: this.sessionOf(request), address: this.peer(request).address, target: tool ? `${path} ${tool}` : `${request.method} ${path}`})
    }

    protected admit(request: IncomingMessage, response: ServerResponse, session: Session): void {
        const number: number = ++this.#count
        ;(request as Numbered)[NUMBER] = number
        this.#admitted.set(number, session)
        response.once('close', (): void => void this.#admitted.delete(number))
    }

    protected routeOf(path: string): RawRoute | undefined {
        for (const [prefix, route] of this.#routes) if (path === prefix || path.startsWith(`${prefix}/`)) return route
        return undefined
    }

    /**
     * A form can be sent by any site without asking the browser, JSON cannot
     * @param request
     * @param open whether nobody has to be signed in
     * @param route
     */
    protected checkBody(request: IncomingMessage, open: boolean, route: RawRoute | undefined): void {
        const length: number = Number(request.headers['content-length'] ?? 0)
        if (!open && !length && request.headers['transfer-encoding'] === undefined) return
        const type: string = (request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase()
        if (!(route?.mediaTypes ?? ['application/json']).includes(type)) throw new AccessException('E_JSON_ONLY')
        if (open && (!length || length > PUBLIC_BODY)) throw new AccessException('E_BODY')
    }

    protected async download(ticket: Ticket, request: IncomingMessage, response: ServerResponse): Promise<void> {
        const handler: TargetHandler = this.tickets.handler(ticket.target.type)
        const {signal} = ticket.session
        const end = (): void => void response.destroy()
        signal.addEventListener('abort', end, {once: true})
        response.once('close', (): void => signal.removeEventListener('abort', end))
        await handler.download!(ticket, request, response)
    }
}
