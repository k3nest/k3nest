import {type ActionInvocation, httpRequestOfContext, Middleware, type Next, type ServiceContext} from 'lakutata/com/entrypoint'
import {Inject} from 'lakutata/decorator/di'
import type {ControlToken} from '../components/ControlToken.js'
import {ControlRefusedException} from '../exceptions/ControlRefusedException.js'

/**
 * Refuses the requests to the control channel that do not carry its token
 */
export class ControlGuard extends Middleware {
    @Inject('controlToken')
    protected readonly controlToken: ControlToken

    public async handle(invocation: ActionInvocation, next: Next): Promise<unknown> {
        const request = httpRequestOfContext(invocation.context as ServiceContext)
        if (!this.controlToken.accepts(request?.headers.authorization)) throw new ControlRefusedException('The control channel needs the token of the supervisor')
        return next()
    }
}
