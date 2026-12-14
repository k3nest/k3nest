import {Component, DTO} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {generateSecret} from 'lakutata/security'
import {createHash, timingSafeEqual} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'
import type {EnterRequest, LinkView} from 'shared/access'
import {AccessException} from '../exceptions/AccessException.js'
import {Allowance} from '../lib/allowance.js'
import {type Attempt, Attempts} from '../lib/attempts.js'
import {elapsed, type Moment, moment} from '../lib/clock.js'
import {Gate} from '../lib/gate.js'
import {usernameOf} from '../lib/passwords.js'
import type {Session} from '../web/types.js'
import type {Accounts, Authentication, Vouched} from './Accounts.js'
import type {Audit} from './Audit.js'
import type {OpenedSession, Sessions} from './Sessions.js'

/**
 * Every wrong password is answered after this time at the earliest: an unknown name is refused faster than a wrong password
 */
const REFUSAL: number = 500

const LINK_LIFE: number = 15 * 60000

/**
 * The wrong passwords allowed from one address within 15 minutes. Behind some Docker installations all browsers have the same
 * one, so it is much higher than the limit of an account
 */
const FAILURES_PER_ADDRESS: number = 30

/**
 * How often an account may sign in, be asked for its password or change it within a minute
 */
const SUCCESSES: number = 20

/**
 * What was done with a link, in the audit log
 */
const LINK_ACTIONS: Readonly<Record<Exclude<EnterRequest['action'], 'look'>, string>> = {
    create: 'administrator.create',
    password: 'password.reset',
    emergency: 'session.emergency'
}

interface Link {
    readonly hash: Buffer
    readonly madeAt: Moment
    /**
     * Somebody is using it right now
     */
    taken: boolean
}

function digest(secret: string): Buffer {
    return createHash('sha256').update(secret).digest()
}

/**
 * The ways into the UI: a password, and the one-time link of the k3nest command.
 *
 * Wrong passwords close the form for an account for a while, so anybody can close it. That does not lock the administrator
 * out: open sessions go on, also with their question for the password, which counts by itself, and a link asks for no password
 * and has no limit
 */
export class SignIn extends Component {
    @Inject('accounts')
    protected readonly accounts: Accounts

    @Inject('sessions')
    protected readonly sessions: Sessions

    @Inject('audit')
    protected readonly audit: Audit

    /**
     * The wrong passwords allowed for an account within 15 minutes
     */
    @Configurable(DTO.Number().integer().min(1).max(100))
    protected readonly failures: number = 5

    /**
     * Two passwords at a time: each takes one of the four threads that the files and the names of the network need too
     */
    readonly #gate: Gate = new Gate(2, 20, 5000)

    #accounts: Attempts

    #addresses: Attempts

    /**
     * The questions for the password within a session, by person
     */
    #questions: Attempts

    /**
     * What is done with the right password: each takes a thread for a while, so one account must not keep the others waiting
     */
    readonly #successes: Allowance = new Allowance(SUCCESSES)

    #link: Link | undefined

    protected async init(): Promise<void> {
        this.#accounts = new Attempts(this.failures)
        this.#addresses = new Attempts(FAILURES_PER_ADDRESS)
        this.#questions = new Attempts(this.failures)
    }

