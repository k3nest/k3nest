import {Controller} from 'lakutata/com/entrypoint'
import {DELETE, GET, POST, Prefix} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import {type CredentialsView, isOfNamespace, type NewCredential, SYSTEM_NAMESPACES} from 'shared/credentials'
import type {Audit} from '../components/Audit.js'
import type {Credentials} from '../components/Credentials.js'
import {CredentialIdDTO, CredentialOrderDTO} from '../dtos/CredentialDTOs.js'
import {IncompleteChangeException} from '../exceptions/RefusedException.js'
import {requires} from '../web/access.js'
import {CurrentSession} from '../web/CurrentSession.js'
import type {Session} from '../web/types.js'

const NEVER: AbortSignal = new AbortController().signal

/**
 * What lets other programs into the cluster. Only administrators see them, and making or revoking one takes the password
 */
@Prefix({route: '/api'})
export class CredentialController extends Controller {
    @Inject('credentials')
    protected readonly credentials: Credentials

    @Inject('audit')
    protected readonly audit: Audit

    @Inject(CurrentSession)
    protected readonly current: CurrentSession

    @GET('/credentials', requires('settings.view'))
    public async list(): Promise<CredentialsView> {
        return this.credentials.all(this.signal ?? NEVER)
    }

    /**
     * The answer has the token, which is shown this once. It leaves only when its entry is in the audit log on the disk
     */
    @POST('/credentials', CredentialOrderDTO, requires('cluster.credentials'))
    public async make({purpose, right, namespace, days, address}: CredentialOrderDTO): Promise<NewCredential> {
        if (isOfNamespace(right) !== !!namespace) throw new IncompleteChangeException('This right needs a namespace, or takes none: {right}', {right: right})
        if (right === 'namespaceEditor' && SYSTEM_NAMESPACES.includes(namespace!)) throw new IncompleteChangeException('Who may change {namespace} has the whole cluster', {namespace: namespace!})
        const session: Session = this.current.session
        const made: NewCredential = await this.credentials.make({purpose: purpose.trim(), right: right, ...namespace ? {namespace: namespace} : {}, days: days, address: address}, session.identity.name, NEVER)
        const {id, expiresAt} = made.credential
        await this.audit.confirm({action: 'credential.make', result: 'done', session: session, target: id, params: {purpose: purpose, right: right, ...namespace ? {namespace: namespace} : {}, expires: expiresAt ?? 'never'}}).catch(async (error: Error): Promise<never> => {
            await this.credentials.revoke(id, NEVER)
            throw error
        })
        return made
    }

    @DELETE('/credentials/:id', CredentialIdDTO, requires('cluster.credentials'))
    public async revoke({id}: CredentialIdDTO): Promise<void> {
        const session: Session = this.current.session
        const credential = await this.credentials.revoke(id, NEVER)
        if (credential) this.audit.record({action: 'credential.revoke', result: 'done', session: session, target: id, params: {purpose: credential.purpose}})
    }
}
