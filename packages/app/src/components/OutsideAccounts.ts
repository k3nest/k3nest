import {DTO} from 'lakutata'
import {Configurable} from 'lakutata/decorator/di'
import {type AuthenticationResult, createLDAPClient, type Entry, Filter, guidToString, LDAPInvalidCredentialsException, type LDAPPool, parseUserAccountControl} from '@lakutata/ldap-engine'
import type {Access, AccessCode, AccountsMode, FoundUser, Identity, NewUser, SetupView, UserView} from 'shared/access'
import {AccessException} from '../exceptions/AccessException.js'
import {complain} from '../lib/complain.js'
import {type Check, People, type Person, type Vouched} from './People.js'
import type {RightsRecord} from './Rights.js'

/**
 * The name somebody signs in with, where it is not said: Active Directory has the first, everybody else the second
 */
const NAMES: readonly string[] = ['sAMAccountName', 'uid']

/**
 * What stays the same when somebody gets another name, and is never given twice: of OpenLDAP and most others, of Active Directory,
 * FreeIPA, 389 Directory Server and eDirectory
 */
const IDS: readonly string[] = ['entryUUID', 'objectGUID', 'ipaUniqueID', 'nsUniqueId', 'GUID']

const STATES: readonly string[] = ['userAccountControl', 'nsAccountLock', 'pwdAccountLockedTime']

/**
 * A lock without an end: an administrator of the directory has disabled the account
 */
const DISABLED: string = '000001010000Z'

const FOUND: number = 20

/**
 * How a server refuses one account, such as a locked one, other than by a wrong password: constraintViolation,
 * inappropriateAuthentication, insufficientAccessRights and unwillingToPerform. Everything else is a fault of the server
 */
const REFUSALS: ReadonlySet<number> = new Set([19, 48, 50, 53])

/**
 * How long it may take to reach a server, in milliseconds: there may be another one, and few can wait at the same time
 */
const CONNECT: number = 3000

/**
 * What the person is told although the sign-in is refused: the directory says so only for the right password, or it is no secret
 */
const TOLD: Readonly<Record<string, AccessCode>> = {passwordExpired: 'E_DIRECTORY_PASSWORD', mustChangePassword: 'E_DIRECTORY_PASSWORD'}

/**
 * The people of an LDAP server outside, such as OpenLDAP or Active Directory, set by the environment of the container (user's
 * decision, 2026-12-16). k3nest reads there and checks passwords, and changes nothing: accounts are made, changed and removed in
 * the tool of that server. Who of them may do what is kept by k3nest, and somebody without a role is not let in. Only who is an
 * administrator may be left to that server, with a filter (user's wish, 2026-12-19)
 */
export class OutsideAccounts extends People {
    public readonly mode: AccountsMode = 'external'

    /**
     * Tried in this order
     */
    @Configurable(DTO.Array(DTO.String()).min(1).required())
    public readonly servers: readonly string[]

    /**
     * Where the accounts are
     */
    @Configurable(DTO.String().required())
    protected readonly base: string

    /**
     * Who looks for them, and for nothing else: an account that may read is enough. Without it nobody is named
     */
    @Configurable(DTO.String())
    protected readonly bindDN: string | undefined

    @Configurable(DTO.String())
    protected readonly bindPassword: string | undefined

    /**
     * The attribute with the name somebody signs in with
     */
    @Configurable(DTO.String())
    protected readonly nameAttribute: string | undefined

    /**
     * Which entries are people that may be found. Only with what every server knows: one that does not know a class finds nobody
     * where it is excluded (seen with OpenLDAP and computer)
     */
    @Configurable(DTO.String())
    protected readonly filter: string = '(objectClass=person)'

    /**
     * Which of them are administrators, without anybody giving them the role
     */
    @Configurable(DTO.String())
    protected readonly adminFilter: string | undefined

    @Configurable(DTO.Boolean())
    protected readonly startTLS: boolean = false

    /**
     * The certificate of the authority of the server, where the system does not know it
     */
    @Configurable(DTO.String())
    protected readonly authority: string | undefined

