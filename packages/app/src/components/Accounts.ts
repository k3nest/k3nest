import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {
    type AuthenticationResult,
    type Change,
    createDirectory,
    createLDAPClient,
    createLDAPServer,
    type Directory,
    DN,
    type Entry,
    type LDAPPool,
    LDAPResultException,
    type LDAPServerEngine,
    MemberOfPlugin,
    ReferentialIntegrityPlugin,
    ResultCode,
    UniquePlugin
} from '@lakutata/ldap-engine'
import {randomBytes} from 'node:crypto'
import {chmod, mkdir, readFile} from 'node:fs/promises'
import path from 'node:path'
import type {Role} from 'shared'
import {type Identity, ROLE_GROUPS, type SetupView} from 'shared/access'
import {AccessException} from '../exceptions/AccessException.js'
import {RefusedException} from '../exceptions/RefusedException.js'
import {AccountsFile} from '../lib/accountsFile.js'
import {writeDurably} from '../lib/durableFile.js'
import {PASSWORD_LENGTH, passwordFault, type PasswordFault, usernameOf} from '../lib/passwords.js'
import type {SessionEnd} from '../web/types.js'

const SUFFIX: string = 'dc=k3nest,dc=internal'

const PEOPLE: string = `ou=people,${SUFFIX}`

const GROUPS: string = `ou=groups,${SUFFIX}`

/**
 * The identity of the supervisor in its own directory. It has no entry: its password is made at each start
 */
const SERVICE: string = `cn=supervisor,${SUFFIX}`

const ATTRIBUTES: string[] = ['uid', 'displayName', 'memberOf', 'entryUUID', 'pwdReset', 'pwdAccountLockedTime']

/**
 * The time the password policy gives an account that is locked until an administrator unlocks it
 */
const DISABLED: string = '000001010000Z'

/**
 * The highest one counts
 */
const ROLES: readonly Role[] = ['administrator', 'operator', 'viewer']

/**
 * The name of an account, in the one form there is of it
 * @param entry
 */
function nameOf(entry: Entry): string {
    const uid: string = entry.first('uid') ?? ''
    return usernameOf(uid) ?? uid
}

function groupOf(role: Role): string {
    return `cn=${ROLE_GROUPS[role]},${GROUPS}`
}

/**
 * Somebody as they are in the directory, and after how many changes of the account that was read. Reading takes a while, and
 * checking a password longer: Accounts.holds() tells whether it is still true
 */
export interface Vouched {
    readonly identity: Identity
    readonly changes: number
}

/**
 * The outcome of a sign-in. name: the account, when it exists, for the audit log only
 */
export type Authentication =
    | { ok: true, vouched: Vouched, mustChangePassword: boolean }
    | { ok: false, name?: string, reason: string }

/**
 * How often a password is checked again because the account was changed meanwhile
 */
const CHECKS: number = 3

/**
 * The people who may open the UI: an LDAP server of lakutata inside the supervisor, on a Unix socket only, with its entries
 * in one file. Signing in goes through an LDAP client, the way an external directory would be asked.
 *
 * A file that cannot be read stops nothing but the sign-in: the cluster runs, and a one-time link still opens the UI.
 *
 * Emits changed, with the id of a person, whose password or role is another one now: addListener('changed', …)
 */
export class Accounts extends Component {
    @Inject('log')
    protected readonly log: ILogger

    /**
     * Where the entries are kept
     */
    @Configurable(DTO.String().required())
    protected readonly file: string

    /**
     * The Unix socket of the directory
     */
    @Configurable(DTO.String().required())
    protected readonly socket: string

    /**
     * Take any password, such as 12345678: for a test environment
     */
    @Configurable(DTO.Boolean())
    protected readonly simplePasswords: boolean = false

    #server: LDAPServerEngine | undefined

    #client: LDAPPool | undefined

    #entries: AccountsFile | undefined

    /**
     * How often each account was changed, by name. What was read or checked before a change is worth nothing after it
     */
    readonly #changes: Map<string, number> = new Map()

    /**
     * Whether there is an administrator, until something changes: every visitor asks for it
     */
    #state: Promise<SetupView['state']> | undefined

