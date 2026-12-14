import {Component} from 'lakutata'
import {generateSecret} from 'lakutata/security'
import {PERMISSIONS} from 'shared/access'
import {AccessException} from '../exceptions/AccessException.js'
import {UnknownTargetException} from '../exceptions/UnknownTargetException.js'
import {Allowance} from '../lib/allowance.js'
import {elapsed, type Moment, moment} from '../lib/clock.js'
import type {Session, Target, TargetHandler, Ticket, TicketKind} from '../web/types.js'

const LIFE: number = 30000

/**
 * The tickets a session may have at the same time
 */
const LIMIT: number = 40

/**
 * Those one person may ask for within a minute. For some of them Kubernetes is asked first, so this limits that too
 */
const ASKED: number = 240

interface Issued extends Ticket {
    readonly issuedAt: Moment
}

/**
 * One-use permissions for what cannot send the key of the session: WebSockets and downloads. The URL has the ticket only;
 * what it opens was checked when it was asked for, where a refusal can say why
 */
export class Tickets extends Component {
    readonly #handlers: Map<string, TargetHandler> = new Map()

    readonly #tickets: Map<string, Issued> = new Map()

    readonly #asked: Allowance = new Allowance(ASKED)

    /**
     * Handle the targets of a type
     * @param type
     * @param handler
     */
    public accept<T extends Target>(type: string, handler: TargetHandler<T>): void {
        if (this.#handlers.has(type)) throw new Error(`There is a handler for the targets of the type ${type} already`)
        this.#handlers.set(type, handler as unknown as TargetHandler)
    }

    /**
     * The handler of a target, whose ticket was issued by it
     * @param type
     */
    public handler(type: string): TargetHandler {
        return this.#handlers.get(type)!
    }

    /**
     * Issue a ticket, after all the checks
     * @param session
     * @param kind
     * @param target as the browser sent it
     */
    public async issue(session: Session, kind: TicketKind, target: Target): Promise<{ ticket: string, expiresAt: string }> {
        const handler: TargetHandler | undefined = this.#handlers.get(target.type)
        if (!handler?.[kind]) throw new UnknownTargetException('There is nothing of this type to open')
        if (!session.may(handler.permission)) throw new AccessException('E_FORBIDDEN', {permission: handler.permission})
        if (PERMISSIONS[handler.permission].fresh === 'always') session.requireFresh()
        //Before the handler is asked, which may take more than this
        this.forget()
        if (!this.#asked.take(session.identity.id) || this.isFull(session)) throw new AccessException('E_LIMIT')
        const checked: Target = await handler.check(target, session, kind)
        //It may have taken a while
        if (session.signal.aborted) throw new AccessException('E_SIGN_IN')
        if (this.isFull(session)) throw new AccessException('E_LIMIT')
        const id: string = generateSecret()
        this.#tickets.set(id, {kind: kind, target: checked, session: session, issuedAt: moment()})
        return {ticket: id, expiresAt: new Date(Date.now() + LIFE).toISOString()}
    }

    /**
     * Use a ticket. It is gone at once, whatever comes of it
     * @param id
     * @param kind
     * @param session the one of the cookie that came along
     */
    public redeem(id: string, kind: TicketKind, session: Session): Ticket | undefined {
        const ticket: Issued | undefined = this.#tickets.get(id)
        this.#tickets.delete(id)
        return ticket && elapsed(ticket.issuedAt) < LIFE && ticket.kind === kind && ticket.session === session ? ticket : undefined
    }

    protected isFull(session: Session): boolean {
        let own: number = 0
        for (const ticket of this.#tickets.values()) if (ticket.session === session) own++
        return own >= LIMIT
    }

    /**
     * Drop the tickets that are too old, or whose session has ended
     */
    protected forget(): void {
        for (const [id, ticket] of this.#tickets) if (elapsed(ticket.issuedAt) >= LIFE || ticket.session.signal.aborted) this.#tickets.delete(id)
    }
}