    /**
     * How long an answer may take, in milliseconds: somebody waits at the sign-in
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly patience: number = 8000

    #client: LDAPPool

    #who: Filter

    #admins: Filter | undefined

    protected async init(): Promise<void> {
        this.#who = Filter.parse(this.filter)
        this.#admins = this.adminFilter ? Filter.parse(this.adminFilter) : undefined
        //It connects once somebody asks
        this.#client = createLDAPClient({
            url: [...this.servers],
            startTLS: this.startTLS,
            connectTimeout: Math.min(CONNECT, this.patience),
            timeout: this.patience,
            ...this.bindDN ? {bindDN: this.bindDN, password: this.bindPassword ?? ''} : {},
            ...this.authority ? {tls: {ca: this.authority}} : {}
        })
    }

    /**
     * Not awaited: the machines wait for no directory, which may even run in this cluster
     */
    protected async launched(): Promise<void> {
        const servers: string = this.servers.join(', ')
        if (!this.startTLS && this.servers.some((url: string): boolean => url.startsWith('ldap:'))) this.log.warn('The passwords go to the LDAP server without encryption: use ldaps:// or LDAP_START_TLS=1 where it has TLS')
        await this.ask(this.#client.search(this.base, {scope: 'base', attributes: ['objectClass'], sizeLimit: 1})).then((): void => this.log.info('The accounts are those of %s', servers), (): void => undefined)
        if (!this.#admins) return
        //A filter with a mistake is no error for the server: it finds nobody
        await this.ask(this.#client.search(this.base, {filter: Filter.and(this.#who, this.#admins), attributes: this.attributes, sizeLimit: 1})).then(({entries}): void => {
            if (!entries.length) this.log.warn('LDAP_ADMIN_FILTER finds nobody who could be an administrator')
        }, (): void => undefined)
    }

    protected async destroy(): Promise<void> {
        await this.#client.close().catch((): void => undefined)
    }

    public nameOf(typed: string): string | undefined {
        if (/\p{Default_Ignorable_Code_Point}|\p{Cc}/u.test(typed)) return undefined
        const name: string = typed.trim().normalize('NFKC').toLowerCase().normalize('NFKC')
        //emergency: how a session without an account is named
        return name && name.length <= 128 && name !== 'emergency' ? name : undefined
    }

    public async state(): Promise<SetupView['state']> {
        if (!this.rights.available) return 'accountsUnavailable'
        //Who they are is seen when they sign in. Nothing is asked for it, as anybody can have this answered
        return this.#admins || (await this.administrators()).length ? 'ready' : 'noAdministrator'
    }

    public async administrators(): Promise<string[]> {
        //One by a filter that is not set any more is none, though nobody has taken the record away yet
        return this.rights.all().filter(([, {role, byFilter}]: [string, RightsRecord]): boolean => role === 'administrator' && (!byFilter || !!this.#admins)).map(([, {name}]: [string, RightsRecord]): string => name).sort()
    }

    /**
     * Who was given something. All the others of the directory may be thousands: they are looked for by name
     */
    public async users(): Promise<UserView[]> {
        //Who is no administrator any more there is none here either. A server that does not answer changes nothing
        await Promise.all(this.rights.all().filter(([, {byFilter}]: [string, RightsRecord]): boolean => !!byFilter).map(([id]: [string, RightsRecord]): Promise<unknown> => this.identity(id).catch((): void => undefined)))
        return this.rights.all()
            .map(([id, {name, displayName, role, namespaces, byFilter}]: [string, RightsRecord]): UserView => ({id: id, name: name, displayName: displayName, access: {role: role, namespaces: namespaces}, ...byFilter ? {byFilter: byFilter} : {}}))
            .sort((one: UserView, other: UserView): number => one.name.localeCompare(other.name))
    }

    public async search(text: string): Promise<FoundUser[]> {
        const part: string = text.trim()
        if (!part) return []
        const filter: Filter = Filter.and(this.#who, Filter.or(...[...this.names, 'cn', 'displayName'].map((attribute: string): Filter => Filter.substrings(attribute, {any: [part]}))))
        const {entries} = await this.ask(this.#client.search(this.base, {filter: filter, attributes: this.attributes, sizeLimit: FOUND}))
        return entries.map((entry: Entry): Person | undefined => this.personIn(entry)).filter((person: Person | undefined): person is Person => !!person)
    }

    public async setAccess(id: string, access: Access, signal?: AbortSignal): Promise<void> {
        if (this.rights.of(id)?.byFilter) throw new AccessException('E_ROLE_OUTSIDE')
        return super.setAccess(id, access, signal)
    }

    /**
     * Somebody as they are now, administrator or not any more as the directory says
     * @param id
     */
    public async identity(id: string): Promise<Identity | undefined> {
        const person: Person | undefined = await this.person(id)
        await this.settle(id, person)
        return person && this.identityOf(person)
    }

    /**
     * Keep the record of somebody as LDAP_ADMIN_FILTER has it now: who matches it is an administrator, whatever was given here
     * before, and who does not any more has nothing left. It is a record like any other, as the list of the users and the tokens of
     * their programs go by it
     * @param id
     * @param person undefined when the account is gone or disabled
     */
    protected async settle(id: string, person: Person | undefined): Promise<void> {
        const matches: boolean = !!person && await this.isAdministrator(person)
        if (matches === !!this.rights.of(id)?.byFilter) return
        await this.inTurn(async (): Promise<void> => {
            const record: RightsRecord | undefined = this.rights.of(id)
            if (matches === !!record?.byFilter) return
            if (matches) return this.give(person!, {role: 'administrator', namespaces: []}, true)
            await this.rights.set(id, undefined)
            this.changed({id: id, name: record!.name}, 'accessChanged')
        })
    }

    /**
     * The server decides, never this side: what a filter asks for, such as memberOf, may be made by the server for the question only
     */
    protected async isAdministrator({id, name}: Person): Promise<boolean> {
        if (!this.#admins) return false
        const {entries} = await this.ask(this.#client.search(this.base, {filter: Filter.and(this.#admins, this.filterOf(name)), attributes: this.attributes, sizeLimit: 2}))
        return entries.some((entry: Entry): boolean => this.personIn(entry)?.id === id)
    }

    protected async hasAdministratorBeside(id: string): Promise<boolean> {
        return !!this.#admins || this.rights.all().some(([other, {role}]: [string, RightsRecord]): boolean => other !== id && role === 'administrator')
    }

    public async add({name: typed, role, namespaces}: NewUser, signal?: AbortSignal): Promise<Person> {
        const name: string | undefined = this.nameOf(typed)
        if (!name) throw new AccessException('E_USERNAME')
        return this.inTurn(async (): Promise<Person> => {
            this.checkOrder(signal)
            const person: Person | undefined = await this.named(name)
            if (!person) throw new AccessException('E_USER_UNKNOWN')
            if (this.rights.of(person.id)) throw new AccessException('E_USER_EXISTS', {name: person.name})
            await this.give(person, {role: role, namespaces: namespaces})
            return person
        })
    }

    public async remove(id: string, signal?: AbortSignal): Promise<void> {
        await this.inTurn(async (): Promise<void> => {
            this.checkOrder(signal)
            const record: RightsRecord | undefined = this.rights.of(id)
            if (!record) throw new AccessException('E_USER_UNKNOWN')
            if (record.byFilter) throw new AccessException('E_ROLE_OUTSIDE')
            await this.keepAdministrator(id)
            await this.rights.set(id, undefined)
            this.changed({id: id, name: record.name}, 'accessChanged')
        })
    }

    public async setPassword(): Promise<Vouched> {
        throw new AccessException('E_DIRECTORY_OUTSIDE')
    }

    public async resetPassword(): Promise<void> {
        throw new AccessException('E_DIRECTORY_OUTSIDE')
    }

    public async changePassword(): Promise<Vouched | undefined> {
        throw new AccessException('E_DIRECTORY_OUTSIDE')
    }

    /**
     * The accounts are not here, but what they may do is
     */
    public async restore(): Promise<{ madeAt: string }> {
        return this.inTurn(async (): Promise<{ madeAt: string }> => {
            if (this.rights.available) throw new AccessException('E_DIRECTORY_OUTSIDE')
            return {madeAt: await this.rights.restore()}
        })
    }

    protected async check(name: string, password: string): Promise<Check> {
        //First the account: a directory takes several spellings for one name, and each of them would get its own guesses
        const entry: Entry | undefined = await this.entryNamed(name)
        if (!entry) return {ok: false, reason: 'unknownName'}
        const person: Person | undefined = this.personIn(entry)
        if (!person) return {ok: false, name: name, reason: 'accountDisabled'}
        const result: AuthenticationResult = await this.ask(this.#client.authenticate({
            username: name,
            password: password,
            bindName: (): string => entry.dn.toString(),
            //Whether there is TLS is for who runs the server to decide: see launched()
            requireTLS: false
        }))
        if (result.reason === 'error' && !REFUSALS.has(result.error?.code ?? 0)) throw this.failed(result.error ?? new Error(result.detail ?? 'the password cannot be checked'))
        if (!result.ok) return {ok: false, name: name, reason: result.reason!, ...TOLD[result.reason!] ? {code: TOLD[result.reason!]} : {}}
        //It is right, but was given by somebody else: it is changed there, as k3nest cannot
        if (result.mustChangePassword) return {ok: false, name: name, reason: 'mustChangePassword', code: 'E_DIRECTORY_PASSWORD'}
        await this.renamed(person)
        await this.settle(person.id, person)
        return {ok: true, person: person, mustChangePassword: false}
    }

    protected async person(id: string): Promise<Person | undefined> {
        const record: RightsRecord | undefined = this.rights.of(id)
        const person: Person | undefined = record && await this.named(record.name)
        //Somebody else may have the name by now
        return person?.id === id ? person : undefined
    }

    /**
     * Keep the names of somebody who has rights as they are in the directory now: they are shown in the list
     */
    protected async renamed({id, name, displayName}: Person): Promise<void> {
        const record: RightsRecord | undefined = this.rights.of(id)
        if (!record || record.name === name && record.displayName === displayName) return
        await this.inTurn(async (): Promise<void> => {
            const now: RightsRecord | undefined = this.rights.of(id)
            if (now) await this.rights.set(id, {...now, name: name, displayName: displayName})
        }).catch((error: Error): void => this.log.warn('The new name of %s is not written down: %s', name, error.message))
    }

    protected async named(name: string): Promise<Person | undefined> {
        const entry: Entry | undefined = await this.entryNamed(name)
        return entry && this.personIn(entry)
    }

    /**
     * The one account with exactly this name: not one that the directory only takes for the same, nor one of two
     * @param name in its one form
     */
    protected async entryNamed(name: string): Promise<Entry | undefined> {
        const {entries} = await this.ask(this.#client.search(this.base, {filter: this.filterOf(name), attributes: this.attributes, sizeLimit: 2}))
        return entries.length === 1 && this.nameIn(entries[0]) === name ? entries[0] : undefined
    }

    protected nameIn(entry: Entry): string | undefined {
        const [written] = this.names.flatMap((attribute: string): string[] => entry.get(attribute))
        return written === undefined ? undefined : this.nameOf(written)
    }

    protected get names(): readonly string[] {
        return this.nameAttribute ? [this.nameAttribute] : NAMES
    }

    protected get attributes(): string[] {
        return [...this.names, 'displayName', 'cn', ...IDS, ...STATES]
    }

    protected filterOf(name: string): Filter {
        return Filter.and(this.#who, Filter.or(...this.names.map((attribute: string): Filter => Filter.equal(attribute, name))))
    }

    /**
     * @param entry
     * @returns undefined when the account is disabled, or has no name
     */
    protected personIn(entry: Entry): Person | undefined {
        const name: string | undefined = this.nameIn(entry)
        //A computer is a person too for Active Directory, and its name ends like this
        if (!name || name.endsWith('$')) return undefined
        const control: string | undefined = entry.first('userAccountControl')
        if (control && parseUserAccountControl(control).accountDisable || entry.first('nsAccountLock')?.toLowerCase() === 'true' || entry.first('pwdAccountLockedTime') === DISABLED) return undefined
        return {id: this.idOf(entry), name: name, displayName: entry.first('displayName') ?? entry.first('cn') ?? name}
    }

    protected idOf(entry: Entry): string {
        for (const attribute of IDS) {
            const [value] = entry.getBuffers(attribute)
            if (value?.length) return attribute === 'objectGUID' ? guidToString(value) : attribute === 'GUID' ? value.toString('hex') : value.toString('utf8').toLowerCase()
        }
        //By its name a new account would have the rights of an old one
        throw this.failed(new Error(`${entry.dn} has none of the attributes ${IDS.join(', ')}, by which k3nest knows an account again. The account k3nest signs in with may have to be allowed to read them`))
    }

    /**
     * Wait for the server. Why it does not answer is for the log: whoever signs in is told only that it does not
     * @param question
     */
    protected async ask<T>(question: Promise<T>): Promise<T> {
        return question.catch((error: Error): never => {
            if (error instanceof AccessException) throw error
            //The password of a person is no error: this one is about k3nest itself
            throw this.failed(error instanceof LDAPInvalidCredentialsException ? new Error(`it refuses LDAP_BIND_DN (${this.bindDN}) or its password`) : error)
        })
    }

    protected failed(error: Error): AccessException {
        //The engine leaves the message empty when nothing listens there
        //Anybody at the sign-in can cause it
        complain(this.log, 'The LDAP server %s does not answer as it should: %s', this.servers.join(', '), error.message || (error as NodeJS.ErrnoException).code || (error.cause as Error | undefined)?.message || 'it cannot be reached')
        return new AccessException('E_DIRECTORY')
    }
}
