import type {Express, NextFunction, Request, RequestHandler, Response} from 'express'
import {type ApplicationOptions, Component, type Module} from 'lakutata'
import {expressHTTPEntrypoint} from 'lakutata/adapter/express'
import {buildEntrypoints} from 'lakutata/com/entrypoint'
import {randomBytes, randomUUID} from 'node:crypto'
import type {IncomingMessage, Server, ServerResponse} from 'node:http'
import type {AddressInfo} from 'node:net'
import type {Duplex} from 'node:stream'
import type {Role} from 'shared'
import {type Identity, type Permission, PERMISSIONS, permissionsOf} from 'shared/access'
import {Rights} from '../../components/Rights.js'
import {gatewayComponents, type KubeLocation} from '../../config/gateway.js'
import type {AuditSink, KubeAuditEntry} from '../../web/AuditSink.js'
import type {RawRoute, Session, Target, TargetHandler, Ticket, TicketKind} from '../../web/types.js'

/**
 * A session that nobody signed in for
 */
export class StandInSession implements Session {
    public readonly id: string = randomBytes(4).toString('hex')

    public readonly fresh: boolean = true

    /**
     * How often the person did something
     */
    public touched: number = 0

    readonly #end: AbortController = new AbortController()

    constructor(public identity: Identity) {
    }

    public get signal(): AbortSignal {
        return this.#end.signal
    }

    public may(permission: Permission): boolean {
        return PERMISSIONS[permission].roles.includes(this.identity.role)
    }

    public requireFresh(): void {
        //It always is
    }

    public touch(): void {
        this.touched++
    }

    public end(): void {
        this.#end.abort('signedOut')
    }
}

/**
 * Stands in for the sessions, the tickets and the guard, for the tests and for working on the UI. It lets everybody in who
 * reaches it, so it is never part of the image: everything under build/tests is left out of it
 */
export class StandIn {
    /**
     * The sessions by their cookie, "session=<id>"
     */
    public readonly sessions: Map<string, StandInSession> = new Map()

    /**
     * The session of who sends no cookie; undefined: such a request is refused
     */
    public anybody: StandInSession | undefined

    #server: Server | undefined

    readonly #tickets: Map<string, Ticket> = new Map()

    readonly #handlers: Map<string, TargetHandler> = new Map()

    readonly #routes: Map<string, RawRoute> = new Map()

    /**
     * What is done with the entries for the audit log. What it throws keeps them from being confirmed
     */
    public audit: (entry: KubeAuditEntry, confirmed: boolean) => void | Promise<void> = ({session, action, target, result}: KubeAuditEntry): void => {
        console.log(`[audit] ${action} ${target} ${result} (${session.identity.role})`)
    }

