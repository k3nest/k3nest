import {Component, type ILogger} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import type {Access, AccessCode, AccountsMode, FoundUser, Identity, NewUser, SetupView, UserView} from 'shared/access'
import {AccessException} from '../exceptions/AccessException.js'
import type {SessionEnd} from '../web/types.js'
import type {Rights, RightsRecord} from './Rights.js'

/**
 * Somebody as a directory knows them. What they may do is not its business
 */
export interface Person {
    readonly id: string
    readonly name: string
    readonly displayName: string
}

/**
 * Somebody as they are now, and after how many changes of the account that was read. Reading takes a while, and checking a
 * password longer: People.holds() tells whether it is still true
 */
export interface Vouched {
    readonly identity: Identity
    readonly changes: number
}

/**
 * The outcome of a sign-in. name: the account, when it exists, and reason: both for the audit log only. code: what the person is
 * told when the password was right
 */
export type Authentication =
    | { ok: true, vouched: Vouched, mustChangePassword: boolean }
    | { ok: false, name?: string, reason: string, code?: AccessCode }

/**
 * How often a password is checked again because the account was changed meanwhile
 */
const CHECKS: number = 3

/**
 * What a directory says about a password
 */
export type Check =
    | { ok: true, person: Person, mustChangePassword: boolean }
    | { ok: false, name?: string, reason: string, code?: AccessCode }

/**
 * The people who may open the UI. Where they come from is one of two: the directory of k3nest (Accounts), or an LDAP server
 * outside (OutsideAccounts). What they may do is kept here in both cases
 *
 * Emits changed, with the id of a person and why their sessions end: addListener('changed', …)
 */
