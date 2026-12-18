import {MCPTool} from '@lakutata/mcp'
import {Controller, Result, type StatusResult} from 'lakutata/com/entrypoint'
import {GET, POST, Prefix} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import type {Operation} from 'shared'
import {type Permission, permissionToDecide} from 'shared/access'
import type {Audit} from '../components/Audit.js'
import type {Operations} from '../components/Operations.js'
import {DecideDTO, OperationIdDTO, OperationLogDTO, OperationsDTO} from '../dtos/OperationDTOs.js'
import {AccessException} from '../exceptions/AccessException.js'
import {FORWARD, requires} from '../web/access.js'
import {CurrentSession} from '../web/CurrentSession.js'
import type {Guard} from '../web/Guard.js'
import type {Session} from '../web/types.js'

const PAGE: number = 50

/**
 * The operations, for the UI. What is decided here is written into the audit log, with who did it
 */
@Prefix({route: '/api/operations'})
export class OperationController extends Controller {
    @Inject('operations')
    protected readonly operations: Operations

    @Inject('guard')
    protected readonly guard: Guard

    @Inject('audit')
    protected readonly audit: Audit

    @Inject(CurrentSession)
    protected readonly current: CurrentSession

    /**
     * The newest first, 50 at most
     */
    @GET('/', OperationsDTO, requires('cluster.view'))
    public async list({node, cursor}: OperationsDTO): Promise<Operation[]> {
        return this.operations.all.filter((operation: Operation): boolean => (!node || operation.node === node) && (!cursor || operation.id < cursor)).slice(0, PAGE)
    }

    @GET('/:id', OperationIdDTO, requires('cluster.view'))
    public async get({id}: OperationIdDTO): Promise<Operation> {
        return this.operations.get(id)
    }

    @GET('/:id/log', OperationLogDTO, requires('cluster.view'))
    public async log({id, after}: OperationLogDTO): Promise<{ text: string, size: number }> {
        return this.operations.logOf(id, after)
    }

    /**
     * Answer an operation. Whoever may give an order may decide about it, and nobody else: "force" on a removal is an order to
     * destroy something. Going on takes what the order took, the password of the last minutes among it; the way back only the
     * permission, so that a removal can be stopped at once
     * @param input
     */
    @POST('/:id/decide', DecideDTO, requires('operations.decide'))
    @MCPTool('decide_operation', DecideDTO, {description: 'Answer an operation that waits, was interrupted or has failed, with one of its choices. force goes on although something is lost: only when the person has said so', destructive: true, ...requires('operations.decide')})
    public async decide({id, choice}: DecideDTO): Promise<StatusResult> {
        const {kind, node} = this.operations.get(id)
        const session: Session = this.current.session
        const permission: Permission = permissionToDecide(kind)
        if (!session.may(permission)) throw new AccessException('E_FORBIDDEN', {permission: permission})
        if (FORWARD.has(choice)) {
            this.guard.permit(session, permission, this.current.request)
            //Of a rebuild it is not known here whether something is lost with it
            if (kind === 'node.rebuild') session.requireFresh()
        }
        //Nothing was waited for: the session is the one of this moment
        const operation: Operation = await this.operations.decide(id, choice)
        this.audit.record({action: 'operation.decide', result: 'done', session: session, target: node ?? kind, operation: id, params: {choice: choice, kind: kind}})
        return Result.status(202, operation)
    }
}
