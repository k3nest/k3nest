import type {ApplicationOptions} from 'lakutata'
import {Accounts} from '../components/Accounts.js'
import {Audit} from '../components/Audit.js'
import {Branding} from '../components/Branding.js'
import {Certificates} from '../components/Certificates.js'
import {OutsideAccounts} from '../components/OutsideAccounts.js'
import {Rights} from '../components/Rights.js'
import {Sessions} from '../components/Sessions.js'
import {SignIn} from '../components/SignIn.js'
import {Tickets} from '../components/Tickets.js'
import {AdminController} from '../controllers/AdminController.js'
import {BrandController} from '../controllers/BrandController.js'
import {SessionController} from '../controllers/SessionController.js'
import {SetupController} from '../controllers/SetupController.js'
import {UserController} from '../controllers/UserController.js'
import {SetupException} from '../exceptions/SetupException.js'
import {INGRESS_PORTS} from '../lib/constants.js'
import {Front, listeningAddress} from '../web/Front.js'
import {Guard} from '../web/Guard.js'
import {networks} from '../web/peer.js'
import {Filter, parseLDAPURL} from '@lakutata/ldap-engine'
import {readFileSync} from 'node:fs'

type Environment = Record<string, string | undefined>

export interface WebOptions {
    port: number
    /**
     * Where the accounts, the certificates and the audit log are kept
     */
    storage: string
    /**
     * Where the sockets are
     */
    run: string
    /**
     * Whether the supervisor runs the cluster
     */
    cluster: boolean
    /**
     * The network of the nodes, as its first three numbers
     */
    netPrefix: string
}

/**
 * A length of time such as 30m, 12h or 0
 * @param name of the variable
 * @param value
 * @returns milliseconds; undefined when it is not set
 */
export function duration(name: string, value: string | undefined): number | undefined {
    if (!value) return undefined
    const [, amount, unit] = /^(\d{1,6})([smhd]?)$/.exec(value) ?? []
    if (amount === undefined || (!unit && amount !== '0')) throw new SetupException('{name} has to be a time such as 30m or 12h, not "{value}"', {name: name, value: value})
    return Number(amount) * {'': 0, s: 1000, m: 60000, h: 3600000, d: 86400000}[unit as '' | 's' | 'm' | 'h' | 'd']
}

/**
 * The entries of a list, separated by commas or spaces
 * @param value
 */
export function list(value: string | undefined): string[] {
    return (value ?? '').split(/[\s,]+/).filter(Boolean)
}

/**
 * A list of addresses and networks
 * @param name of the variable
 * @param value
 */
function addresses(name: string, value: string | undefined): string[] {
    const entries: string[] = list(value)
    try {
        networks(entries)
    } catch (error) {
        throw new SetupException('{name}: {reason}', {name: name, reason: (error as Error).message})
    }
    return entries
}

/**
 * What is set, so that the defaults of the components hold for the rest
 * @param options
 */
function given<T extends Record<string, unknown>>(options: T): Partial<T> {
    return Object.fromEntries(Object.entries(options).filter(([, value]: [string, unknown]): boolean => value !== undefined && value !== '')) as Partial<T>
}

/**
 * The port of the UI where none is given: the one browsers take by themselves, and one that anybody may open where the
 * supervisor runs on the machine of a developer
 * @param cluster whether the supervisor runs the cluster, in its container
 * @param env
 */
export function uiPort(cluster: boolean, env: Environment): number {
    if (!cluster) return 8080
    return env.UI_TLS && env.UI_TLS !== 'off' ? 443 : 80
}

/**
 * The ports people reach the applications of the cluster at, for the links to them. Where nothing is forwarded, k3nest does
 * not know: then they are the usual ones
 * @param cluster
 * @param env
 */
export function ingressPorts(cluster: boolean, env: Environment): { http: number, https: number } {
    const port = (outside: string | undefined, inside: string | undefined, forwarded: number, usual: number): number => cluster ? Number(outside || inside || forwarded) || usual : usual
    return {
        http: port(env.HTTP_PUBLIC_PORT, env.HTTP_PORT, INGRESS_PORTS.http, 80),
        https: port(env.HTTPS_PUBLIC_PORT, env.HTTPS_PORT, INGRESS_PORTS.https, 443)
    }
}

/**
 * A file named by a variable
 * @param name
 * @param file
 */
function contentOf(name: string, file: string): string {
    try {
        return readFileSync(file, 'utf8')
    } catch (error) {
        throw new SetupException('{name}: {reason}', {name: name, reason: (error as Error).message})
    }
}

/**
 * The options of the LDAP server outside. What cannot be right is said at once, not at the first sign-in
 * @param env
 */
