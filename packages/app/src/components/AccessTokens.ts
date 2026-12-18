import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {createHash, randomBytes} from 'node:crypto'
import {setMaxListeners} from 'node:events'
import {mkdir, readFile} from 'node:fs/promises'
import path from 'node:path'
import {type Identity, type Permission, PERMISSIONS} from 'shared/access'
import type {AccessToken, AccessTokenOrder, NewAccessToken} from 'shared/tokens'
import {AccessException} from '../exceptions/AccessException.js'
import {elapsed, type Moment, moment} from '../lib/clock.js'
import {writeDurably} from '../lib/durableFile.js'
import type {Session, SessionEnd} from '../web/types.js'
import type {People} from './People.js'
import type {Rights} from './Rights.js'

const HOUR: number = 3600000

const DAY: number = 24 * HOUR

/**
 * How long somebody is taken for who they were before the directory is asked again, in milliseconds
 */
const KNOWN: number = 60000

/**
 * The secret begins with it, so that a program that looks for leaked secrets knows it
 */
const PREFIX: string = 'k3nest_'

/**
 * Longer than any of them: nobody has k3nest make the hash of a book
 */
const LONGEST: number = 200

interface TokenRecord {
    id: string
    /**
     * SHA-256 of the secret, which is kept nowhere. It has 256 bits, so nobody guesses it from this
     */
    hash: string
    account: string
    purpose: string
    by: string
    createdAt: string
    expiresAt?: string
    usedAt?: string
}

const hashOf = (secret: string): string => createHash('sha256').update(secret).digest('hex')

/**
 * Somebody whose program came with a token. No password was typed for it, so what wants one is not done
 */
class TokenSession implements Session {
    readonly #end: AbortController = new AbortController()

    /**
     * When the directory was last asked
     */
    public readAt: Moment = moment()

    public readonly fresh: boolean = false

    constructor(public readonly id: string, public readonly identity: Identity) {
        setMaxListeners(0, this.#end.signal)
    }

    public get signal(): AbortSignal {
        return this.#end.signal
    }

    public may(permission: Permission): boolean {
        return !this.signal.aborted && PERMISSIONS[permission].roles.includes(this.identity.role)
    }

    public requireFresh(): void {
        throw new AccessException('E_PAGES_ONLY')
    }

    public touch(): void {
        //It has no end by idleness
    }

    public end(reason: SessionEnd): void {
        this.#end.abort(reason)
    }
}

/**
 * The tokens for programs of an AI. Administrators make them, each for one account. What the account may is read again and again: a token
 * never holds more than the account does now, and nothing once the account has no rights
 */
export class AccessTokens extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('accounts')
    protected readonly accounts: People

    @Inject('rights')
    protected readonly rights: Rights

    @Configurable(DTO.String().required())
    protected readonly file: string

    /**
     * Empty also when the file cannot be read; then nothing is written either, as that would replace it
     */
    #records: readonly TokenRecord[] = []

    #broken: boolean = false

    /**
     * Who the programs are that came lately, by the id of the token
     */
    readonly #sessions: Map<string, TokenSession> = new Map()

    /**
     * The directory is being asked about these
     */
    readonly #asked: Map<string, Promise<TokenSession | undefined>> = new Map()

    /**
     * The change being made: the file has one state after the other
     */
    #turn: Promise<unknown> = Promise.resolve()

