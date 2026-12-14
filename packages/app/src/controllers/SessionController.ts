import {Controller, type HTTPContext, Result, type StatusResult} from 'lakutata/com/entrypoint'
import {DELETE, GET, POST} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import type {SessionView, SignedIn} from 'shared/access'
import type {OpenedSession, Sessions} from '../components/Sessions.js'
import type {SignIn} from '../components/SignIn.js'
import type {Tickets} from '../components/Tickets.js'
import {ChangePasswordDTO, ConfirmDTO, SignInDTO, TicketDTO} from '../dtos/AccessDTOs.js'
import {AccessException} from '../exceptions/AccessException.js'
import {requires} from '../web/access.js'
import {CurrentSession} from '../web/CurrentSession.js'
import type {Front} from '../web/Front.js'
import type {Guard} from '../web/Guard.js'
import {type Peer, setSessionCookie} from '../web/peer.js'

/**
 * The answer that signs somebody in: the cookie, and the key for the page
 * @param opened
 * @param peer
 * @param view
 */
export function signedIn(opened: OpenedSession, peer: Peer, view: SessionView): StatusResult {
    return Result.status(200, {key: opened.key, session: view} satisfies SignedIn, {'Set-Cookie': setSessionCookie(peer, opened.cookie)})
}

/**
 * Signing in and out, and what concerns the person who is signed in
 */
export class SessionController extends Controller {
    @Inject('signIn')
    protected readonly signIn: SignIn

    @Inject('sessions')
    protected readonly sessions: Sessions

    @Inject('tickets')
    protected readonly tickets: Tickets

    @Inject('guard')
    protected readonly guard: Guard

    @Inject('front')
    protected readonly front: Front

    @Inject(CurrentSession)
    protected readonly current: CurrentSession

    protected get peer(): Peer {
        return this.guard.peer((this.context as HTTPContext).request)
    }

    /**
     * Sign in with a user name and a password
     * @param input
     */
    @POST('/api/session', SignInDTO, requires('public'))
    public async open(input: SignInDTO): Promise<StatusResult> {
        const opened: OpenedSession = await this.signIn.withPassword(input.username, input.password, this.peer.address)
        return signedIn(opened, this.peer, this.sessions.view(opened.session, this.front.served))
    }

    /**
     * Who is signed in, what they may do, and until when
     */
    @GET('/api/session', requires('signedIn'))
    public async show(): Promise<SessionView> {
        return this.sessions.view(this.current.session, this.front.served)
    }

    /**
     * Sign out: in every tab of this browser, with everything that is open
     */
    @DELETE('/api/session', requires('signedIn'))
    public async close(): Promise<StatusResult> {
        this.sessions.end(this.current.session, 'signedOut')
        return Result.status(200, null, {'Set-Cookie': setSessionCookie(this.peer, '')})
    }

    /**
     * Type the password again, before something dangerous
     * @param input
     */
    @POST('/api/session/confirm', ConfirmDTO, requires('signedIn'))
    public async confirm(input: ConfirmDTO): Promise<SessionView> {
        await this.signIn.confirm(this.current.session, input.password, this.peer.address)
        return this.show()
    }

    /**
     * The person is there, although nothing is asked for: the page sends this for somebody who reads a log, once a minute at
     * most. The guard has noted it
     */
    @POST('/api/session/active', requires('signedIn'))
    public async active(): Promise<SessionView> {
        return this.show()
    }

    /**
     * Change one's own password: every session of the person ends, and this browser gets a new one
     * @param input
     */
    @POST('/api/profile/password', ChangePasswordDTO, requires('signedIn'))
    public async changePassword(input: ChangePasswordDTO): Promise<StatusResult> {
        const opened: OpenedSession = await this.signIn.changePassword(this.current.session, input.current, input.next, this.peer.address)
        return signedIn(opened, this.peer, this.sessions.view(opened.session, this.front.served))
    }

    /**
     * Ask for a ticket, for a WebSocket or a download. What it needs depends on its target: see Tickets.issue()
     * @param input
     */
    @POST('/api/tickets', TicketDTO, requires('signedIn'))
    public async ticket(input: TicketDTO): Promise<{ ticket: string, expiresAt: string }> {
        if (this.sessions.mustChangePassword(this.current.session)) throw new AccessException('E_PASSWORD_CHANGE')
        return this.tickets.issue(this.current.session, input.kind, input.target)
    }
}