    /**
     * The change of the accounts being made: each one looks at the accounts first
     */
    #turn: Promise<unknown> = Promise.resolve()

    protected async startup(): Promise<void> {
        if (this.simplePasswords) this.log.warn('UI_SIMPLE_PASSWORDS is set: any password is accepted, however easy to guess. For a test environment only')
        try {
            await this.open()
        } catch (error) {
            await this.close()
            this.log.error(
                'The accounts cannot be opened, nobody can sign in with a password: %s. Nothing was changed. k3nest admin link still opens the UI; k3nest admin restore-accounts takes the copy %s.bak, %s',
                (error as Error).message,
                this.file,
                await AccountsFile.readCopy(this.file).then(({madeAt}): string => `made at ${madeAt.toISOString()}`, (failure: Error): string => `which cannot be used: ${failure.message}`)
            )
        }
    }

    protected async destroy(): Promise<void> {
        await this.close()
    }

    protected async open(): Promise<void> {
        for (const directory of [path.dirname(this.file), path.dirname(this.socket)]) await mkdir(directory, {recursive: true, mode: 0o700})
        await chmod(path.dirname(this.file), 0o700)
        const entries: AccountsFile = new AccountsFile(SUFFIX, this.file)
        const password: string = randomBytes(32).toString('base64url')
        const server: LDAPServerEngine = createLDAPServer({
            backends: [entries],
            plugins: [new MemberOfPlugin(), new ReferentialIntegrityPlugin(), new UniquePlugin({attributes: ['uid', 'mail']})],
            access: {admins: [SERVICE], adminPasswords: {[SERVICE]: password}},
            plaintextBind: 'none',
            //Both ways of the directory to lock somebody out are off: anybody could lock the administrator out with them.
            //SignIn limits the guesses
            bindThrottle: {maxFailures: 0, ipMaxFailures: 0, delay: 0},
            passwordPolicy: {
                default: {checkQuality: this.simplePasswords ? 0 : 2, minLength: this.simplePasswords ? 1 : PASSWORD_LENGTH.min, maxLength: PASSWORD_LENGTH.max, mustChange: true, safeModify: true, maxRecordedFailure: 1}
            }
        })
        server.events.on('error', (error: Error): void => this.log.error('Accounts: %s', error.message))
        this.#server = server
        const exists: boolean = await entries.open(server.schema)
        await server.listen({path: this.socket, mode: 0o600})
        const client: LDAPPool = createLDAPClient({url: `ldapi://${encodeURIComponent(this.socket)}`, bindDN: SERVICE, password: password})
        if (!exists) {
            await entries.together((): Promise<void> => this.prepare(createDirectory(client)))
            this.log.info('Accounts: new directory in %s', this.file)
        }
        if (entries.copyFailure) this.log.warn('No copy of the accounts could be made: %s', entries.copyFailure)
        this.#entries = entries
        this.#state = undefined
        //From here on the accounts are available
        this.#client = client
    }

