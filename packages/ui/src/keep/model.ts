import type {KubeObject} from 'shared/health'

/*
 * ConfigMaps and Secrets as a person fills them in: names with values, or the few fields that a registry or a certificate has.
 * The values of a Secret go from the fields into the request, and nowhere else: not into a message, an address or a draft
 */

export type Keeping = 'ConfigMap' | 'Secret'

/**
 * registry: to sign in where images come from. tls: a certificate with its key. entries: anything else, also all ConfigMaps
 */
export type Form = 'entries' | 'registry' | 'tls'

export interface Entry {
    /**
     * Stays the same while it is edited
     */
    key: number
    name: string
    value: string
    /**
     * It is not text, and can only be kept or dropped: how many bytes it has
     */
    binary?: number
}

export interface KeepDraft {
    name: string
    form: Form
    /**
     * It cannot be changed once it is there
     */
    fixed: boolean
    entries: Entry[]
    server: string
    user: string
    password: string
    certificate: string
    secretKey: string
}

export const TYPES: Record<Form, string> = {entries: 'Opaque', registry: 'kubernetes.io/dockerconfigjson', tls: 'kubernetes.io/tls'}

const AUTHS: string = '.dockerconfigjson'
const CERTIFICATE: string = 'tls.crt'
const KEY: string = 'tls.key'

let count: number = 0

export const entry = (name: string = '', value: string = ''): Entry => ({key: ++count, name, value})

export const newKeep = (form: Form): KeepDraft => ({name: '', form, fixed: false, entries: [entry()], server: '', user: '', password: '', certificate: '', secretKey: ''})

const bytesOf = (base64: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(base64), (letter: string) => letter.charCodeAt(0))

/**
 * Text in base64, of its bytes in UTF-8: btoa() alone refuses anything beyond Latin letters
 */
export const encoded = (text: string): string => btoa(Array.from(new TextEncoder().encode(text), (byte: number) => String.fromCharCode(byte)).join(''))

/**
 * A value as text. undefined when it is none
 */
export function decoded(base64: string): string | undefined {
    try {
        return new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytesOf(base64))
    } catch {
        return undefined
    }
}

/**
 * What the kubelet and other programs read to sign in at a registry, as kubectl writes it
 */
const signIn = ({server, user, password}: Pick<KeepDraft, 'server' | 'user' | 'password'>): string =>
    JSON.stringify({auths: {[server.trim()]: {username: user.trim(), password, auth: encoded(`${user.trim()}:${password}`)}}})

/**
 * The one registry in such a value. With several, or with more than a name and a password, the fields could not show it all
 */
function signedIn(text: string): Pick<KeepDraft, 'server' | 'user' | 'password'> | undefined {
    try {
        const {auths, ...others} = JSON.parse(text) as { auths?: Record<string, { username?: string, password?: string, auth?: string, email?: string }> }
        const [first, ...more] = Object.entries(auths ?? {})
        if (!first || more.length || Object.keys(others).length) return undefined
        const [server, {username, password, auth, ...rest}] = first
        const [, user, secret] = /^([^:]*):([\s\S]*)$/.exec(decoded(auth ?? '') ?? '') ?? []
        return Object.keys(rest).some((name: string) => name !== 'email') ? undefined : {server, user: username ?? user ?? '', password: password ?? secret ?? ''}
    } catch {
        return undefined
    }
}

/**
 * What is sent of the fields: the values under their keys, as text
 */
export function valuesOf(draft: KeepDraft): Record<string, string> {
    if (draft.form === 'registry') return {[AUTHS]: signIn(draft)}
    if (draft.form === 'tls') return {[CERTIFICATE]: draft.certificate, [KEY]: draft.secretKey}
    return Object.fromEntries(draft.entries.filter(({name, binary}: Entry) => name.trim() && binary === undefined).map(({name, value}: Entry) => [name.trim(), value]))
}

/**
 * The fields for an object that was read
 */
export function keepFrom(kind: Keeping, object: KubeObject): KeepDraft {
    const draft: KeepDraft = {...newKeep('entries'), name: object.metadata.name, fixed: !!object.immutable, entries: []}
    const raw: [string, string][] = kind === 'Secret' ? Object.entries((object.data ?? {}) as Record<string, string>) : []
    if (kind === 'Secret') {
        const values: Record<string, string | undefined> = Object.fromEntries(raw.map(([name, value]) => [name, decoded(value)]))
        const registry = object.type === TYPES.registry ? signedIn(values[AUTHS] ?? '') : undefined
        if (registry && raw.length === 1) return {...draft, ...registry, form: 'registry'}
        if (object.type === TYPES.tls && raw.every(([name]) => (name === CERTIFICATE || name === KEY) && values[name] !== undefined)) return {...draft, form: 'tls', certificate: values[CERTIFICATE] ?? '', secretKey: values[KEY] ?? ''}
        return {...draft, entries: raw.map(([name, value]) => values[name] === undefined ? {...entry(name), binary: bytesOf(value).length} : entry(name, values[name]))}
    }
    return {
        ...draft, entries: [
            ...Object.entries((object.data ?? {}) as Record<string, string>).map(([name, value]) => entry(name, value)),
            ...Object.entries((object.binaryData ?? {}) as Record<string, string>).map(([name, value]) => ({...entry(name), binary: bytesOf(value).length}))
        ]
    }
}

/**
 * A new object of the fields
 */
