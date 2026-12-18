import {Controller} from 'lakutata/com/entrypoint'
import {DELETE, GET, POST, Prefix} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import type {AccessToken, NewAccessToken} from 'shared/tokens'
import type {AccessTokens} from '../components/AccessTokens.js'
import type {Audit} from '../components/Audit.js'
import {TokenIdDTO, TokenOrderDTO} from '../dtos/TokenDTOs.js'
import {requires} from '../web/access.js'
import {CurrentSession} from '../web/CurrentSession.js'
import type {Session} from '../web/types.js'

/**
 * What lets the programs of an AI in, as one account each. Only administrators see them, and making or revoking one takes the password, as
 * with the other credentials
 */
@Prefix({route: '/api'})
export class TokenController extends Controller {
    @Inject('accessTokens')
    protected readonly tokens: AccessTokens

    @Inject('audit')
    protected readonly audit: Audit

    @Inject(CurrentSession)
    protected readonly current: CurrentSession

    @GET('/tokens', requires('settings.view'))
    public async list(): Promise<AccessToken[]> {
        return this.tokens.all()
    }

    /**
     * The answer has the secret, which is shown this once. It leaves only when its entry is in the audit log on the disk
     */
    @POST('/tokens', TokenOrderDTO, requires('cluster.credentials'))
    public async make(order: TokenOrderDTO): Promise<NewAccessToken> {
        const session: Session = this.current.session
        const made: NewAccessToken = await this.tokens.make(order, session.identity.name)
        const {id, purpose, account, expiresAt} = made.token
        await this.audit.confirm({action: 'token.make', result: 'done', session: session, target: id, params: {purpose: purpose, account: account.name, expires: expiresAt ?? 'never'}}).catch(async (error: Error): Promise<never> => {
            await this.tokens.revoke(id)
            throw error
        })
        return made
    }

    @DELETE('/tokens/:id', TokenIdDTO, requires('cluster.credentials'))
    public async revoke({id}: TokenIdDTO): Promise<void> {
        const session: Session = this.current.session
        const token: AccessToken | undefined = await this.tokens.revoke(id)
        if (token) this.audit.record({action: 'token.revoke', result: 'done', session: session, target: id, params: {purpose: token.purpose, account: token.account.name}})
    }
}