    /**
     * Sign in with a password
     * @param username as typed
     * @param password
     * @param address
     */
    public async withPassword(username: string, password: string, address: string): Promise<OpenedSession> {
        //The one name all the spellings stand for that the directory takes for the same
        const name: string | undefined = usernameOf(username)
        const attempts: Attempt[] = []
        for (const [limit, key] of [[this.#addresses, address], [this.#accounts, name ?? '']] as const) {
            const attempt: Attempt | number = limit.begin(key)
            if (typeof attempt === 'number') {
                attempts.forEach((other: Attempt): void => other.dropped())
                this.audit.record({action: 'session.open', result: 'refused', reason: 'tooManyAttempts', address: address})
                throw new AccessException('E_TOO_MANY_ATTEMPTS', {seconds: attempt})
            }
            attempts.push(attempt)
        }
        const [byAddress, byAccount] = attempts
        const started: Moment = moment()
        let outcome: Authentication
        try {
            outcome = await this.check((): Promise<Authentication> => this.accounts.authenticate(username, password))
        } catch (error) {
            attempts.forEach((attempt: Attempt): void => attempt.dropped())
            throw error
        }
        if (!outcome.ok) {
            attempts.forEach((attempt: Attempt): void => attempt.failed())
            this.audit.record({action: 'session.open', result: 'refused', reason: outcome.reason, name: outcome.name, address: address})
            await sleep(Math.max(0, REFUSAL - elapsed(started)))
            throw new AccessException('E_CREDENTIALS')
        }
        //Somebody with an account of their own must not get new guesses at the others with it
        byAddress.dropped()
        if (!this.#successes.take(name!)) {
            byAccount.dropped()
            throw new AccessException('E_TOO_MANY_ATTEMPTS', {seconds: 60})
        }
        byAccount.succeeded()
        const opened: OpenedSession = this.sessions.open(outcome.vouched, {mustChangePassword: outcome.mustChangePassword})
        this.audit.record({action: 'session.open', result: 'done', session: opened.session, address: address})
        return opened
    }

    /**
     * Ask who is signed in for the password again, before something dangerous
     * @param session
     * @param password
     * @param address
     */
    public async confirm(session: Session, password: string, address: string): Promise<void> {
        if (session.identity.emergency) throw new AccessException('E_LINK')
        await this.question(session, address, 'session.confirm', async (): Promise<Vouched | undefined> => {
            const outcome: Authentication = await this.accounts.authenticate(session.identity.name, password)
            return outcome.ok && outcome.vouched.identity.id === session.identity.id ? outcome.vouched : undefined
        })
        this.sessions.confirm(session)
    }

    /**
     * Change one's own password. Every session of the person ends, and a new one starts here, with the role of now
     * @param session
     * @param current
     * @param next
     * @param address
     */
    public async changePassword(session: Session, current: string, next: string, address: string): Promise<OpenedSession> {
        const {identity, signal} = session
        if (identity.emergency) throw new AccessException('E_LINK')
        if (current === next) throw new AccessException('E_PASSWORD', {reason: 'sameAsBefore'})
        return this.sessions.open(await this.question(session, address, 'password.change', (): Promise<Vouched | undefined> => this.accounts.changePassword(identity, current, next, signal)))
    }

    /**
     * Make a one-time link. It takes the place of the one before
     * @returns its secret, which is not kept
     */
    public createLink(): { secret: string, expiresAt: string } {
        const secret: string = generateSecret()
        this.#link = {hash: digest(secret), madeAt: moment(), taken: false}
        this.audit.record({action: 'link.create', result: 'done', by: 'command'})
        return {secret: secret, expiresAt: new Date(Date.now() + LINK_LIFE).toISOString()}
    }

    /**
     * What a link can do now. It stays usable
     * @param secret
     * @param address
     */
    public async look(secret: string, address: string): Promise<LinkView> {
        const link: Link = this.linkOf(secret, address)
        const state: LinkView['state'] = await this.accounts.state()
        return {
            state: state,
            administrators: state === 'ready' ? await this.accounts.administrators() : [],
            expiresAt: new Date(Date.now() + LINK_LIFE - elapsed(link.madeAt)).toISOString()
        }
    }

    /**
     * Sign in with a link. It is used up once somebody is signed in: a password that is not accepted can be typed again
     * @param request
     * @param address
     */
    public async withLink(request: Exclude<EnterRequest, { action: 'look' }>, address: string): Promise<OpenedSession> {
        const link: Link = this.linkOf(request.secret, address)
        //Before anything is waited for: of two at the same time, one gets it
        link.taken = true
        try {
            const opened: OpenedSession = request.action === 'emergency' ? this.sessions.openEmergency() : this.sessions.open(await this.personFor(request))
            if (this.#link === link) this.#link = undefined
            this.audit.record({action: LINK_ACTIONS[request.action], result: 'done', session: opened.session, address: address})
            return opened
        } finally {
            link.taken = false
        }
    }

    protected async personFor(request: Extract<EnterRequest, { action: 'create' | 'password' }>): Promise<Vouched> {
        const administrators: string[] = await this.accounts.administrators()
        const chosen: { mustChangePassword: boolean } = {mustChangePassword: false}
        if (request.action === 'create') {
            if (administrators.length) throw new AccessException('E_SET_UP')
            return this.accounts.create(request.username, request.password, 'administrator', chosen)
        }
        if (!administrators.includes(request.username)) throw new AccessException('E_USERNAME')
        return this.accounts.setPassword(request.username, request.password, chosen)
    }

    /**
     * The link a secret belongs to
     * @param secret
     * @param address
     */
    protected linkOf(secret: string, address: string): Link {
        const link: Link | undefined = this.#link
        if (link && !link.taken && elapsed(link.madeAt) < LINK_LIFE && timingSafeEqual(digest(secret), link.hash)) return link
        this.audit.record({action: 'link.use', result: 'refused', reason: 'wrongLink', address: address})
        throw new AccessException('E_LINK')
    }

    /**
     * Check the password of who is signed in. The limit is their own: the failures at the form do not count here, or anybody
     * could keep the administrator from what has to be done
     * @param session
     * @param address
     * @param action for the audit log
     * @param check gives the person when the password is right
     */
    protected async question(session: Session, address: string, action: string, check: () => Promise<Vouched | undefined>): Promise<Vouched> {
        const attempt: Attempt | number = this.#questions.begin(session.identity.id)
        if (typeof attempt === 'number') {
            this.audit.record({action: action, result: 'refused', reason: 'tooManyAttempts', session: session, address: address})
            throw new AccessException('E_TOO_MANY_ATTEMPTS', {seconds: attempt})
        }
        if (!this.#successes.take(`${session.identity.id} ${action}`)) {
            attempt.dropped()
            throw new AccessException('E_TOO_MANY_ATTEMPTS', {seconds: 60})
        }
        let person: Vouched | undefined
        try {
            person = await this.check(async (): Promise<{ person?: Vouched }> => {
                //It may have ended while the body came in, or while others were checked
                if (session.signal.aborted) throw new AccessException('E_SIGN_IN')
                return {person: await check()}
            }).then((checked: { person?: Vouched }): Vouched | undefined => checked.person)
        } catch (error) {
            attempt.dropped()
            throw error
        }
        if (!person) {
            attempt.failed()
            this.audit.record({action: action, result: 'refused', reason: 'invalidCredentials', session: session, address: address})
            await sleep(REFUSAL)
            throw new AccessException('E_CREDENTIALS')
        }
        attempt.succeeded()
        this.audit.record({action: action, result: 'done', session: session, address: address})
        return person
    }

    /**
     * Check a password when it is its turn
     * @param check
     */
    protected async check<T extends {}>(check: () => Promise<T>): Promise<T> {
        const result: T | undefined = await this.#gate.pass(check)
        if (result === undefined) throw new AccessException('E_BUSY_SIGN_IN')
        return result
    }
}