export abstract class People extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('rights')
    protected readonly rights: Rights

    /**
     * How often each account was changed, by name. What was read or checked before a change is worth nothing after it
     */
    readonly #changes: Map<string, number> = new Map()

    /**
     * The change being made: each one looks at what there is first
     */
    #turn: Promise<unknown> = Promise.resolve()

    public abstract readonly mode: AccountsMode

    /**
     * The addresses of the server outside
     */
    public readonly servers: readonly string[] | undefined

    /**
     * The one form of a name, under which its wrong passwords are counted
     * @param typed
     * @returns undefined when it cannot be a name
     */
    public abstract nameOf(typed: string): string | undefined

    /**
     * Whether somebody can sign in
     */
    public abstract state(): Promise<SetupView['state']>

    /**
     * The names of the administrators who can sign in
     */
    public abstract administrators(): Promise<string[]>

    /**
     * Everybody there is something to say about
     */
    public abstract users(): Promise<UserView[]>

    /**
     * Give somebody rights who has none: the account is made, or looked for where it is
     * @param user
     * @param signal of the session that orders it: once it is aborted, nothing is begun
     */
    public abstract add(user: NewUser, signal?: AbortSignal): Promise<Person>

    /**
     * Look for accounts that can be given rights
     * @param text a part of the name
     */
    public abstract search(text: string): Promise<FoundUser[]>

    /**
     * Take somebody's rights away, and the account where it is one of k3nest
     * @param id
     * @param signal
     */
    public abstract remove(id: string, signal?: AbortSignal): Promise<void>

    /**
     * Give somebody a new password that has to be changed at the next sign-in
     * @param id
     * @param password
     * @param signal
     */
    public abstract resetPassword(id: string, password: string, signal?: AbortSignal): Promise<void>

    /**
     * Give somebody a new password without the old one, and end their sessions
     * @param username
     * @param password
     * @param options mustChangePassword: the password was chosen by somebody else
     */
    public abstract setPassword(username: string, password: string, options: { mustChangePassword: boolean }): Promise<Vouched>

    /**
     * Change one's own password, with the old one: the directory checks it
     * @param identity
     * @param current
     * @param next
     * @param signal of the session: once it is aborted, nothing is changed. Another change may have come first
     * @returns the person as they are now; undefined when the old password is wrong
     */
    public abstract changePassword(identity: Identity, current: string, next: string, signal: AbortSignal): Promise<Vouched | undefined>

    /**
     * Put a copy of the accounts in the place of a damaged file
     */
    public abstract restore(): Promise<{ madeAt: string, damaged?: string }>

    /**
     * Somebody as they are in the directory now
     * @param id
     * @returns undefined when the account is gone or disabled
     */
    protected abstract person(id: string): Promise<Person | undefined>

    /**
     * Have the directory check a password
     * @param name in its one form
     * @param password
     */
    protected abstract check(name: string, password: string): Promise<Check>

    /**
     * Whether an account is still as it was read: to be asked in the same moment in which something is done because of it
     * @param vouched
     */
    public holds({identity, changes}: Vouched): boolean {
        return this.changesOf(identity.name) === changes
    }

    /**
     * Check a password. The reasons of a refusal are for the audit log: the person is told one sentence, unless the password was right
     * @param typed
     * @param password
     */
    public async authenticate(typed: string, password: string): Promise<Authentication> {
        const name: string | undefined = this.nameOf(typed)
        if (!name) return {ok: false, reason: 'unknownName'}
        for (let check: number = 0; check < CHECKS; check++) {
            const changes: number = this.changesOf(name)
            const result: Check = await this.check(name, password)
            //The password or the rights were changed meanwhile: what was checked may have been the old one
            if (this.changesOf(name) !== changes) continue
            if (!result.ok) return result
            const identity: Identity | undefined = this.identityOf(result.person)
            return identity
                ? {ok: true, vouched: {identity: identity, changes: changes}, mustChangePassword: result.mustChangePassword}
                : {ok: false, name: name, reason: 'noRole', code: 'E_NO_ACCESS'}
        }
        return {ok: false, name: name, reason: 'changedMeanwhile'}
    }

    /**
     * Somebody as they are now
     * @param id
     * @returns undefined when the account is gone or disabled, or has no role
     */
    public async identity(id: string): Promise<Identity | undefined> {
        const person: Person | undefined = await this.person(id)
        return person && this.identityOf(person)
    }

    /**
     * Give somebody other rights. Their sessions end: what is open was opened with the former ones
     * @param id
     * @param access
     * @param signal
     */
    public async setAccess(id: string, access: Access, signal?: AbortSignal): Promise<void> {
        await this.inTurn(async (): Promise<void> => {
            this.checkOrder(signal)
            const person: Person | undefined = await this.person(id)
            if (!person) throw new AccessException('E_USER_UNKNOWN')
            if (access.role !== 'administrator') await this.keepAdministrator(id)
            await this.give(person, access)
        })
    }

    /**
     * Refuse when nobody could manage k3nest without somebody
     * @param id
     */
    protected async keepAdministrator(id: string): Promise<void> {
        if (this.rights.of(id)?.role === 'administrator' && !await this.hasAdministratorBeside(id)) throw new AccessException('E_LAST_ADMINISTRATOR')
    }

    /**
     * Whether somebody else is an administrator
     * @param id
     */
    protected abstract hasAdministratorBeside(id: string): Promise<boolean>

    /**
     * Who gave an order may have been signed out, or lost the right to give it, while it waited for its turn
     * @param signal
     */
    protected checkOrder(signal: AbortSignal | undefined): void {
        if (signal?.aborted) throw new AccessException('E_SIGN_IN')
    }

    /**
     * Write down what somebody may do, and end the sessions with the former rights
     * @param person
     * @param access
     * @param byFilter whether the directory gives it, and nobody here
     */
    protected async give({id, name, displayName}: Person, access: Access, byFilter?: true): Promise<void> {
        await this.rights.set(id, {name: name, displayName: displayName, role: access.role, namespaces: access.namespaces, ...byFilter ? {byFilter: byFilter} : {}})
        this.changed({id: id, name: name}, 'accessChanged')
    }

    protected identityOf({id, name, displayName}: Person): Identity | undefined {
        const record: RightsRecord | undefined = this.rights.of(id)
        return record && {id: id, name: name, displayName: displayName, role: record.role, namespaces: record.namespaces, emergency: false}
    }

    /**
     * Note that an account has changed, now that the change is on the disk, and end the sessions it concerns. Both in one
     * moment: whoever was let in before is thrown out, and what was checked before no longer lets anybody in
     * @param person
     * @param reason why the sessions end
     * @returns after how many changes the account is now
     */
    protected changed({id, name}: Pick<Person, 'id' | 'name'>, reason?: SessionEnd): number {
        const changes: number = this.count(name)
        if (reason) this.emit('changed', id, reason)
        return changes
    }

    protected changesOf(name: string): number {
        return this.#changes.get(name) ?? 0
    }

    protected count(name: string): number {
        const changes: number = this.changesOf(name) + 1
        this.#changes.set(name, changes)
        return changes
    }

    /**
     * Nobody may go on with what was read before
     */
    protected countAll(): void {
        for (const name of this.#changes.keys()) this.count(name)
    }

    protected inTurn<T>(task: () => Promise<T>): Promise<T> {
        const result: Promise<T> = this.#turn.then(task)
        this.#turn = result.catch((): void => undefined)
        return result
    }
}