export function keepObject(kind: Keeping, namespace: string, draft: KeepDraft): KubeObject {
    const values: Record<string, string> = valuesOf(draft)
    return {
        apiVersion: 'v1', kind, metadata: {name: draft.name.trim(), namespace}, ...draft.fixed ? {immutable: true} : {},
        ...kind === 'Secret' ? {type: TYPES[draft.form], stringData: values} : {data: values}
    } as KubeObject
}

const without = (map: Record<string, string> | undefined, gone: (name: string) => boolean): Record<string, string> | undefined => {
    const left: [string, string][] = Object.entries(map ?? {}).filter(([name]) => !gone(name))
    return left.length ? Object.fromEntries(left) : undefined
}

/**
 * A ConfigMap with what is in the fields now. Everything else of it stays
 */
export function keptMap(object: KubeObject, draft: KeepDraft): KubeObject {
    const binary: ReadonlySet<string> = new Set(draft.entries.filter(({binary: size}: Entry) => size !== undefined).map(({name}: Entry) => name))
    const {data, binaryData, immutable, ...rest} = object as KubeObject & { data?: Record<string, string>, binaryData?: Record<string, string>, immutable?: boolean }
    const values: Record<string, string> = valuesOf(draft)
    const bytes: Record<string, string> | undefined = without(binaryData, (name: string) => !binary.has(name))
    return {...rest, ...Object.keys(values).length || data && !Object.keys(data).length ? {data: values} : {}, ...bytes ? {binaryData: bytes} : {}, ...draft.fixed || immutable !== undefined ? {immutable: draft.fixed} : {}} as KubeObject
}

/**
 * What is different in a Secret: the values that are new, and the keys that are gone
 */
export function secretChanges(object: KubeObject, draft: KeepDraft): { set: Record<string, string>, drop: string[] } {
    const before = (object.data ?? {}) as Record<string, string>
    const values: Record<string, string> = valuesOf(draft)
    const binary: ReadonlySet<string> = new Set(draft.entries.filter(({binary: size}: Entry) => size !== undefined).map(({name}: Entry) => name))
    return {
        set: Object.fromEntries(Object.entries(values).filter(([name, value]) => before[name] === undefined || decoded(before[name]) !== value)),
        drop: Object.keys(before).filter((name: string) => values[name] === undefined && !binary.has(name))
    }
}

export type KeepProblem = 'required' | 'name' | 'key' | 'twice' | 'server' | 'pem' | 'large'

const NAME: RegExp = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/
const ENTRY: RegExp = /^[-._a-zA-Z0-9]{1,253}$/

/**
 * More than this Kubernetes does not take in one object
 */
const MOST: number = 1024 * 1024

/**
 * What cannot be sent, by field: entry.<number>, or the name of the field
 */
export function keepProblems(draft: KeepDraft): Record<string, KeepProblem> {
    const found: Record<string, KeepProblem> = {}
    if (!NAME.test(draft.name.trim())) found.name = draft.name.trim() ? 'name' : 'required'
    if (draft.form === 'registry') {
        if (!draft.server.trim() || /\s/.test(draft.server.trim())) found.server = draft.server.trim() ? 'server' : 'required'
        for (const field of ['user', 'password'] as const) if (!draft[field].trim()) found[field] = 'required'
        return found
    }
    if (draft.form === 'tls') {
        for (const [field, what] of [['certificate', /-----BEGIN (TRUSTED )?CERTIFICATE-----/], ['secretKey', /-----BEGIN ([A-Z]+ )?PRIVATE KEY-----/]] as const) if (!what.test(draft[field])) found[field] = draft[field].trim() ? 'pem' : 'required'
        return found
    }
    draft.entries.forEach(({key, name, value}: Entry) => {
        const called: string = name.trim()
        if (!called) {
            if (value) found[`entry.${key}`] = 'required'
        } else if (!ENTRY.test(called) || called === '.' || called.startsWith('..')) found[`entry.${key}`] = 'key'
        else if (draft.entries.find((other: Entry) => other.name.trim() === called)!.key !== key) found[`entry.${key}`] = 'twice'
    })
    const size: number = draft.entries.reduce((sum: number, {name, value, binary}: Entry) => sum + name.length + (binary ?? new TextEncoder().encode(value).length), 0)
    if (size > MOST) found.size = 'large'
    return found
}

/**
 * The entries in the text of a .properties or .ini file, or of one with environment variables: name = value, each on its line.
 * Comments and the names of sections say nothing
 */
export function entriesIn(text: string): Entry[] {
    const found: Map<string, string> = new Map()
    for (const line of text.split(/\r?\n/)) {
        const [, name, value] = /^\s*(?:export\s+)?([^#;!=:[\s][^=:]*?)\s*[=:]\s*(.*?)\s*$/.exec(line) ?? []
        if (name) found.set(name, /^(["']).*\1$/.test(value) && value.length > 1 ? value.slice(1, -1) : value)
    }
    return [...found].map(([name, value]) => entry(name, value))
}

/**
 * Put entries among those that are there. One of the same name gets the new value
 */
export function joined(entries: readonly Entry[], more: readonly Entry[]): Entry[] {
    const next: Entry[] = entries.filter(({name, value, binary}: Entry) => name.trim() || value || binary !== undefined)
    for (const each of more) {
        const at: number = next.findIndex(({name}: Entry) => name.trim() === each.name)
        if (at < 0) next.push(each)
        else next[at] = {...next[at], value: each.value, binary: undefined}
    }
    return next
}
