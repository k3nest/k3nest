import {Controller, type HTTPContext, type StatusResult} from 'lakutata/com/entrypoint'
import {GET, POST} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import type {EnterRequest, LinkView, SetupView} from 'shared/access'
import type {People} from '../components/People.js'
import type {OpenedSession, Sessions} from '../components/Sessions.js'
import type {SignIn} from '../components/SignIn.js'
import {EnterDTO} from '../dtos/AccessDTOs.js'
import {requires} from '../web/access.js'
import type {Front} from '../web/Front.js'
import type {Guard} from '../web/Guard.js'
import type {Peer} from '../web/peer.js'
import {signedIn} from './SessionController.js'

/**
 * What answers before anybody can sign in
 */
export class SetupController extends Controller {
    @Inject('accounts')
    protected readonly accounts: People

    @Inject('signIn')
    protected readonly signIn: SignIn

    @Inject('sessions')
    protected readonly sessions: Sessions

    @Inject('guard')
    protected readonly guard: Guard

    @Inject('front')
    protected readonly front: Front

    /**
     * Which page a visitor needs. Nothing else is told to a stranger
     */
    @GET('/api/setup', requires('public'))
    public async state(): Promise<SetupView> {
        return {state: await this.accounts.state(), mode: this.accounts.mode}
    }

    /**
     * Use the one-time link of k3nest admin link
     * @param input
     */
    @POST('/api/enter', EnterDTO, requires('public'))
    public async enter(input: EnterDTO): Promise<LinkView | StatusResult> {
        const peer: Peer = this.guard.peer((this.context as HTTPContext).request)
        const request: EnterRequest = {secret: input.secret, action: input.action, username: input.username, password: input.password}
        if (request.action === 'look') return this.signIn.look(request.secret, peer.address)
        const opened: OpenedSession = await this.signIn.withLink(request, peer.address)
        return signedIn(opened, peer, this.sessions.view(opened.session, this.front.served))
    }
}
