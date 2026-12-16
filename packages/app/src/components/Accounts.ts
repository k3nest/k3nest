import {DTO} from 'lakutata'
import {Configurable} from 'lakutata/decorator/di'
import {
    type AuthenticationResult,
    type Change,
    createDirectory,
    createLDAPClient,
    createLDAPServer,
    type Directory,
    type Entry,
    type LDAPPool,
    LDAPResultException,
    type LDAPServerEngine,
    PasswordSchemes,
    ResultCode,
    UniquePlugin
} from '@lakutata/ldap-engine'
import {randomBytes} from 'node:crypto'
import {chmod, mkdir, readFile} from 'node:fs/promises'
import path from 'node:path'
import type {Role} from 'shared'
import {type AccountsMode, FIRST_ACCOUNT, type FoundUser, type Identity, type NewUser, type SetupView, type UserView} from 'shared/access'
import {AccessException} from '../exceptions/AccessException.js'
import {RefusedException} from '../exceptions/RefusedException.js'
import {AccountsFile} from '../lib/accountsFile.js'
import {writeDurably} from '../lib/durableFile.js'
import {PASSWORD_LENGTH, passwordFault, type PasswordFault, usernameOf} from '../lib/passwords.js'
import type {SessionEnd} from '../web/types.js'
import {type Check, People, type Person, type Vouched} from './People.js'

const SUFFIX: string = 'dc=k3nest,dc=internal'

const PEOPLE: string = `ou=people,${SUFFIX}`

/**
 * The identity of the supervisor in its own directory. It has no entry: its password is made at each start
 */
const SERVICE: string = `cn=supervisor,${SUFFIX}`

const ATTRIBUTES: string[] = ['uid', 'displayName', 'entryUUID']

/**
 * The name of an account, in the one form there is of it
 * @param entry
 */
function nameOf(entry: Entry): string {
    const uid: string = entry.first('uid') ?? ''
    return usernameOf(uid) ?? uid
}

function personIn(entry: Entry): Person {
    const name: string = nameOf(entry)
    return {id: entry.first('entryUUID')!, name: name, displayName: entry.first('displayName') ?? name}
}

/**
 * The people who may open the UI: an LDAP server of lakutata inside the supervisor, on a Unix socket only, with its entries
 * in one file. Signing in goes through an LDAP client, the way an external directory would be asked.
 *
 * It begins with one account (user's decision, 2026-12-16), whose password everybody knows: it has to be changed at the first
 * sign-in.
 *
 * A file that cannot be read stops nothing but the sign-in: the cluster runs, and a one-time link still opens the UI
 */
