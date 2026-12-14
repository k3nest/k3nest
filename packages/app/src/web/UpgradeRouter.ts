import type {ILogger} from 'lakutata'
import type {IncomingMessage} from 'node:http'
import type {Socket} from 'node:net'
import type {Tickets} from '../components/Tickets.js'
import {AccessException} from '../exceptions/AccessException.js'
import type {Access, Guard} from './Guard.js'
import {describe} from './responder.js'
import type {Ticket} from './types.js'

const CHANNEL: RegExp = /^\/api\/channel\/[\w-]{1,100}$/

/**
 * How long a channel has to say goodbye once its session has ended
 */
const FAREWELL: number = 1000

const REASONS: Readonly<Record<number, string>> = {400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 500: 'Internal Server Error'}

/**
 * Hands a WebSocket to whoever handles its target. The only one to look at the upgrades: they go around Express and all its
 * middlewares, so everything is checked here again, by the same guard. The browser tells a page nothing about a refusal, which
 * is why the tickets are checked when they are asked for
 */
export class UpgradeRouter {

    constructor(protected readonly guard: Guard, protected readonly tickets: Tickets, protected readonly log: ILogger) {
    }

    /**
     * The listener of the upgrade event of the server
     * @param request
     * @param socket
     * @param head what came after the request
     */
    public async route(request: IncomingMessage, socket: Socket, head: Buffer): Promise<void> {
        //What was answered on this connection before
        const written: number = socket.bytesWritten
        socket.on('error', (): void => void socket.destroy())
        try {
            if (!CHANNEL.test(request.url ?? '') || request.headers.upgrade?.toLowerCase() !== 'websocket') return this.refuse(socket, 404)
            this.guard.checkOrigin(request, true)
            const access: Access | undefined = this.guard.authenticate(request)
            if (!access?.ticket) throw new AccessException('E_SIGN_IN')
            this.hold(access.ticket, socket)
            await this.tickets.handler(access.ticket.target.type).channel!(access.ticket, request, socket, head)
        } catch (error) {
            this.guard.refused(error, request)
            const {status} = describe(error, this.log)
            //Once the handler has answered, this is no longer HTTP
            if (socket.bytesWritten > written) return void socket.destroy()
            this.refuse(socket, status)
        }
    }

    /**
     * Close a socket with its session
     * @param ticket
     * @param socket
     */
    protected hold(ticket: Ticket, socket: Socket): void {
        const {signal} = ticket.session
        const end = (): void => void setTimeout((): void => void socket.destroy(), FAREWELL).unref()
        signal.addEventListener('abort', end, {once: true})
        socket.once('close', (): void => signal.removeEventListener('abort', end))
    }

    protected refuse(socket: Socket, status: number): void {
        socket.end(`HTTP/1.1 ${status} ${REASONS[status] ?? 'Error'}\r\nX-K3nest: 1\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`)
        setTimeout((): void => void socket.destroy(), FAREWELL).unref()
    }
}