export function outsideOptions(env: Environment): object {
    const servers: string[] = env.LDAP_URL!.split(/\s+/).filter(Boolean)
    for (const url of servers) {
        //Not with the text: somebody may have put a password in it
        if (!/^ldaps?:\/\/[^\s/@?]+\/?$/i.test(url)) throw new SetupException('LDAP_URL has to be addresses such as ldaps://ldap.example.com, separated by spaces')
        parseLDAPURL(url)
    }
    if (!env.LDAP_BASE_DN) throw new SetupException('LDAP_URL needs LDAP_BASE_DN: where the accounts are, such as dc=example,dc=com')
    if (env.LDAP_BIND_PASSWORD && env.LDAP_BIND_PASSWORD_FILE) throw new SetupException('Set LDAP_BIND_PASSWORD or LDAP_BIND_PASSWORD_FILE, not both')
    const password: string | undefined = env.LDAP_BIND_PASSWORD_FILE ? contentOf('LDAP_BIND_PASSWORD_FILE', env.LDAP_BIND_PASSWORD_FILE).replace(/\r?\n$/, '') : env.LDAP_BIND_PASSWORD
    if (!env.LDAP_BIND_DN !== !password) throw new SetupException('LDAP_BIND_DN and its password belong together: set both, or none')
    //Not taken for no: the passwords would go without encryption
    if (env.LDAP_START_TLS && !['0', '1'].includes(env.LDAP_START_TLS)) throw new SetupException('LDAP_START_TLS has to be 0 or 1')
    if (env.LDAP_USER_FILTER) {
        try {
            Filter.parse(env.LDAP_USER_FILTER)
        } catch (error) {
            throw new SetupException('LDAP_USER_FILTER: {reason}', {reason: (error as Error).message})
        }
    }
    return {
        servers: servers,
        base: env.LDAP_BASE_DN,
        ...given({bindDN: env.LDAP_BIND_DN, bindPassword: password, nameAttribute: env.LDAP_USER_ATTRIBUTE, filter: env.LDAP_USER_FILTER}),
        startTLS: env.LDAP_START_TLS === '1',
        ...env.LDAP_CA_FILE ? {authority: contentOf('LDAP_CA_FILE', env.LDAP_CA_FILE)} : {}
    }
}

/**
 * The components of the management UI: who may open it, and its front door
 * @param options
 * @param env
 */
export function webComponents(options: WebOptions, env: Environment): NonNullable<ApplicationOptions['components']> {
    if (env.UI_TLS && !['self', 'files', 'off'].includes(env.UI_TLS)) throw new SetupException('UI_TLS has to be self, files or off, not "{value}"', {value: env.UI_TLS})
    return {
        audit: {class: Audit, directory: `${options.storage}/audit`},
        //Each directory has its own: the same person is not the same in both
        rights: {class: Rights, file: `${options.storage}/ui/${env.LDAP_URL ? 'rights-ldap' : 'rights'}.json`},
        //One or the other, never both: a second way in is one that nobody expects (user's decision, 2026-12-16)
        accounts: env.LDAP_URL
            ? {class: OutsideAccounts, ...outsideOptions(env)}
            : {class: Accounts, file: `${options.storage}/ui/accounts.ldif`, socket: `${options.run}/accounts.sock`, simplePasswords: env.UI_SIMPLE_PASSWORDS === '1'},
        sessions: {class: Sessions, ...given({idle: duration('UI_SESSION_IDLE', env.UI_SESSION_IDLE), length: duration('UI_SESSION_MAX', env.UI_SESSION_MAX)})},
        tickets: {class: Tickets},
        branding: {class: Branding, file: `${options.storage}/ui/brand.json`},
        signIn: {class: SignIn, ...given({failures: env.UI_SIGNIN_FAILURES ? Number(env.UI_SIGNIN_FAILURES) : undefined})},
        certificates: {
            class: Certificates,
            directory: `${options.storage}/ui/tls`,
            hostnames: list(env.UI_HOSTNAMES),
            ...given({mode: env.UI_TLS, certificateFile: env.UI_TLS_CERT_FILE, keyFile: env.UI_TLS_KEY_FILE})
        },
        guard: {class: Guard, trustedProxies: addresses('UI_TRUSTED_PROXIES', env.UI_TRUSTED_PROXIES)},
        front: {
            class: Front,
            host: listeningAddress(options.cluster),
            wantedPort: options.port,
            ...given({publicPort: env.UI_PUBLIC_PORT ? Number(env.UI_PUBLIC_PORT) : undefined}),
            ingress: ingressPorts(options.cluster, env),
            refused: options.cluster ? [`${options.netPrefix}.0/24`, env.POD_CIDR || '10.42.0.0/16', '100.64.0.0/10'] : []
        }
    }
}

/**
 * The controllers of the management UI, and of the k3nest command for its accounts
 */
export const webControllers = [SetupController, SessionController, UserController, BrandController, AdminController]