    protected async init(): Promise<void> {
        try {
            this.#records = JSON.parse(await readFile(this.file, 'utf8').catch((error: NodeJS.ErrnoException): string => {
                if (error.code === 'ENOENT') return '[]'
                throw error
            })) as TokenRecord[]
        } catch (error) {
            this.#broken = true
            this.log.error('The access tokens cannot be read from %s, so none is accepted: %s', this.file, (error as Error).message)
        }
        this.accounts.addListener('changed', (id: string, reason: SessionEnd): void => {
            for (const {id: token, account} of this.#records) if (account === id) this.forget(token, reason)
        })
        this.rights.addListener('changed', (): void => void this.prune().catch((): void => undefined))
    }

    protected async destroy(): Promise<void> {
        for (const id of [...this.#sessions.keys()]) this.forget(id, 'expired')
    }

    /**
     * Those there are, the newest first. One of an account without rights opens nothing and is not shown
     */
    public all(): AccessToken[] {
        return this.#records.map((record: TokenRecord): AccessToken | undefined => this.viewOf(record)).filter((one): one is AccessToken => !!one).reverse()
    }

    /**
     * Make one
     * @param order
     * @param by the name of who ordered it
     */
    public async make({purpose, account, days}: AccessTokenOrder, by: string): Promise<NewAccessToken> {
        if (!this.rights.of(account)) throw new AccessException('E_USER_UNKNOWN')
        const secret: string = `${PREFIX}${randomBytes(32).toString('base64url')}`
        const now: number = Date.now()
        const record: TokenRecord = {
            id: randomBytes(5).toString('hex'), hash: hashOf(secret), account: account, purpose: purpose.trim(), by: by, createdAt: new Date(now).toISOString(), ...days ? {expiresAt: new Date(now + days * DAY).toISOString()} : {}
        }
        await this.change((records: readonly TokenRecord[]): TokenRecord[] => [...records, record])
        return {token: this.viewOf(record)!, secret: secret}
    }

    /**
     * Take one back: what it is used for right now ends
     * @param id
     * @returns undefined when there is none
     */
    public async revoke(id: string): Promise<AccessToken | undefined> {
        const record: TokenRecord | undefined = this.#records.find((one: TokenRecord): boolean => one.id === id)
        if (!record) return undefined
        const view: AccessToken | undefined = this.viewOf(record)
        await this.change((records: readonly TokenRecord[]): TokenRecord[] => records.filter((one: TokenRecord): boolean => one.id !== id))
        this.forget(id, 'signedOut')
        return view
    }

    /**
     * Forget the tokens of accounts that have no rights any more: they must not open anything again when the account gets some later
     */
    protected async prune(): Promise<void> {
        if (!this.rights.available || this.#records.every(({account}: TokenRecord): boolean => !!this.rights.of(account))) return
        await this.change((records: readonly TokenRecord[]): TokenRecord[] => records.filter(({account}: TokenRecord): boolean => !!this.rights.of(account)))
    }

    /**
     * Who a program acts for
     * @param authorization the header of its request
     * @returns undefined when its token opens nothing
     */
    public async sessionOf(authorization: string | undefined): Promise<Session | undefined> {
        const [, secret] = /^Bearer +(\S+)$/i.exec(authorization ?? '') ?? []
        if (!secret || secret.length > LONGEST) return undefined
        const hash: string = hashOf(secret)
        const record: TokenRecord | undefined = this.#records.find((one: TokenRecord): boolean => one.hash === hash)
        if (!record || record.expiresAt && Date.parse(record.expiresAt) <= Date.now()) {
            if (record) this.forget(record.id, 'expired')
            return undefined
        }
        const session: TokenSession | undefined = await this.current(record)
        //Revoked, or the account changed, while the directory was asked
        if (!session || session.signal.aborted || !this.#records.some(({id}: TokenRecord): boolean => id === record.id)) return undefined
        this.note(record)
        return session
    }

    /**
     * Calls that come together ask once: each with an answer of its own would end the session of the one before
     */
    protected current(record: TokenRecord): Promise<TokenSession | undefined> {
        const before: TokenSession | undefined = this.#sessions.get(record.id)
        if (before && elapsed(before.readAt) < KNOWN) return Promise.resolve(before)
        const asked: Promise<TokenSession | undefined> = this.#asked.get(record.id) ?? this.ask(record).finally((): void => void this.#asked.delete(record.id))
        this.#asked.set(record.id, asked)
        return asked
    }

    protected async ask(record: TokenRecord): Promise<TokenSession | undefined> {
        let identity: Identity | undefined
        try {
            identity = await this.accounts.identity(record.account)
        } catch (error) {
            //As with who is signed in: a directory that does not answer throws nobody out
            const known: TokenSession | undefined = this.#sessions.get(record.id)
            if (known) return known
            throw error
        }
        const before: TokenSession | undefined = this.#sessions.get(record.id)
        if (before && identity && before.identity.role === identity.role && before.identity.namespaces.join() === identity.namespaces.join()) {
            before.readAt = moment()
            return before
        }
        //What runs with the rights of before must not go on with them
        this.forget(record.id, 'accessChanged')
        if (!identity) return undefined
        const session: TokenSession = new TokenSession(record.id, identity)
        this.#sessions.set(record.id, session)
        return session
    }

    protected forget(id: string, reason: SessionEnd): void {
        const session: TokenSession | undefined = this.#sessions.get(id)
        this.#sessions.delete(id)
        session?.end(reason)
    }

    /**
     * Remember that it was used, so that one sees which are not needed any more. Not each time: an AI asks often
     */
    protected note(record: TokenRecord): void {
        const now: Date = new Date()
        if (record.usedAt && now.getTime() - Date.parse(record.usedAt) < HOUR) return
        record.usedAt = now.toISOString()
        void this.change((records: readonly TokenRecord[]): TokenRecord[] => [...records]).catch((): void => undefined)
    }

    protected viewOf({id, purpose, account, by, createdAt, expiresAt, usedAt}: TokenRecord): AccessToken | undefined {
        const of = this.rights.available ? this.rights.of(account) : undefined
        return of && {
            id: id, purpose: purpose, account: {name: of.name, displayName: of.displayName}, role: of.role, by: by, createdAt: createdAt, ...expiresAt ? {expiresAt: expiresAt} : {}, ...usedAt ? {usedAt: usedAt} : {}
        }
    }

    protected change(by: (records: readonly TokenRecord[]) => TokenRecord[]): Promise<void> {
        const done: Promise<void> = this.#turn.then(async (): Promise<void> => {
            if (this.#broken) throw new AccessException('E_ACCOUNTS')
            const next: TokenRecord[] = by(this.#records)
            try {
                await mkdir(path.dirname(this.file), {recursive: true, mode: 0o700})
                await writeDurably(this.file, JSON.stringify(next, undefined, 2))
            } catch (error) {
                this.log.error('The access tokens cannot be written: %s', (error as Error).message)
                throw new AccessException('E_ACCOUNTS')
            }
            this.#records = next
        })
        this.#turn = done.catch((): void => undefined)
        return done
    }
}
