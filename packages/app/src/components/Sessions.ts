import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {generateSecret} from 'lakutata/security'
import {createHash, timingSafeEqual} from 'node:crypto'
import {setMaxListeners} from 'node:events'
import {type Identity, type Permission, PERMISSIONS, permissionsOf, type SessionView} from 'shared/access'
import {AccessException} from '../exceptions/AccessException.js'
import {elapsed, type Moment, moment} from '../lib/clock.js'
import type {Session, SessionEnd} from '../web/types.js'
import type {Audit} from './Audit.js'
import type {People, Vouched} from './People.js'

const MINUTE: number = 60000

/**
 * How long the password counts as just typed
 */
const FRESH: number = 10 * MINUTE

/**
 * A session without an account: an hour, and no password that could be asked again
 */
const EMERGENCY: { length: number, fresh: number } = {length: 60 * MINUTE, fresh: 15 * MINUTE}

const EMERGENCY_IDENTITY: Identity = {id: 'emergency', name: 'emergency', displayName: 'emergency', role: 'administrator', namespaces: [], emergency: true}

/**
 * How often the sessions are looked at: whether they are over, and whether the person still may
 */
const WATCH: { end: number, identity: number } = {end: 10000, identity: 5 * MINUTE}

/**
 * The sessions somebody may have at the same time, and all together. The oldest ends when there is one more
 */
const LIMIT: { person: number, all: number } = {person: 20, all: 500}

function digest(secret: string): Buffer {
    return createHash('sha256').update(secret).digest()
}

interface ActiveOptions {
    identity: Identity
    key: Buffer
    idle: number
    length: number
    mustChangePassword: boolean
}

class ActiveSession implements Session {
    public readonly id: string = generateSecret().slice(0, 8)

    public identity: Identity

    public readonly mustChangePassword: boolean

    readonly #key: Buffer

    readonly #idle: number

    readonly #length: number

    readonly #end: AbortController = new AbortController()

    readonly #startedAt: Moment = moment()

    #usedAt: Moment = this.#startedAt

    /**
     * When the password was typed, and how long that counts. undefined when it does not any more
     */
    #typed: { at: Moment, for: number } | undefined

    constructor(options: ActiveOptions) {
        this.identity = options.identity
        this.mustChangePassword = options.mustChangePassword
        this.#length = options.length
        this.#typed = {at: this.#startedAt, for: options.identity.emergency ? EMERGENCY.fresh : FRESH}
        this.#key = options.key
        this.#idle = options.idle
        //One for each open stream
        setMaxListeners(0, this.#end.signal)
    }

    public get signal(): AbortSignal {
        return this.#end.signal
    }

    public get fresh(): boolean {
        return this.freshFor > 0
    }

    /**
     * How long the password still counts as just typed, in milliseconds
     */
    public get freshFor(): number {
        return this.#typed ? this.#typed.for - elapsed(this.#typed.at) : 0
    }

    /**
     * How long the session goes on when nothing is done
     */
    public get idleFor(): number {
        return this.#idle ? this.#idle - elapsed(this.#usedAt) : Infinity
    }

    /**
     * How long it goes on at most
     */
    public get endsIn(): number {
        return this.#length - elapsed(this.#startedAt)
    }

    /**
     * Why it is over, although nobody has ended it yet
     */
    public get over(): SessionEnd | undefined {
        return this.endsIn <= 0 ? 'expired' : this.idleFor <= 0 ? 'idle' : undefined
    }

    public may(permission: Permission): boolean {
        return !this.signal.aborted && !this.mustChangePassword && PERMISSIONS[permission].roles.includes(this.identity.role)
    }

    public requireFresh(): void {
        if (!this.fresh) throw new AccessException('E_CONFIRM')
    }

    public touch(): void {
        this.#usedAt = moment()
    }

    /**
     * The password was typed, or no longer counts as typed
     * @param typed
     */
    public confirm(typed: boolean = true): void {
        this.#typed = typed ? {at: moment(), for: FRESH} : undefined
    }

    public hasKey(key: string): boolean {
        return timingSafeEqual(digest(key), this.#key)
    }

    public end(reason: SessionEnd): void {
        this.#end.abort(reason)
    }
}

/**
 * A new session, with the two secrets that open it. They are nowhere else: only their hashes are kept
 */
export interface OpenedSession {
    cookie: string
    key: string
    session: Session
}

/**
 * Who is signed in, in memory only: a restart of the container ends every session. A session needs a cookie and a key kept
 * by the page, as a browser sends the cookies of a host to all its ports, the applications of the cluster included
 */
export class Sessions extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('accounts')
    protected readonly accounts: People

    @Inject('audit')
    protected readonly audit: Audit

    /**
     * How long a session lasts when nothing is done, in milliseconds; 0: until its end
     */
    @Configurable(DTO.Number().integer().min(0))
    protected readonly idle: number = 60 * MINUTE

    /**
     * How long it lasts at most, in milliseconds
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly length: number = 12 * 60 * MINUTE

    /**
     * The sessions by the hash of their cookie, the oldest first
     */
    readonly #sessions: Map<string, ActiveSession> = new Map()

    #timers: NodeJS.Timeout[] = []

    protected async init(): Promise<void> {
        this.accounts.addListener('changed', (id: string, reason: SessionEnd): void => this.endAllOf(id, reason))
        this.#timers = [
            setInterval((): void => this.sweep(), WATCH.end).unref(),
            setInterval((): void => void this.refresh(), WATCH.identity).unref()
        ]
    }

