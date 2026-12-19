import type {OperationKind, Role} from '../index.js'

/**
 * Who may open the UI and what they may do there: what the supervisor decides, and the UI shows
 */

/**
 * What the supervisor checks: an action names a permission, never a role. What a person may do with the objects of
 * Kubernetes is decided by Kubernetes
 */
export type Permission =
    | 'cluster.view'
    | 'nodes.logs'
    | 'nodes.power'
    | 'nodes.add'
    | 'nodes.add.external'
    | 'nodes.rebuild'
    | 'nodes.remove'
    | 'nodes.change'
    | 'nodes.console'
    | 'volumes.move'
    | 'operations.decide'
    | 'cluster.credentials'
    | 'cluster.upgrade'
    | 'helm.manage'
    | 'settings.view'
    | 'settings.network'
    | 'settings.brand'
    | 'users.manage'
    | 'sessions.manage'
    | 'audit.view'

export interface PermissionRule {
    roles: readonly Role[]
    /**
     * Whether the password has to have been typed in the last minutes: for everything, or to change something
     */
    fresh: 'never' | 'write' | 'always'
}

const EVERYONE: readonly Role[] = ['viewer', 'operator', 'administrator']

const OPERATORS: readonly Role[] = ['operator', 'administrator']

const ADMINISTRATORS: readonly Role[] = ['administrator']

/**
 * The only place where roles turn into permissions
 */
export const PERMISSIONS: Readonly<Record<Permission, PermissionRule>> = {
    'cluster.view': {roles: EVERYONE, fresh: 'never'},
    'nodes.logs': {roles: OPERATORS, fresh: 'never'},
    'nodes.power': {roles: OPERATORS, fresh: 'never'},
    'nodes.add': {roles: ADMINISTRATORS, fresh: 'never'},
    'nodes.add.external': {roles: ADMINISTRATORS, fresh: 'always'},
    //A node that was never finished has nothing to lose: the action asks for the password when the node works
    'nodes.rebuild': {roles: ADMINISTRATORS, fresh: 'never'},
    'nodes.remove': {roles: ADMINISTRATORS, fresh: 'always'},
    //Another role or another size: the node goes off, or leaves the control plane. Going on with one server: the others leave it
    'nodes.change': {roles: ADMINISTRATORS, fresh: 'always'},
    //What uses the claim is stopped, and k3nest copies as root from one node to the other. The old data goes only after the new is in use
    'volumes.move': {roles: ADMINISTRATORS, fresh: 'never'},
    //No password once more (the user's decision, 2026-12-15): who opens a shell is in the audit log
    'nodes.console': {roles: ADMINISTRATORS, fresh: 'never'},
    //The action looks at the kind of the operation: who may give the order may decide about it
    'operations.decide': {roles: OPERATORS, fresh: 'never'},
    'cluster.credentials': {roles: ADMINISTRATORS, fresh: 'always'},
    'cluster.upgrade': {roles: ADMINISTRATORS, fresh: 'always'},
    //The supervisor fetches charts from any address, and the values of a release may be secret
    'helm.manage': {roles: ADMINISTRATORS, fresh: 'never'},
    'settings.view': {roles: ADMINISTRATORS, fresh: 'never'},
    'settings.network': {roles: ADMINISTRATORS, fresh: 'write'},
    'settings.brand': {roles: ADMINISTRATORS, fresh: 'never'},
    'users.manage': {roles: ADMINISTRATORS, fresh: 'write'},
    'sessions.manage': {roles: ADMINISTRATORS, fresh: 'write'},
    'audit.view': {roles: ADMINISTRATORS, fresh: 'never'}
}

/**
 * Who may decide about an operation: whoever may give the order
 */
const ORDERS: Readonly<Record<OperationKind, Permission>> = {
    'node.add': 'nodes.add',
    'node.join': 'nodes.add.external',
    'node.start': 'nodes.power',
    'node.rebuild': 'nodes.rebuild',
    'node.remove': 'nodes.remove',
    'node.role': 'nodes.change',
    'node.resize': 'nodes.change',
    'node.drain': 'nodes.change',
    'volume.move': 'volumes.move',
    'cluster.recover': 'nodes.change',
    'headscale.install': 'settings.network'
}

