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
    E_PAGES_ONLY: [403, 'This takes the password of a person, and is only done in the pages of K3Nest'],
    E_PASSWORD_CHANGE: [403, 'Change your password first'],
    E_ORIGIN: [403, 'The request comes from another site'],
    E_PROXY: [403, 'The page was opened over HTTPS, and K3Nest was asked over HTTP. The reverse proxy between them has to send X-Forwarded-Proto, and UI_TRUSTED_PROXIES has to name its address'],
    E_JSON_ONLY: [415, 'The body has to be JSON'],
    E_BODY: [400, 'The body cannot be read'],
    E_LINK: [403, 'The link is wrong, used or too old. Make a new one: k3nest admin link'],
    E_PASSWORD: [400, 'The password is not accepted: {reason}'],
    E_USERNAME: [400, 'The user name is not accepted: use letters, digits and . _ - @'],
    E_LOGO: [400, 'The logo has to be a PNG or an SVG, and not too large'],
    E_NO_ACCESS: [403, 'Nobody has given this account a role yet'],
    E_USER_EXISTS: [409, 'There is a user {name} already'],
    E_USER_UNKNOWN: [404, 'There is no such user'],
    E_LAST_ADMINISTRATOR: [409, 'This is the last administrator'],
    E_OWN_ACCOUNT: [409, 'Nobody changes their own rights'],
    E_DIRECTORY: [503, 'The LDAP server does not answer as it should, see the log of the container'],
    E_DIRECTORY_PASSWORD: [403, 'The password has expired or has to be changed, in the LDAP server'],
    E_DIRECTORY_OUTSIDE: [409, 'The accounts are in an LDAP server outside, and are changed there'],
    E_TOO_MANY_ATTEMPTS: [429, 'Too many wrong passwords. Wait {seconds} s, or make a link: k3nest admin link'],
    E_ROLE_OUTSIDE: [409, 'The LDAP server outside says that this is an administrator'],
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