    /**
     * The port listened on, when any free one was asked for
     */
    public get port(): number {
        return (this.#server!.address() as AddressInfo).port
    }

    public open(role: Role, name: string = role): StandInSession {
        const session: StandInSession = new StandInSession({id: randomUUID(), name: name, displayName: name, role: role, namespaces: [], emergency: false})
        this.sessions.set(session.id, session)
        return session
    }

    /**
     * Ask for a ticket, as POST /api/tickets does
     */
    public async issue(session: Session, kind: TicketKind, target: Target): Promise<string> {
        const handler: TargetHandler | undefined = this.#handlers.get(target.type)
        if (!handler?.[kind]) throw Object.assign(new Error('There is nothing of this type to open'), {errno: 'E_TARGET_UNKNOWN', statusCode: 404})
        const checked: Target = await handler.check(target, session, kind)
        const id: string = randomBytes(24).toString('base64url')
        this.#tickets.set(id, {kind: kind, target: checked, session: session})
        return id
    }

    /**
     * An application of the gateway alone, behind this door
     * @param kube
     * @param options
     */
    public application(kube: KubeLocation, options: { port?: number, before?(app: Express, module: Module): void | Promise<void>, fallback?: RequestHandler } = {}): ApplicationOptions {
        const [routes, handlers] = [this.#routes, this.#handlers]
        const note = (entry: KubeAuditEntry, confirmed: boolean): void | Promise<void> => this.audit(entry, confirmed)

        class Guard extends Component {
            public mount(prefix: string, route: RawRoute): void {
                routes.set(prefix, route)
            }
        }

        class Tickets extends Component {
            public accept(type: string, handler: TargetHandler): void {
                handlers.set(type, handler)
            }
        }

        class Audit extends Component implements AuditSink {
            public record(entry: KubeAuditEntry): void {
                try {
                    void note(entry, false)
                } catch {
                    //The real one reports it, and goes on
                }
            }

            public async confirm(entry: KubeAuditEntry): Promise<void> {
                await note(entry, true)
            }
        }

        class Shutdown extends Component {
            public readonly stopping: boolean = false
        }

        return {
            id: 'k3nest',
            name: 'k3nest',
            components: {
                log: {level: 'info'},
                shutdown: {class: Shutdown},
                ...gatewayComponents(kube, {directory: '/nonexistent'}),
                //Nobody has any: whoever is let in here has no account
                rights: {class: Rights, file: '/nonexistent/rights.json'},
                guard: {class: Guard},
                tickets: {class: Tickets},
                audit: {class: Audit},
                entrypoint: buildEntrypoints({
                    controllers: [],
                    http: expressHTTPEntrypoint({
                        port: options.port ?? 0,
                        //It lets everybody in
                        host: '127.0.0.1',
                        before: async (app: Express, {module, server}): Promise<void> => {
                            await options.before?.(app, module)
                            this.install(app, server as Server)
                        },
                        ...(options.fallback ? {fallback: options.fallback} : {})
                    })
                })
            },
            bootstrap: ['gateway', 'entrypoint']
        }
    }

    protected install(app: Express, server: Server): void {
        this.#server = server
        app.use((request: Request, response: Response, next: NextFunction): void => {
            const [path] = request.url.split('?')
            if (!path.startsWith('/api/')) return next()
            response.setHeader('X-K3nest', '1')
            const session: StandInSession | undefined = this.sessionOf(request)
            if (!session) return this.answer(response, 401, {errno: 'E_SIGN_IN', errMsg: 'Sign in first', params: {}, data: null})
            for (const [prefix, route] of this.#routes) if (path === prefix || path.startsWith(`${prefix}/`)) return void route.handle(request, response, session)
            if (path === '/api/session') return this.answer(response, 200, {errno: null, errMsg: null, params: {}, data: {identity: session.identity, permissions: permissionsOf(session.identity.role)}})
            if (path === '/api/tickets' && request.method === 'POST') return void this.ticket(request, response, session)
            if (path.startsWith('/api/download/')) return void this.download(path, request, response, session)
            next()
        })
        server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
            socket.on('error', (): unknown => socket.destroy())
            const ticket: Ticket | undefined = this.redeem(request.url?.match(/^\/api\/channel\/([\w-]+)$/)?.[1], 'channel')
            if (!ticket) return void socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n')
            void this.#handlers.get(ticket.target.type)!.channel!(ticket, request, socket, head)
        })
    }

    protected sessionOf(request: IncomingMessage): StandInSession | undefined {
        const id: string | undefined = request.headers.cookie?.match(/(?:^|; )session=(\w+)/)?.[1]
        const session: StandInSession | undefined = id ? this.sessions.get(id) : this.anybody
        return session?.signal.aborted ? undefined : session
    }

    protected redeem(id: string | undefined, kind: TicketKind): Ticket | undefined {
        const ticket: Ticket | undefined = this.#tickets.get(id ?? '')
        this.#tickets.delete(id ?? '')
        return ticket?.kind === kind && !ticket.session.signal.aborted ? ticket : undefined
    }

    protected answer(response: ServerResponse, status: number, body: object): void {
        response.writeHead(status, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'}).end(JSON.stringify(body))
    }

    protected async ticket(request: IncomingMessage, response: ServerResponse, session: StandInSession): Promise<void> {
        try {
            const chunks: Buffer[] = []
            for await (const chunk of request) chunks.push(chunk as Buffer)
            const {kind, target} = JSON.parse(Buffer.concat(chunks).toString()) as { kind: TicketKind, target: Target }
            const ticket: string = await this.issue(session, kind, target)
            this.answer(response, 200, {errno: null, errMsg: null, params: {}, data: {ticket: ticket, expiresAt: new Date(Date.now() + 30000).toISOString()}})
        } catch (error) {
            const {errno = 'E_UNKNOWN', statusCode = 500, message, params = {}} = error as Error & { errno?: string, statusCode?: number, params?: object }
            this.answer(response, statusCode, {errno: errno, errMsg: message, params: params, data: null})
        }
    }

    protected async download(path: string, request: IncomingMessage, response: ServerResponse, session: StandInSession): Promise<void> {
        const ticket: Ticket | undefined = this.redeem(path.split('/')[3], 'download')
        if (!ticket || ticket.session !== session) return this.answer(response, 401, {errno: 'E_SIGN_IN', errMsg: 'Sign in first', params: {}, data: null})
        await this.#handlers.get(ticket.target.type)!.download!(ticket, request, response)
    }
}
