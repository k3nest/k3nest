import {Provider} from 'lakutata'
import {Autoload, Scoped} from 'lakutata/decorator/di'
import type {IncomingMessage} from 'node:http'
import {AccessException} from '../exceptions/AccessException.js'
import type {Session} from './types.js'

/**
 * Who sent the request, for the actions: @Inject(CurrentSession). Empty in the public ones. An action that waits for something
 * and then does what cannot be undone takes the session from here once more: it may have ended meanwhile
 */
@Autoload()
@Scoped()
export class CurrentSession extends Provider {
    #session: Session | undefined

    public get session(): Session {
        if (!this.#session) throw new Error('This action is public: there is no session')
        if (this.#session.signal.aborted) throw new AccessException('E_SIGN_IN')
        return this.#session
    }

    public set session(session: Session) {
        this.#session = session
    }

    /**
     * The request it came with: that of a browser, or of a program with a token
     */
    public request: IncomingMessage
}
