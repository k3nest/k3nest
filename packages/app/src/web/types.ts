import type {IncomingMessage, ServerResponse} from 'node:http'
import type {Duplex} from 'node:stream'
import type {Identity, Permission} from 'shared/access'

/**
 * Why a session ended
 */
export type SessionEnd = 'signedOut' | 'idle' | 'expired' | 'passwordChanged' | 'accessChanged' | 'replaced'

/**
 * Somebody who is signed in. Whatever stays open for longer than a request listens to the signal
 */
export interface Session {
    /**
     * A name for the logs. It opens nothing
     */
    readonly id: string
    /**
     * Read again from the directory every few minutes: take it from here each time, do not keep it
     */
    readonly identity: Identity
    /**
     * Aborted when the session ends, at once, with a SessionEnd as the reason
     */
    readonly signal: AbortSignal
    /**
     * Whether the password was typed in the last minutes
     */
    readonly fresh: boolean

    may(permission: Permission): boolean

    /**
     * Throw unless the password was typed in the last minutes: the UI asks for it and sends the request again
     */
    requireFresh(): void

    /**
     * The person did something, such as typing in a terminal: the session does not end by idleness for another hour
     */
    touch(): void
}

/**
 * What a ticket is for: a WebSocket, or a file to download. Neither can send the key of the session
 */
export type TicketKind = 'channel' | 'download'

/**
 * What a ticket opens. The type says who handles it, the rest is for that handler
 */
export interface Target {
    readonly type: string
    readonly [key: string]: unknown
}

/**
 * Opens one target, once, within 30 seconds, for the session that asked for it
 */
export interface Ticket<T extends Target = Target> {
    readonly kind: TicketKind
    readonly target: T
    readonly session: Session
}

/**
 * Handles the targets of one type: tickets.accept('kube', {...}) while the application starts
 */
export interface TargetHandler<T extends Target = Target> {
    /**
     * Checked when the ticket is asked for, with the fresh sign-in the permission needs
     */
    readonly permission: Permission

    /**
     * Look at a target as the browser sent it, when the ticket is asked for: the only moment a refusal can be explained.
     * Throws an exception with an errno and a statusCode, or returns the target to keep
     */
    check(target: Target, session: Session, kind: TicketKind): T | Promise<T>

    /**
     * Take over a WebSocket: the origin, the cookie and the ticket are checked, nothing has been answered. When the session
     * ends, its signal is aborted; the socket is destroyed a second later if it is still there
     */
    channel?(ticket: Ticket<T>, request: IncomingMessage, socket: Duplex, head: Buffer): void | Promise<void>

    /**
     * Answer a download. The response is destroyed when the session ends
     */
    download?(ticket: Ticket<T>, request: IncomingMessage, response: ServerResponse): void | Promise<void>
}

/**
 * A handler that gets the requests under a path as they come, before the bodies are read:
 * guard.mount('/api/k8s', {...}) while the application starts
 */
export interface RawRoute {
    /**
     * Checked before the handler is called, after the session, and the origin of the writes
     */
    readonly permission: Permission

    /**
     * The media types a body may have; only JSON without it. Never one that a form of another site can send
     */
    readonly mediaTypes?: readonly string[]

    /**
     * request.url is whole, with the path the route is mounted at. What goes on for longer listens to the signal of the session,
     * or uses endingWith(): the session may end while the body comes in
     */
    handle(request: IncomingMessage, response: ServerResponse, session: Session): void | Promise<void>
}