    protected async close(): Promise<void> {
        const [client, server] = [this.#client, this.#server]
        this.#client = this.#server = this.#entries = this.#state = undefined
        await client?.close().catch((): void => undefined)
        await server?.close().catch((): void => undefined)
    }

    /**
     * The entries of a new directory
     * @param directory
     */
    protected async prepare(directory: Directory): Promise<void> {
        await directory.add(SUFFIX, {objectClass: ['dcObject', 'organization'], dc: 'k3nest', o: 'k3nest'})
        await directory.createOrganizationalUnit(SUFFIX, {ou: 'people'})
        await directory.createOrganizationalUnit(SUFFIX, {ou: 'groups'})
        for (const role of ROLES) await directory.createGroup(GROUPS, {cn: ROLE_GROUPS[role]})
    }

    /**
     * Whether somebody can sign in
     */
    public async state(): Promise<SetupView['state']> {
        if (!this.#client) return 'accountsUnavailable'
        const state: Promise<SetupView['state']> = this.#state ??= this.administrators().then((names: string[]): SetupView['state'] => names.length ? 'ready' : 'noAdministrator')
        return state.catch((error: Error): never => {
            this.#state = undefined
            throw error
        })
    }

    /**
     * Whether an account is still as it was read: to be asked in the same moment in which something is done because of it
     * @param vouched
     */
    public holds({identity, changes}: Vouched): boolean {
        return this.changesOf(identity.name) === changes
    }

    /**
     * Check a password. The reasons of a refusal are for the audit log: the person is told one sentence
     * @param typed
     * @param password
     */
    public async authenticate(typed: string, password: string): Promise<Authentication> {
        const username: string | undefined = usernameOf(typed)
        if (!username) return {ok: false, reason: 'unknownName'}
        for (let check: number = 0; check < CHECKS; check++) {
            const changes: number = this.changesOf(username)
            const entry: Entry | undefined = await this.entry('uid', username)
            //Should the directory ever take another name for this one, its guesses would be counted under a wrong name
            if (!entry || nameOf(entry) !== username) return {ok: false, reason: 'unknownName'}
            const result: AuthenticationResult = await this.client.authenticate({username: username, password: password, base: PEOPLE, attributes: ATTRIBUTES})
            //The password or the role was changed meanwhile: what was checked may have been the old one
            if (this.changesOf(username) !== changes) continue
            if (!result.ok) return {ok: false, name: username, reason: result.reason ?? 'error'}
            const identity: Identity | undefined = this.identityOf(result.entry!)
            return identity
                ? {ok: true, vouched: {identity: identity, changes: changes}, mustChangePassword: result.mustChangePassword === true}
                : {ok: false, name: username, reason: 'noRole'}
        }
        return {ok: false, name: username, reason: 'changedMeanwhile'}
    }

    /**
     * Somebody as they are in the directory now
     * @param id
     * @returns undefined when the account is gone or disabled, or has no role
     */
    public async identity(id: string): Promise<Identity | undefined> {
        const entry: Entry | undefined = await this.entry('entryUUID', id)
        return entry && this.identityOf(entry)
    }

    /**
     * The names of the administrators who can sign in
     */
    public async administrators(): Promise<string[]> {
        const {entries} = await this.client.search(PEOPLE, {scope: 'one', attributes: ATTRIBUTES})
        return entries
            .map((entry: Entry): Identity | undefined => this.identityOf(entry))
            .filter((identity: Identity | undefined): identity is Identity => identity?.role === 'administrator')
            .map((identity: Identity): string => identity.name)
            .sort()
    }

    /**
     * Make an account
     * @param typed
     * @param password
     * @param role
     * @param options mustChangePassword: the password was chosen by somebody else
     */
    public async create(typed: string, password: string, role: Role, options: { mustChangePassword: boolean }): Promise<Vouched> {
        const username: string | undefined = usernameOf(typed)
        if (!username) throw new AccessException('E_USERNAME')
        this.judge(password, username)
        return this.change(username, async (): Promise<Identity> => {
            if (await this.entry('uid', username)) throw new RefusedException('There is a user {name} already', {name: username})
            const directory: Directory = createDirectory(this.client)
            const dn: string = await directory.createUser(PEOPLE, {uid: username, cn: username, sn: username, userPassword: password})
            await this.keepPassword(dn, options.mustChangePassword)
            await directory.addMember(groupOf(role), dn)
            return this.existing(username)
        }, (identity: Identity): Vouched => this.changed(identity))
    }

    /**
     * Give somebody a new password without the old one, and end their sessions
     * @param username
     * @param password
     * @param options mustChangePassword: the password was chosen by somebody else
     */
    public async setPassword(username: string, password: string, options: { mustChangePassword: boolean }): Promise<Vouched> {
        this.judge(password, username)
        return this.change(username, async (): Promise<Identity> => {
            const {dn} = await this.entryOf(username)
            await createDirectory(this.client).setPassword(dn, password)
            await this.keepPassword(dn, options.mustChangePassword)
            return this.existing(username)
        }, (identity: Identity): Vouched => this.changed(identity, 'passwordChanged'))
    }

    /**
     * Change one's own password, with the old one: the directory checks it
     * @param identity
     * @param current
     * @param next
     * @param signal of the session: once it is aborted, nothing is changed. Another change may have come first
     * @returns the person as they are now; undefined when the old password is wrong
     */
    public async changePassword(identity: Identity, current: string, next: string, signal: AbortSignal): Promise<Vouched | undefined> {
        this.judge(next, identity.name)
        return this.change(identity.name, async (): Promise<Identity | undefined> => {
            if (signal.aborted) throw new AccessException('E_SIGN_IN')
            const {dn} = await this.entryOf(identity.name)
            const connection = await this.client.connect()
            try {
                await connection.bind(dn, current)
                await connection.passwordModify({oldPassword: current, newPassword: next})
            } catch (error) {
                if (error instanceof LDAPResultException && error.code === ResultCode.invalidCredentials) return undefined
                throw error
            } finally {
                await connection.close()
            }
            return this.existing(identity.name)
        }, (changed: Identity | undefined): Vouched | undefined => changed && this.changed(changed, 'passwordChanged'))
    }

    /**
     * Give somebody another role, or none. Sessions of theirs end
     * @param username
     * @param role
     */
    public async setRole(username: string, role: Role | undefined): Promise<void> {
        await this.change(username, async (): Promise<Pick<Identity, 'id' | 'name'>> => {
            const entry: Entry = await this.entryOf(username)
            const administrators: string[] = await this.administrators()
            if (role !== 'administrator' && administrators.length === 1 && administrators[0] === username) throw new RefusedException('{name} is the last administrator', {name: username})
            const directory: Directory = createDirectory(this.client)
            for (const other of ROLES) if (other !== role && this.isIn(entry, other)) await directory.removeMember(groupOf(other), entry.dn)
            if (role && !this.isIn(entry, role)) await directory.addMember(groupOf(role), entry.dn)
            return {id: entry.first('entryUUID')!, name: nameOf(entry)}
        }, (identity: Pick<Identity, 'id' | 'name'>): unknown => this.changed(identity, 'accessChanged'))
    }

    /**
     * Put the copy in the place of a damaged or missing file. A damaged one is copied aside first and then written over: at
     * every moment there is a file, or the copy without one, which is noticed at the next start
     * @returns when the copy was made, and where the damaged file is kept
     */
    public async restore(): Promise<{ madeAt: string, damaged?: string }> {
        return this.inTurn(async (): Promise<{ madeAt: string, damaged?: string }> => {
            if (this.#client) throw new RefusedException('The accounts are not damaged: nothing was changed')
            const {text, madeAt} = await AccountsFile.readCopy(this.file).catch((error: Error): never => {
                throw new RefusedException('There is no copy of the accounts that can be used: {reason}', {reason: error.message})
            })
            const damaged: Buffer | undefined = await readFile(this.file).catch((error: NodeJS.ErrnoException): undefined => {
                if (error.code === 'ENOENT') return undefined
                throw error
            })
            const aside: string = `${this.file}.damaged-${new Date().toISOString().replace(/[:.]/g, '-')}`
            if (damaged) await writeDurably(aside, damaged)
            await writeDurably(this.file, text)
            try {
                await this.open()
            } catch (error) {
                await this.close()
                throw error
            }
            //Nobody may go on with what was read before
            for (const name of this.#changes.keys()) this.count(name)
            this.log.warn('The accounts were restored as they were at %s', madeAt.toISOString())
            return {madeAt: madeAt.toISOString(), ...(damaged ? {damaged: aside} : {})}
        })
    }

    /**
     * Note that an account has changed, now that the change is on the disk, and end the sessions it concerns. Both in one
     * moment: whoever was let in before is thrown out, and what was checked before no longer lets anybody in
     * @param identity
     * @param reason why the sessions end
     */
    protected changed(identity: Identity, reason?: SessionEnd): Vouched
    protected changed(identity: Pick<Identity, 'id' | 'name'>, reason: SessionEnd): unknown
    protected changed(identity: Identity, reason?: SessionEnd): Vouched {
        this.#state = undefined
        const changes: number = this.count(identity.name)
        if (reason) this.emit('changed', identity.id, reason)
        if (this.#entries?.copyFailure) this.log.error('The copy of the accounts is not as new as they are: %s. Restoring it would bring back an older state', this.#entries.copyFailure)
        return {identity: identity, changes: changes}
    }

    protected changesOf(name: string): number {
        return this.#changes.get(name) ?? 0
    }

    protected count(name: string): number {
        const changes: number = this.changesOf(name) + 1
        this.#changes.set(name, changes)
        return changes
    }

    protected get client(): LDAPPool {
        if (!this.#client) throw new AccessException('E_ACCOUNTS')
        return this.#client
    }

    /**
     * Change the accounts: one after the other, as each looks at them first, and all it does or nothing. Once this returns, it
     * is on the disk
     * @param name of the account
     * @param task
     * @param done is called once it is, before the next change begins: that one must not find a session that is over
     */
    protected change<T, R>(name: string, task: () => Promise<T>, done: (result: T) => R): Promise<R> {
        return this.inTurn(async (): Promise<R> => {
            if (!this.#entries) throw new AccessException('E_ACCOUNTS')
            return done(await this.#entries.together(task))
        }).catch((error: Error): never => {
            //It was taken back. Whatever was read while it was being made is not true either
            this.#state = undefined
            this.count(name)
            //The disk refuses the file
            if (error instanceof LDAPResultException && error.code === ResultCode.unavailable) {
                this.log.error('Accounts: %s', error.diagnosticMessage || error.message)
                throw new AccessException('E_ACCOUNTS')
            }
            throw error
        })
    }

    protected inTurn<T>(task: () => Promise<T>): Promise<T> {
        const result: Promise<T> = this.#turn.then(task)
        this.#turn = result.catch((): void => undefined)
        return result
    }

    /**
     * A password set by the supervisor has to be changed at the next sign-in, unless the person chose it
     * @param dn
     * @param mustChange
     */
    protected async keepPassword(dn: string, mustChange: boolean): Promise<void> {
        const [entry] = await createDirectory(this.client).find(dn, {scope: 'base', attributes: ['pwdReset']})
        const flag: boolean = entry?.first('pwdReset') === 'TRUE'
        if (flag === mustChange) return
        const change: Change = mustChange
            ? {operation: 'replace', attribute: 'pwdReset', values: 'TRUE'}
            : {operation: 'delete', attribute: 'pwdReset'}
        await this.client.modify(dn, change)
    }

    protected judge(password: string, username: string): void {
        const fault: PasswordFault | undefined = passwordFault(password, username)
        if (fault && (!this.simplePasswords || fault === 'tooLong')) throw new AccessException('E_PASSWORD', {reason: fault})
    }

    protected async entry(attribute: 'uid' | 'entryUUID', value: string): Promise<Entry | undefined> {
        const filter = {type: 'equality', attribute: attribute, value: Buffer.from(value)} as const
        return (await this.client.search(PEOPLE, {scope: 'one', filter: filter, attributes: ATTRIBUTES})).entries[0]
    }

    protected async entryOf(username: string): Promise<Entry> {
        const entry: Entry | undefined = await this.entry('uid', username)
        if (!entry) throw new RefusedException('There is no user {name}', {name: username})
        return entry
    }

    protected async existing(username: string): Promise<Identity> {
        const identity: Identity | undefined = this.identityOf(await this.entryOf(username))
        if (!identity) throw new RefusedException('{name} may not sign in', {name: username})
        return identity
    }

    protected identityOf(entry: Entry): Identity | undefined {
        const role: Role | undefined = this.roleOf(entry)
        if (!role || entry.first('pwdAccountLockedTime') === DISABLED) return undefined
        const name: string = nameOf(entry)
        return {id: entry.first('entryUUID')!, name: name, displayName: entry.first('displayName') ?? name, role: role, emergency: false}
    }

    protected roleOf(entry: Entry): Role | undefined {
        return ROLES.find((role: Role): boolean => this.isIn(entry, role))
    }

    protected isIn(entry: Entry, role: Role): boolean {
        return entry.get('memberOf').some((group: string): boolean => DN.parse(group).equals(groupOf(role)))
    }
}
