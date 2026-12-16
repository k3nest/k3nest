import {Component, DTO, type IInterfaceListener, type IListeningAddress, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import type {Express, NextFunction, Request, Response} from 'express'
import {createServer as createHTTPServer, type IncomingMessage, type Server as HTTPServer, type ServerResponse} from 'node:http'
import {type AddressInfo, type BlockList, createServer, type Server, type Socket} from 'node:net'
import {createServer as createTLSServer, type Server as TLSServer, type TLSSocket} from 'node:tls'
import type {SessionView} from 'shared/access'
import type {Certificates} from '../components/Certificates.js'
import type {Tickets} from '../components/Tickets.js'
import {Allowance} from '../lib/allowance.js'
import {type Place, type PlaceLimits, Places} from '../lib/places.js'
import type {Guard} from './Guard.js'
import {contains, networks, plainAddress} from './peer.js'
import {staticPages, UI_DIRECTORY, type StaticPages} from './staticPages.js'
import type {Session} from './types.js'
import {UpgradeRouter} from './UpgradeRouter.js'

/**
 * How long a connection has to say what it is, in milliseconds
 */
const PATIENCE: number = 10000

/**
 * The connections at the same time. Each takes a file descriptor of the process that owns the virtual machines. Behind some
 * Docker installations everybody comes from one address, so its limit is far above what a few browsers need; nobody is
 * turned away at it: see Places
 */
const CONNECTIONS: PlaceLimits = {strangers: 500, address: 400, people: 500, person: 100, reserved: 100}

/**
 * The first byte of TLS
 */
const HANDSHAKE: number = 0x16

/**
 * What every answer says. The pages have a policy of their own
 */
const HEADERS: Readonly<Record<string, string>> = {
    //Without it an answer is not from here, but from a reverse proxy or a hotel network
    'X-K3nest': '1',
    'Content-Security-Policy': 'default-src \'none\'; base-uri \'none\'; form-action \'none\'; frame-ancestors \'none\'; sandbox',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'same-origin',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin'
    //No Strict-Transport-Security: it holds for all the ports of a host, the applications of the cluster on 80 included
}

/**
 * Who is at the other end of a connection, for as long as it is open
 * @param socket
 */
function peerKey(socket: Socket): string {
    return `${socket.remoteAddress} ${socket.remotePort} ${socket.localAddress}`
}

/**
 * The address the UI listens on: beyond the machine itself only where the cluster runs, behind the port Docker publishes. The
 * sign-in protects it there from the first moment, as the first account takes a link of the k3nest command
 * @param cluster
 */
export function listeningAddress(cluster: boolean): string {
    return cluster ? '0.0.0.0' : '127.0.0.1'
}

/**
 * The front door of the UI: one port, for HTTP; or, where UI_TLS turns it on, for HTTPS, and then HTTP is sent there. It accepts
 * the connections and gives them to the HTTP server of the entrypoint, which does not listen by itself.
 *
 * A door that cannot open is reported and stays closed: the cluster does not depend on it
 */
export class Front extends Component implements IInterfaceListener {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('guard')
    protected readonly guard: Guard

    @Inject('tickets')
    protected readonly tickets: Tickets

    @Inject('certificates')
    protected readonly certificates: Certificates

    @Configurable(DTO.String().required())
    protected readonly host: string

    @Configurable(DTO.Number().port().allow(0).required())
    protected readonly wantedPort: number

    /**
     * The port people open the UI at, where Docker publishes it under another one; 0 for the same
     */
    @Configurable(DTO.Number().port().allow(0))
    protected readonly publicPort: number = 0

    /**
     * The ports people reach the applications of the cluster at, for the links to them
     */
    @Configurable(DTO.Object({http: DTO.Number().port(), https: DTO.Number().port()}))
    protected readonly ingress: SessionView['ingress'] = {http: 80, https: 443}

    /**
     * The networks nothing is accepted from: the nodes, the pods, the overlay network
     */
    @Configurable(DTO.Array(DTO.String()))
    protected readonly refused: string[] = []

    /**
     * The build of the ui package
     */
    @Configurable(DTO.String())
    protected readonly pagesDirectory: string = UI_DIRECTORY

    /**
     * How long nothing may move on a connection of somebody who is not signed in, in milliseconds: an answer that is not read
     * stays in memory. The guard gives more time to who is
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly stalled: number = 15000

    /**
     * Why the door stays closed, whatever happens
     */
    @Configurable(DTO.String().allow(''))
    protected readonly closedBecause: string = ''

    #pages: StaticPages | undefined

    #door: Server | undefined

    #tls: TLSServer | undefined

    #refused: BlockList

    readonly #places: Places = new Places(CONNECTIONS, (address: string, strangers: number): void => this.reportFull(address, strangers))

    /**
     * The places of the connections, by who is at the other end: TLS gives a connection another object
     */
    readonly #connections: Map<string, Place> = new Map()

    /**
     * The answer each connection waits for
     */
    readonly #answers: WeakMap<Socket, ServerResponse> = new WeakMap()

    /**
     * The connections whose next request waits until the answer before it is on its way
     */
    readonly #waiting: WeakSet<Socket> = new WeakSet()

    readonly #reports: Allowance = new Allowance(1)

    protected async init(): Promise<void> {
        this.#refused = networks(this.refused)
    }

    protected async destroy(): Promise<void> {
        await this.close()
    }

    /**
     * What the pages are told about where they are: their build, and the ports of the applications
     */
    public get served(): Pick<SessionView, 'build' | 'ingress' | 'outside'> {
        //The applications of a cluster elsewhere are not behind the ports of this container
        return {build: this.#pages?.build ?? '', ...this.outside ? {ingress: {http: 80, https: 443}, outside: this.outside} : {ingress: this.ingress}}
    }

    /**
     * The address of the cluster, when it is one k3nest did not make
     */
    public outside: string | undefined

    /**
     * The connections there are
     */
    public get connections(): number {
        return this.#places.size
    }

    /**
     * An address people can open a page at, as well as it can be known here
     * @param path
     */
    public url(path: string): string {
        const {hostname, enabled} = this.certificates
        const host: string = hostname.includes(':') ? `[${hostname}]` : hostname
        //Of a reverse proxy only the name is known; without a name it is this machine
        if (!enabled && this.guard.behindProxy && hostname !== 'localhost') return `https://${host}${path}`
        const port: number | undefined = this.publicPort || this.port
        return `${enabled ? 'https' : 'http'}://${host}${port === (enabled ? 443 : 80) ? '' : `:${port}`}${path}`
    }

    /**
     * Set the order in which a request is looked at: one at a time, the headers, the guard with the raw routes and the
     * downloads, and only then the bodies and the actions. Nothing is compressed on the way: it takes memory and a processor
     * for each answer, and who asks decides how many there are. The pages are compressed when they are built, and Kubernetes
     * compresses its own answers
     * @param app
     * @param server
     */
    public async install(app: Express, server: HTTPServer): Promise<void> {
        app.disable('x-powered-by')
        server.timeout = this.stalled
        this.guard.onRecognised((request: IncomingMessage, {identity}: Session): void => {
            const place: Place | undefined = this.#connections.get(peerKey(request.socket))
            if (place) this.#places.recognise(place, identity.id, identity.role === 'administrator')
        })
        app.use((request: Request, response: Response, next: NextFunction): void => this.inOrder(request, response, next))
        app.use((_request: Request, response: Response, next: NextFunction): void => {
            response.set(HEADERS)
            next()
        })
        app.use('/api', (request: Request, response: Response, next: NextFunction): void => {
            response.set('Cache-Control', 'no-store')
            void this.guard.handle(request, response, next)
        })
        app.get('/ca.crt', (_request: Request, response: Response, next: NextFunction): void => {
            const {authority} = this.certificates
            if (!authority) return next()
            response.set({'Content-Type': 'application/x-x509-ca-cert', 'Content-Disposition': 'attachment; filename="k3nest-ca.crt"', 'Cache-Control': 'no-store'}).send(authority.toString())
        })
        const router: UpgradeRouter = new UpgradeRouter(this.guard, this.tickets, this.log)
        server.on('upgrade', (request: IncomingMessage, socket: Socket, head: Buffer): void => {
            //Behind a request that has no answer yet, the two would be mixed up on the connection
            if (this.isAnswering(socket)) return void socket.destroy()
            //It may be silent for as long as it likes: whoever takes it over looks after it
            socket.setTimeout(0)
            void router.route(request, socket, head)
        })
        this.#pages = await staticPages(this.pagesDirectory).catch((error: Error): undefined => {
            this.log.error('The pages of the UI cannot be read: %s', error.message)
            return undefined
        })
    }

    /**
     * Answer the requests of a connection one after the other. A browser waits for each answer before it asks again; who sends
     * many at once gets nothing done faster, but each of them would take its memory, whether the answers are read or not
     * @param request
     * @param response
     * @param next
     */
    protected inOrder(request: IncomingMessage, response: ServerResponse, next: () => void): void {
        const {socket} = request
        const go = (): void => {
            this.#answers.set(socket, response)
            next()
        }
        if (!this.isAnswering(socket)) return go()
        const before: ServerResponse = this.#answers.get(socket)!
        //The answer may be complete and only its end not noted yet, when the next request is fast
        if (!before.writableEnded || this.#waiting.has(socket)) return void socket.destroy()
        this.#waiting.add(socket)
        before.once('close', (): void => {
            this.#waiting.delete(socket)
            if (!socket.destroyed) go()
        })
    }

    protected isAnswering(socket: Socket): boolean {
        const answer: ServerResponse | undefined = this.#answers.get(socket)
        return !!answer && !answer.destroyed && !answer.writableFinished
    }

    /**
     * Answer what is not an action with the pages of the UI
     * @param request
     * @param response
     * @param next
     */
    public serve(request: Request, response: Response, next: NextFunction): void {
        if (this.#pages) return void this.#pages.handler(request, response, next)
        response.status(503).set('Cache-Control', 'no-store').type('text').send('The pages of the UI cannot be read, see the log of the container')
    }

    /**
     * Open the door for a server
     * @param server
     */
    public async open(server: HTTPServer): Promise<void> {
        if (this.closedBecause) return this.log.error('The management UI stays closed: %s', this.closedBecause)
        //A server that does not listen itself would never end the connections that say nothing: Node.js starts to watch them
        //when it listens
        server.emit('listening')
        if (this.certificates.enabled) {
            this.certificates.addListener('changed', (): void => {
                if (this.#tls) this.#tls.setSecureContext(this.certificates.context!)
                else void this.listen(this.secure(server))
            })
            //A certificate may still come, such as the files of the person
            if (!this.certificates.context) return this.log.error('The management UI stays closed until it has a certificate: %s', this.certificates.failure)
            return this.listen(this.secure(server))
        }
        return this.listen((socket: Socket): void => void server.emit('connection', socket))
    }

    /**
     * Take the connections apart: TLS goes to the server, the rest is told to use it
     * @param server
     */
    protected secure(server: HTTPServer): (socket: Socket) => void {
        const tls: TLSServer = createTLSServer({...this.certificates.context, ALPNProtocols: ['http/1.1'], handshakeTimeout: PATIENCE})
        tls.on('secureConnection', (socket: TLSSocket): void => {
            const place: Place | undefined = this.#connections.get(peerKey(socket))
            //It had to leave during the handshake
            if (!place) return void socket.destroy()
            place.socket = socket
            server.emit('connection', socket)
        })
        //A handshake that fails or takes too long: nothing closes the connection otherwise
        tls.on('tlsClientError', (_error: Error, socket: TLSSocket): void => void socket.destroy())
        this.#tls = tls
        const plain: HTTPServer = createHTTPServer({headersTimeout: PATIENCE, requestTimeout: PATIENCE, connectionsCheckingInterval: 2000}, (request: IncomingMessage, response: ServerResponse): void => this.redirect(request, response))
        plain.emit('listening')
        return (socket: Socket): void => {
            socket.setTimeout(PATIENCE, (): void => void socket.destroy())
            const look = (): void => {
                const first: Buffer | null = socket.read(1)
                //Closed without a word
                if (!first) return
                socket.off('readable', look)
                socket.setTimeout(0)
                socket.unshift(first)
                ;(first[0] === HANDSHAKE ? tls : plain).emit('connection', socket)
            }
            socket.on('readable', look)
        }
    }

    protected redirect(request: IncomingMessage, response: ServerResponse): void {
        const {host} = request.headers
        //What was sent with a body has been read by others already: it is not repeated
        const moved: boolean = !!host && /^[\w.:[\]-]+$/.test(host) && (request.method === 'GET' || request.method === 'HEAD')
        response.writeHead(moved ? 308 : 400, {'X-K3nest': '1', 'Cache-Control': 'no-store', Connection: 'close', ...(moved ? {Location: `https://${host}${request.url}`} : {})}).end()
    }

    protected async listen(accept: (socket: Socket) => void): Promise<void> {
        //Without TLS a client may close its side once it has sent the request
        const door: Server = createServer({noDelay: true, keepAlive: true, allowHalfOpen: !this.certificates.enabled}, (socket: Socket): void => {
            socket.on('error', (): void => void socket.destroy())
            if (this.refuses(socket) || !this.letIn(socket)) return void socket.destroy()
            accept(socket)
        })
        this.#door = door
        try {
            await new Promise<void>((resolve: () => void, reject: (error: Error) => void): void => {
                door.once('error', reject).listen(this.wantedPort, this.host, (): void => {
                    door.off('error', reject)
                    resolve()
                })
            })
        } catch (error) {
            this.#door = undefined
            return this.log.error('The management UI stays closed: %s', (error as Error).message)
        }
        door.on('error', (error: Error): void => this.log.error('Management UI: %s', error.message))
        this.log.info('Management UI on %s port %d%s', this.host, this.port, this.certificates.enabled ? ', with HTTPS' : ', over HTTP: what is typed and shown crosses the network as it is. UI_TLS turns HTTPS on')
    }

    /**
     * Give a connection its place, until it ends
     * @param socket
     */
    protected letIn(socket: Socket): boolean {
        const key: string = peerKey(socket)
        const address: string = plainAddress(socket.remoteAddress)
        const place: Place | undefined = address ? this.#places.take(socket, address, this.guard.isProxy(address)) : undefined
        if (!place) {
            if (address && this.#reports.take('proxy')) this.log.warn('Management UI: full, with %d connections. One of the reverse proxy %s was refused', this.#places.size, address)
            return false
        }
        this.#connections.set(key, place)
        socket.once('close', (): void => {
            this.#places.give(place)
            if (this.#connections.get(key) === place) this.#connections.delete(key)
        })
        return true
    }

    protected reportFull(address: string, strangers: number): void {
        for (const {over} of this.#reports.settle()) this.log.warn('Management UI: %d more connections had to leave', over)
        if (this.#reports.take('full')) this.log.warn('Management UI: full, with %d connections of people who are not signed in. The oldest have to leave, now one from %s; who is signed in is not concerned', strangers, address)
    }

    /**
     * Whether a connection comes from the nodes or their pods: they may run anybody's code. The firewall of the bridge keeps
     * them out too
     * @param socket
     */
    protected refuses(socket: Socket): boolean {
        const address: string = plainAddress(socket.remoteAddress)
        if (!contains(this.#refused, address) && !contains(this.#refused, plainAddress(socket.localAddress))) return false
        if (this.#reports.take('refused')) this.log.warn('Management UI: refused a connection from %s. It is not for the nodes, the pods and the overlay network', address)
        return true
    }

    // -------------------------------------------------------------------- what the entrypoint expects of who listens for it

    public readonly networkInterface: { name: string | undefined, loopback: boolean } = {name: undefined, loopback: false}

    public readonly enforced: boolean = true

    public readonly reason: string | undefined = undefined

    public get port(): number | undefined {
        return (this.#door?.address() as AddressInfo | null | undefined)?.port
    }

    public get addresses(): IListeningAddress[] {
        return this.port === undefined ? [] : [{address: this.host, family: 'IPv4', port: this.port}]
    }

    public get listening(): boolean {
        return this.#door?.listening ?? false
    }

    public get closed(): boolean {
        return !this.listening
    }

    /**
     * Accept no more connections. Those there are belong to the server
     */
    public async close(): Promise<void> {
        const door: Server | undefined = this.#door
        this.#door = undefined
        door?.close()
    }
}
