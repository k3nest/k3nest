import {Exception} from 'lakutata'
import type {AccessCode} from 'shared/access'

/**
 * The status and the message of each refusal. The UI has its own words for them, by the code
 */
const REFUSALS: Readonly<Record<AccessCode, [status: number, message: string]>> = {
    E_SIGN_IN: [401, 'Sign in first'],
    //Not 401: that always means that there is no session, and a wrong password can be typed within one
    E_CREDENTIALS: [403, 'Wrong user name or password'],
    E_FORBIDDEN: [403, 'Your role does not allow this'],
    E_CONFIRM: [403, 'Type your password again'],
    E_PASSWORD_CHANGE: [403, 'Change your password first'],
    E_ORIGIN: [403, 'The request comes from another site'],
    E_PROXY: [403, 'The page was opened over HTTPS, and k3nest was asked over HTTP. The reverse proxy between them has to send X-Forwarded-Proto, and UI_TRUSTED_PROXIES has to name its address'],
    E_JSON_ONLY: [415, 'The body has to be JSON'],
    E_BODY: [400, 'The body cannot be read'],
    E_LINK: [403, 'The link is wrong, used or too old. Make a new one: k3nest admin link'],
    E_PASSWORD: [400, 'The password is not accepted: {reason}'],
    E_USERNAME: [400, 'The user name is not accepted: use letters, digits and . _ - @'],
    E_SET_UP: [409, 'There is an administrator already'],
    E_TOO_MANY_ATTEMPTS: [429, 'Too many wrong passwords. Wait {seconds} s, or make a link: k3nest admin link'],
    E_LIMIT: [429, 'Too much at once'],
    E_BUSY_SIGN_IN: [503, 'Too many passwords are being checked'],
    E_ACCOUNTS: [503, 'The accounts cannot be read or written, see the log of the container']
}

/**
 * The door of the UI refuses something
 */
export class AccessException extends Exception {
    public errno: AccessCode

    public readonly statusCode: number

    /**
     * @param code
     * @param params what the UI needs to say it: no input of a person, and nothing secret
     */
    constructor(code: AccessCode, params: Record<string, string | number> = {}) {
        super(REFUSALS[code][1], params)
        this.errno = code
        this.statusCode = REFUSALS[code][0]
    }
}