/**
 * The permission that deciding about an operation needs beside operations.decide
 * @param kind
 */
export function permissionToDecide(kind: OperationKind): Permission {
    return ORDERS[kind]
}

/**
 * The permissions of a role
 * @param role
 */
export function permissionsOf(role: Role): Permission[] {
    return (Object.keys(PERMISSIONS) as Permission[]).filter((permission: Permission): boolean => PERMISSIONS[permission].roles.includes(role))
}

/**
 * The group of each role: in the directory of k3nest, and as a person of that role appears to Kubernetes
 */
export const ROLE_GROUPS: Readonly<Record<Role, string>> = {
    viewer: 'k3nest:viewers',
    operator: 'k3nest:operators',
    administrator: 'k3nest:administrators'
}

/**
 * The group of the operators who may change what is in a namespace. Only who was given the namespace appears to Kubernetes in it, so
 * the right ends with the session, and nobody inherits it with a name
 * @param namespace
 */
export const operatorsOf = (namespace: string): string => `${ROLE_GROUPS.operator}:${namespace}`

/**
 * What somebody may do. It is kept by k3nest, wherever the account is
 */
export interface Access {
    role: Role
    /**
     * Where an operator may change what is there. The other roles have none: a viewer changes nothing, an administrator everything
     */
    namespaces: string[]
}

export interface Identity {
    /**
     * The UUID of the directory. A person is this, not the name: a name can be given to somebody else later
     */
    id: string
    /**
     * In lower case and composed form (NFC)
     */
    name: string
    displayName: string
    role: Role
    namespaces: string[]
    /**
     * Signed in by a one-time link without an account
     */
    emergency: boolean
}

/**
 * Where the accounts are: in k3nest, or in the LDAP server given to it
 */
export type AccountsMode = 'builtin' | 'external'

/**
 * GET /api/setup, before signing in. It says nothing else about the installation
 */
export interface SetupView {
    state: 'ready' | 'noAdministrator' | 'accountsUnavailable'
    mode: AccountsMode
}

/**
 * GET /api/session
 */
export interface SessionView {
    identity: Identity
    permissions: Permission[]
    mode: AccountsMode
    /**
     * Until when the password counts as just typed; null when it has to be asked again
     */
    freshUntil: string | null
    /**
     * When the session ends if nothing is done; null when it does not
     */
    idleUntil: string | null
    /**
     * When it ends in any case
     */
    endsAt: string
    /**
     * Nothing else is allowed until the password is changed
     */
    mustChangePassword: boolean
    /**
     * The build of the pages the supervisor serves: another one than that of the open page means it has to be loaded again
     */
    build: string
    /**
     * The address of the cluster, when k3nest did not make it but is connected to it: its machines are not for k3nest to manage
     */
    outside?: string
    /**
     * The clock of the supervisor
     */
    now: string
}

/**
 * POST /api/session, POST /api/enter and POST /api/profile/password: a new session. The key goes into the header
 * X-K3nest-Key of every request, beside the cookie
 */
export interface SignedIn {
    key: string
    session: SessionView
}

/**
 * POST /api/enter with a one-time link. look: what the link can do, which leaves it usable; password: set a new password for an
 * administrator of the built-in directory; emergency: an hour without an account
 */
export type EnterRequest =
    | { secret: string, action: 'look' }
    | { secret: string, action: 'password', username: string, password: string }
    | { secret: string, action: 'emergency' }

/**
 * The answer to look
 */
export interface LinkView {
    state: SetupView['state']
    /**
     * The administrators a new password can be set for. None where the accounts are in an LDAP server outside
     */
    administrators: string[]
    expiresAt: string
}

/**
 * GET /api/users: who may open the UI, and everybody else who has an account in the built-in directory
 */
