import {type ActionInvocation, type HTTPContext, Middleware, type Next} from 'lakutata/com/entrypoint'
import {Inject} from 'lakutata/decorator/di'
import {MCP_CONTEXT_TYPE, type MCPContext} from '@lakutata/mcp'
import type {IncomingMessage} from 'node:http'
import {type Permission, PERMISSIONS} from 'shared/access'
import {AccessException} from '../exceptions/AccessException.js'
import {CurrentSession} from '../web/CurrentSession.js'
import type {Guard} from '../web/Guard.js'
import type {Session} from '../web/types.js'

/**
 * Checks what an action asks for, of a page or of a program that came with a token. The guard has let the request in; here it is decided
 * whether it may do this
 */
export class PermissionGuard extends Middleware {
    @Inject('guard')
    protected readonly guard: Guard

    @Inject(CurrentSession)
    protected readonly current: CurrentSession

    public async handle(invocation: ActionInvocation, next: Next): Promise<unknown> {
        const request: IncomingMessage = requestOf(invocation)
        const [requirement, ...more] = invocation.action.groups
        try {
            //Forgotten, or not clear: refused to everybody
            if (!requirement || more.length) throw new AccessException('E_FORBIDDEN', {permission: 'none'})
            if (requirement === 'public') return await next()
            const session: Session | undefined = this.guard.sessionOf(request)
            //Once more: the body has come in since, as slowly as the sender liked
            if (!session || session.signal.aborted) throw new AccessException('E_SIGN_IN')
            if (requirement !== 'signedIn') {
                if (!Object.hasOwn(PERMISSIONS, requirement)) throw new AccessException('E_FORBIDDEN', {permission: requirement})
                this.guard.permit(session, requirement as Permission, request)
            }
            this.current.session = session
            this.current.request = request
            return await next()
        } catch (error) {
            this.guard.refused(error, request, invocation.context.type === MCP_CONTEXT_TYPE ? (invocation.context as MCPContext).name : undefined)
            throw error
        }
    }
}

const requestOf = ({context}: ActionInvocation): IncomingMessage => context.type === MCP_CONTEXT_TYPE ? (context as MCPContext).authInfo!.extra!.request as IncomingMessage : (context as HTTPContext).request
