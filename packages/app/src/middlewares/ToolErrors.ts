import {Exception, type ILogger} from 'lakutata'
import {type ActionInvocation, Middleware, type Next} from 'lakutata/com/entrypoint'
import {Inject} from 'lakutata/decorator/di'
import {describe} from '../web/responder.js'

/**
 * Something nobody expected, under the number it has in the log
 */
class ToolException extends Exception {
    public errno: string = 'E_INTERNAL'
}

/**
 * What the program of an AI is told about an error, as with a page: one that was not meant for people may contain anything, so it goes to
 * the log under a number, and the program gets the number
 */
export class ToolErrors extends Middleware {
    @Inject('log')
    protected readonly log: ILogger

    public async handle(_invocation: ActionInvocation, next: Next): Promise<unknown> {
        try {
            return await next()
        } catch (error) {
            //Called off: there is nothing wrong, and mostly nobody to tell
            if ((error as Error)?.name === 'AbortError') throw new Error('The call was ended')
            const {errno, errMsg} = describe(error, this.log).body
            throw errno === 'E_INTERNAL' ? new ToolException(errMsg!) : error
        }
    }
}
