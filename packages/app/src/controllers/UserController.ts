import {Controller} from 'lakutata/com/entrypoint'
import {DELETE, GET, POST, Prefix, PUT} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import type {Access, FoundUser, UsersView, UserView} from 'shared/access'
import {SYSTEM_NAMESPACES} from 'shared/credentials'
import type {Audit} from '../components/Audit.js'
import type {People} from '../components/People.js'
import {FindUserDTO, NewUserDTO, UserAccessDTO, UserIdDTO, UserPasswordDTO} from '../dtos/UserDTOs.js'
import {AccessException} from '../exceptions/AccessException.js'
import {IncompleteChangeException} from '../exceptions/RefusedException.js'
import {requires} from '../web/access.js'
import {CurrentSession} from '../web/CurrentSession.js'
import type {Session} from '../web/types.js'

/**
 * The names of many namespaces, in pieces that the audit log does not cut
 * @param namespaces
 */
export function namespacesOf(namespaces: readonly string[]): Record<string, string> {
    const pieces: string[] = []
    for (const name of namespaces) {
        if (pieces.length && pieces.at(-1)!.length + name.length < 290) pieces.push(`${pieces.pop()} ${name}`)
        else pieces.push(name)
    }
    return Object.fromEntries(pieces.map((piece: string, i: number): [string, string] => [i ? `namespaces${i + 1}` : 'namespaces', piece]))
}

/**
 * Who may open the UI, and what they may do there. For administrators, and nobody changes their own account here: whoever takes
 * their own rights away cannot give them back
 */
@Prefix({route: '/api'})
export class UserController extends Controller {
    @Inject('accounts')
    protected readonly accounts: People

    @Inject('audit')
    protected readonly audit: Audit

    @Inject(CurrentSession)
    protected readonly current: CurrentSession

    @GET('/users', requires('users.manage'))
    public async list(): Promise<UsersView> {
        const own: string = this.current.session.identity.id
        const {mode, servers} = this.accounts
        return {mode: mode, ...servers ? {servers: [...servers]} : {}, users: (await this.accounts.users()).map((user: UserView): UserView => user.id === own ? {...user, self: true} : user)}
    }

    /**
     * Look for accounts of the LDAP server outside that can be given a role
     */
    @GET('/directory', FindUserDTO, requires('users.manage'))
    public async search({text}: FindUserDTO): Promise<FoundUser[]> {
        return this.accounts.search(text)
    }

    @POST('/users', NewUserDTO, requires('users.manage'))
    public async add({name, displayName, password, role, namespaces}: NewUserDTO): Promise<void> {
        const access: Access = this.accessOf({role: role, namespaces: namespaces})
        await this.order('user.add', access, async (signal: AbortSignal): Promise<string> => (await this.accounts.add({name: name, displayName: displayName, password: password, ...access}, signal)).name)
    }

    @PUT('/users/:id/access', UserAccessDTO, requires('users.manage'))
    public async setAccess({id, role, namespaces}: UserAccessDTO): Promise<void> {
        const access: Access = this.accessOf({role: role, namespaces: namespaces})
        const name: string = await this.other(id)
        await this.order('user.access', access, (signal: AbortSignal): Promise<void> => this.accounts.setAccess(id, access, signal), name)
    }

    /**
     * The person has to choose another one at the next sign-in: this one is known to two
     */
    @POST('/users/:id/password', UserPasswordDTO, requires('users.manage'))
    public async setPassword({id, password}: UserPasswordDTO): Promise<void> {
        const name: string = await this.other(id)
        await this.order('user.password', undefined, (signal: AbortSignal): Promise<void> => this.accounts.resetPassword(id, password, signal), name)
    }

    @DELETE('/users/:id', UserIdDTO, requires('users.manage'))
    public async remove({id}: UserIdDTO): Promise<void> {
        const name: string = await this.other(id)
        await this.order('user.remove', undefined, (signal: AbortSignal): Promise<void> => this.accounts.remove(id, signal), name)
    }

    /**
     * Do something, and note it whatever comes of it: the session may have ended when it is done, and a part may be done when it fails
     * @param action
     * @param access what is given
     * @param task is told when the session ends, and gives the name where it was not known before
     * @param name
     */
    protected async order(action: string, access: Access | undefined, task: (signal: AbortSignal) => Promise<string | void>, name?: string): Promise<void> {
        const session: Session = this.current.session
        const given: Record<string, string> = access ? {given: access.role, ...namespacesOf(access.namespaces)} : {}
        try {
            const found: string | void = await task(session.signal)
            this.audit.record({action: action, result: 'done', session: session, target: name ?? (found || undefined), params: given})
        } catch (error) {
            this.audit.record({action: action, result: error instanceof AccessException ? 'refused' : 'failed', session: session, target: name, reason: (error as Error & { errno?: string }).errno ?? 'E_UNEXPECTED', params: given})
            throw error
        }
    }

    /**
     * The name of somebody else
     * @param id
     */
    protected async other(id: string): Promise<string> {
        if (id === this.current.session.identity.id) throw new AccessException('E_OWN_ACCOUNT')
        const user: UserView | undefined = (await this.accounts.users()).find((one: UserView): boolean => one.id === id)
        if (!user) throw new AccessException('E_USER_UNKNOWN')
        return user.name
    }

    protected accessOf({role, namespaces}: Access): Access {
        if (role !== 'operator') return {role: role, namespaces: []}
        const system: string | undefined = namespaces.find((name: string): boolean => SYSTEM_NAMESPACES.includes(name))
        if (system) throw new IncompleteChangeException('Who may change {namespace} has the whole cluster', {namespace: system})
        return {role: role, namespaces: namespaces}
    }
}