export class Accounts extends People {
    public readonly mode: AccountsMode = 'builtin'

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
            plugins: [new UniquePlugin({attributes: ['uid', 'mail']})],
            access: {admins: [SERVICE], adminPasswords: {[SERVICE]: password}},
            plaintextBind: 'none',
            //Both ways of the directory to lock somebody out are off: anybody could lock the administrator out with them.
            //SignIn limits the guesses
            bindThrottle: {maxFailures: 0, ipMaxFailures: 0, delay: 0},
            passwordPolicy: {
                //1: whatever comes as text. The first password comes as a hash, and only the supervisor can give one
                default: {checkQuality: this.simplePasswords ? 0 : 1, minLength: this.simplePasswords ? 1 : PASSWORD_LENGTH.min, maxLength: PASSWORD_LENGTH.max, mustChange: true, safeModify: true, maxRecordedFailure: 1}
            }
        })
        server.events.on('error', (error: Error): void => this.log.error('Accounts: %s', error.message))
        this.#server = server
        const exists: boolean = await entries.open(server.schema)
        await server.listen({path: this.socket, mode: 0o600})
        const client: LDAPPool = createLDAPClient({url: `ldapi://${encodeURIComponent(this.socket)}`, bindDN: SERVICE, password: password})
        if (!exists) {
            await entries.together((): Promise<void> => this.prepare(client))
            this.log.warn('Accounts: new directory in %s, with the administrator %s. Its password has to be changed at the first sign-in: do it now, as everybody knows the first one', this.file, FIRST_ACCOUNT.name)
        }
        if (entries.copyFailure) this.log.warn('No copy of the accounts could be made: %s', entries.copyFailure)
        this.#entries = entries
        //From here on the accounts are available
        this.#client = client
    }

    protected async close(): Promise<void> {
        const [client, server] = [this.#client, this.#server]
        this.#client = this.#server = this.#entries = undefined
        await client?.close().catch((): void => undefined)
        await server?.close().catch((): void => undefined)
    }

    /**
     * The entries of a new directory
     * @param client
     */
    protected async prepare(client: LDAPPool): Promise<void> {
        const directory: Directory = createDirectory(client)
        await directory.add(SUFFIX, {objectClass: ['dcObject', 'organization'], dc: 'k3nest', o: 'k3nest'})
        await directory.createOrganizationalUnit(SUFFIX, {ou: 'people'})
        const {name, password} = FIRST_ACCOUNT
        const dn: string = await this.createEntry(client, name, name, password, true)
        const [entry] = await directory.find(dn, {scope: 'base', attributes: ATTRIBUTES})
        await this.rights.set(entry.first('entryUUID')!, {name: name, displayName: name, role: 'administrator', namespaces: []})
    }

    /**
     * @param client
     * @param username
     * @param displayName
     * @param password it is not judged here, and hashed at once: the directory takes what looks like a hash for one when the supervisor
     * writes it, whatever it costs to check, and no text as short as the first password
     * @param mustChange
     */
    protected async createEntry(client: LDAPPool, username: string, displayName: string, password: string, mustChange: boolean): Promise<string> {
        const dn: string = await createDirectory(client).createUser(PEOPLE, {uid: username, cn: username, sn: username, ...displayName && displayName !== username ? {displayName: displayName} : {}, userPassword: await new PasswordSchemes().hash(password)})
        await this.keepPassword(client, dn, mustChange)
        return dn
    }

    public nameOf(typed: string): string | undefined {
        return usernameOf(typed)
    }

    public async state(): Promise<SetupView['state']> {
        if (!this.#client || !this.rights.available) return 'accountsUnavailable'
        return (await this.administrators()).length ? 'ready' : 'noAdministrator'
    }

    protected async check(name: string, password: string): Promise<Check> {
        const entry: Entry | undefined = await this.entry('uid', name)
        //Should the directory ever take another name for this one, its guesses would be counted under a wrong name
        if (!entry || nameOf(entry) !== name) return {ok: false, reason: 'unknownName'}
        const result: AuthenticationResult = await this.client.authenticate({username: name, password: password, base: PEOPLE, attributes: ATTRIBUTES})
        if (!result.ok) return {ok: false, name: name, reason: result.reason ?? 'error'}
        return {ok: true, person: personIn(result.entry!), mustChangePassword: result.mustChangePassword === true}
    }

    protected async person(id: string): Promise<Person | undefined> {
        const entry: Entry | undefined = await this.entry('entryUUID', id)
        return entry && personIn(entry)
    }

    public async administrators(): Promise<string[]> {
        return (await this.people()).filter(({id}: Person): boolean => this.rights.of(id)?.role === 'administrator').map(({name}: Person): string => name)
    }

    public async users(): Promise<UserView[]> {
        return (await this.people()).map(({id, name, displayName}: Person): UserView => {
            const record = this.rights.of(id)
            return {id: id, name: name, displayName: displayName, ...record ? {access: {role: record.role, namespaces: record.namespaces}} : {}}
        })
    }

    protected async hasAdministratorBeside(id: string): Promise<boolean> {
        return (await this.people()).some((person: Person): boolean => person.id !== id && this.rights.of(person.id)?.role === 'administrator')
    }

    public async add({name, displayName, password, role, namespaces}: NewUser, signal?: AbortSignal): Promise<Person> {
        return (await this.create(name, password ?? '', role, {mustChangePassword: true, displayName: displayName, namespaces: namespaces, signal: signal})).identity
    }

    /**
     * Everybody who has an account is in the list already
     */
    public async search(): Promise<FoundUser[]> {
        return []
    }

    /**
     * Make an account
     * @param typed
     * @param password
     * @param role
     * @param options mustChangePassword: the password was chosen by somebody else
     */
    public async create(typed: string, password: string, role: Role, options: { mustChangePassword: boolean, displayName?: string, namespaces?: string[], signal?: AbortSignal }): Promise<Vouched> {
        const username: string | undefined = usernameOf(typed)
        if (!username) throw new AccessException('E_USERNAME')
        this.judge(password, username)
        return this.change(username, async (): Promise<Identity> => {
            this.checkOrder(options.signal)
            if (await this.entry('uid', username)) throw new AccessException('E_USER_EXISTS', {name: username})
            await this.createEntry(this.client, username, options.displayName?.trim() ?? '', password, options.mustChangePassword)
            const person: Person = personIn(await this.entryOf(username))
            await this.rights.set(person.id, {name: person.name, displayName: person.displayName, role: role, namespaces: options.namespaces ?? []})
            return this.identityOf(person)!
        }, (identity: Identity): Vouched => ({identity: identity, changes: this.changed(identity)}))
    }

    public async remove(id: string, signal?: AbortSignal): Promise<void> {
        const {name} = await this.known(id)
        await this.change(name, async (): Promise<void> => {
            this.checkOrder(signal)
            //Another account may have the name by now
            const {dn} = await this.entryOf(name, id)
            await this.keepAdministrator(id)
            //First the rights: an account without them opens nothing, should the rest fail
            await this.rights.set(id, undefined)
            this.changed({id: id, name: name}, 'accessChanged')
            await createDirectory(this.client).delete(dn)
        }, (): void => undefined)
    }

    public async resetPassword(id: string, password: string, signal?: AbortSignal): Promise<void> {
        await this.setPassword((await this.known(id)).name, password, {mustChangePassword: true, id: id, signal: signal})
    }

    /**
     * @param username
     * @param password
     * @param options id: of the account that is meant
     */
    public async setPassword(username: string, password: string, options: { mustChangePassword: boolean, id?: string, signal?: AbortSignal }): Promise<Vouched> {
        this.judge(password, username)
        return this.change(username, async (): Promise<Identity> => {
            this.checkOrder(options.signal)
            const {dn} = await this.entryOf(username, options.id)
            await createDirectory(this.client).setPassword(dn, password)
            await this.keepPassword(this.client, dn, options.mustChangePassword)
            return this.existing(username)
        }, (identity: Identity): Vouched => ({identity: identity, changes: this.changed(identity, 'passwordChanged')}))
    }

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
        }, (changed: Identity | undefined): Vouched | undefined => changed && {identity: changed, changes: this.changed(changed, 'passwordChanged')})
    }

    /**
     * Put the copy in the place of a damaged or missing file. A damaged one is copied aside first and then written over: at
     * every moment there is a file, or the copy without one, which is noticed at the next start
     * @returns when the copy was made, and where the damaged file is kept
     */
    public async restore(): Promise<{ madeAt: string, damaged?: string }> {
        return this.inTurn(async (): Promise<{ madeAt: string, damaged?: string }> => {
            const rights: string | undefined = this.rights.available ? undefined : await this.rights.restore()
            if (rights && this.#client) return {madeAt: rights}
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
            this.countAll()
            this.log.warn('The accounts were restored as they were at %s', madeAt.toISOString())
            return {madeAt: madeAt.toISOString(), ...(damaged ? {damaged: aside} : {})}
        })
    }

    protected override changed(person: Pick<Person, 'id' | 'name'>, reason?: SessionEnd): number {
        if (this.#entries?.copyFailure) this.log.error('The copy of the accounts is not as new as they are: %s. Restoring it would bring back an older state', this.#entries.copyFailure)
        return super.changed(person, reason)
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
            this.count(name)
            //The disk refuses the file
            if (error instanceof LDAPResultException && error.code === ResultCode.unavailable) {
                this.log.error('Accounts: %s', error.diagnosticMessage || error.message)
                throw new AccessException('E_ACCOUNTS')
            }
            throw error
        })
    }

    /**
     * A password set by the supervisor has to be changed at the next sign-in, unless the person chose it
     * @param client
     * @param dn
     * @param mustChange
     */
    protected async keepPassword(client: LDAPPool, dn: string, mustChange: boolean): Promise<void> {
        const [entry] = await createDirectory(client).find(dn, {scope: 'base', attributes: ['pwdReset']})
        const flag: boolean = entry?.first('pwdReset') === 'TRUE'
        if (flag === mustChange) return
        const change: Change = mustChange
            ? {operation: 'replace', attribute: 'pwdReset', values: 'TRUE'}
            : {operation: 'delete', attribute: 'pwdReset'}
        await client.modify(dn, change)
    }

    protected judge(password: string, username: string): void {
        const fault: PasswordFault | undefined = passwordFault(password, username)
        if (fault && (!this.simplePasswords || fault === 'tooLong')) throw new AccessException('E_PASSWORD', {reason: fault})
    }

    protected async entry(attribute: 'uid' | 'entryUUID', value: string): Promise<Entry | undefined> {
        const filter = {type: 'equality', attribute: attribute, value: Buffer.from(value)} as const
        return (await this.client.search(PEOPLE, {scope: 'one', filter: filter, attributes: ATTRIBUTES})).entries[0]
    }

    /**
     * @param username
     * @param id of the account that is meant, where that is known
     */
    protected async entryOf(username: string, id?: string): Promise<Entry> {
        const entry: Entry | undefined = await this.entry('uid', username)
        if (!entry || id && entry.first('entryUUID') !== id) throw new AccessException('E_USER_UNKNOWN')
        return entry
    }

    protected async known(id: string): Promise<Person> {
        const person: Person | undefined = await this.person(id)
        if (!person) throw new AccessException('E_USER_UNKNOWN')
        return person
    }

    protected async existing(username: string): Promise<Identity> {
        const person: Person = personIn(await this.entryOf(username))
        const identity: Identity | undefined = this.identityOf(person)
        if (!identity) throw new AccessException('E_NO_ACCESS')
        return identity
    }

    protected async people(): Promise<Person[]> {
        const {entries} = await this.client.search(PEOPLE, {scope: 'one', attributes: ATTRIBUTES})
        return entries.map(personIn).sort((one: Person, other: Person): number => one.name.localeCompare(other.name))
    }
}