export interface UsersView {
    mode: AccountsMode
    /**
     * The addresses of the LDAP server outside
     */
    servers?: string[]
    users: UserView[]
}

export interface UserView {
    id: string
    name: string
    displayName: string
    /**
     * Not there for an account nobody has given a role
     */
    access?: Access
    /**
     * The LDAP server outside says that this is an administrator: nothing to change here
     */
    byFilter?: true
    /**
     * Who asks
     */
    self?: true
}

/**
 * POST /api/users. In the built-in directory the account is made, which takes a password; in one outside it is there already
 */
export interface NewUser extends Access {
    name: string
    displayName?: string
    password?: string
}

/**
 * GET /api/directory: an account of the LDAP server outside
 */
export interface FoundUser {
    id: string
    name: string
    displayName: string
}

/**
 * The account the built-in directory begins with. Its password is known to everybody, so it has to be changed at the first sign-in
 */
export const FIRST_ACCOUNT: { name: string, password: string } = {name: 'admin', password: 'k3nest'}

/**
 * The header that marks a request the page makes by itself: it does not keep the session from ending
 */
export const POLLING_HEADER: string = 'X-K3nest-Polling'

export const KEY_HEADER: string = 'X-K3nest-Key'

/**
 * The WebSocket close code of a channel whose session has ended
 */
export const CLOSE_SESSION_ENDED: number = 4401

/**
 * The refusals of the door, with their HTTP status and parameters
 */
export type AccessCode =
    /** 401: no session, or it has ended. Nothing else is ever a 401 */
    | 'E_SIGN_IN'
    /** 403: wrong user name or password, at the sign-in or when the password is asked again */
    | 'E_CREDENTIALS'
    /** 403: the role does not allow it {permission} */
    | 'E_FORBIDDEN'
    /** 403: ask for the password, POST it to /api/session/confirm, then repeat */
    | 'E_CONFIRM'
    /** 403: a program with a token cannot type a password */
    | 'E_PAGES_ONLY'
    /** 403: the password has to be changed first */
    | 'E_PASSWORD_CHANGE'
    /** 403: the request comes from a page of another origin */
    | 'E_ORIGIN'
    /** 403: no HTTPS between the browser and k3nest */
    | 'E_PROXY'
    /** 415 */
    | 'E_JSON_ONLY'
    /** 400: no body, a broken one, or one that is too large (413) */
    | 'E_BODY'
    /** 403: the one-time link is wrong, used or too old */
    | 'E_LINK'
    /** 400: {reason: tooShort | tooLong | containsName | tooSimple | sameAsBefore} */
    | 'E_PASSWORD'
    /** 400 */
    | 'E_USERNAME'
    /** 400: what was chosen as the mark is no PNG or SVG, or too large */
    | 'E_LOGO'
    /** 403: the password is right, but nobody has given the account a role */
    | 'E_NO_ACCESS'
    /** 409 {name} */
    | 'E_USER_EXISTS'
    /** 404 */
    | 'E_USER_UNKNOWN'
    /** 409: without this one nobody could manage k3nest */
    | 'E_LAST_ADMINISTRATOR'
    /** 409: nobody takes their own rights away */
    | 'E_OWN_ACCOUNT'
    /** 503: the LDAP server outside does not answer, or not as it should */
    | 'E_DIRECTORY'
    /** 403: the LDAP server outside wants the password to be changed first */
    | 'E_DIRECTORY_PASSWORD'
    /** 409: the accounts of an LDAP server outside are changed there */
    | 'E_DIRECTORY_OUTSIDE'
    | 'E_ROLE_OUTSIDE'
    /** 429: {seconds} */
    | 'E_TOO_MANY_ATTEMPTS'
    /** 429 */
    | 'E_LIMIT'
    /** 503: too many passwords are being checked */
    | 'E_BUSY_SIGN_IN'
    /** 503: the accounts cannot be read or written */
    | 'E_ACCOUNTS'