    protected async destroy(): Promise<void> {
        this.#timers.forEach((timer: NodeJS.Timeout): void => clearInterval(timer))
        for (const session of this.#sessions.values()) session.end('expired')
        this.#sessions.clear()
    }

    /**
     * Start a session for somebody the accounts vouch for
     * @param vouched
     * @param options
     * @throws {AccessException} when the account was changed since: the password that was checked, or the role that was read,
     * may not be the one of now
     */
    public open(vouched: Vouched, options: { mustChangePassword?: boolean } = {}): OpenedSession {
        if (!this.accounts.holds(vouched)) throw new AccessException('E_CREDENTIALS')
        return this.start(vouched.identity, options)
    }

    /**
     * Start a session for an hour, without an account
     */
    public openEmergency(): OpenedSession {
        return this.start(EMERGENCY_IDENTITY)
    }

    protected start(identity: Identity, options: { mustChangePassword?: boolean } = {}): OpenedSession {
        const [cookie, key] = [generateSecret(), generateSecret()]
        const session: ActiveSession = new ActiveSession({
            identity: identity,
            key: digest(key),
            idle: this.idle,
            length: identity.emergency ? Math.min(EMERGENCY.length, this.length) : this.length,
            mustChangePassword: options.mustChangePassword ?? false
        })
        const own: ActiveSession[] = [...this.#sessions.values()].filter((other: ActiveSession): boolean => other.identity.id === identity.id)
        if (own.length >= LIMIT.person) this.end(own[0], 'replaced')
        const [oldest] = this.#sessions.values()
        if (this.#sessions.size >= LIMIT.all) this.end(oldest, 'replaced')
        this.#sessions.set(digest(cookie).toString('hex'), session)
        return {cookie: cookie, key: key, session: session}
    }

    /**
     * The session of a cookie. The cookie alone proves nothing: see Guard.authenticate()
     * @param cookie
     */
    public byCookie(cookie: string): Session | undefined {
        const session: ActiveSession | undefined = this.#sessions.get(digest(cookie).toString('hex'))
        if (!session?.over) return session
        this.end(session, session.over)
        return undefined
    }

    public hasKey(session: Session, key: string): boolean {
        return (session as ActiveSession).hasKey(key)
    }

    /**
     * Whether nothing may be done before the password is changed
     * @param session
     */
    public mustChangePassword(session: Session): boolean {
        return (session as ActiveSession).mustChangePassword
    }

    /**
     * The password was typed again
     * @param session
     */
    public confirm(session: Session): void {
        (session as ActiveSession).confirm()
    }

    /**
     * End a session: whatever is open for it ends with it, now
     * @param session
     * @param reason
     */
    public end(session: Session, reason: SessionEnd): void {
        if (session.signal.aborted) return
        for (const [cookie, other] of this.#sessions) if (other === session) this.#sessions.delete(cookie)
        this.audit.record({action: 'session.end', result: 'done', reason: reason, session: session})
        ;(session as ActiveSession).end(reason)
    }

    /**
     * End the sessions of a person
     * @param id of the identity
     * @param reason
     */
    public endAllOf(id: string, reason: SessionEnd): void {
        for (const session of [...this.#sessions.values()]) if (session.identity.id === id) this.end(session, reason)
    }

    /**
     * What the UI may know of a session
     * @param session
     * @param served what the pages are told about where they are
     */
    public view(session: Session, served: Pick<SessionView, 'build' | 'outside'>): SessionView {
        const {identity, freshFor, idleFor, endsIn, mustChangePassword} = session as ActiveSession
        const now: number = Date.now()
        const at = (left: number): string => new Date(now + left).toISOString()
        return {
            identity: identity,
            permissions: mustChangePassword ? [] : permissionsOf(identity.role),
            mode: this.accounts.mode,
            freshUntil: freshFor > 0 ? at(freshFor) : null,
            idleUntil: idleFor < endsIn ? at(idleFor) : null,
            endsAt: at(endsIn),
            mustChangePassword: mustChangePassword,
            ...served,
            now: at(0)
        }
    }

    /**
     * End the sessions whose time is over. They are also looked at when they are used: this is for those that only hold
     * something open
     */
    protected sweep(): void {
        for (const session of [...this.#sessions.values()]) if (session.over) this.end(session, session.over)
    }

    /**
     * Read the people of the open sessions again. While the directory does not answer, the sessions go on until their own end:
     * its failure must not throw out who could repair it
     */
    protected async refresh(): Promise<void> {
        for (const session of [...this.#sessions.values()]) {
            if (session.identity.emergency || session.signal.aborted) continue
            try {
                const identity: Identity | undefined = await this.accounts.identity(session.identity.id)
                if (!identity || identity.role !== session.identity.role || identity.namespaces.join() !== session.identity.namespaces.join()) this.end(session, 'accessChanged')
                else session.identity = identity
            } catch (error) {
                return this.log.warn('The people who are signed in cannot be looked up: %s', (error as Error).message)
            }
        }
    }
}
