import type {Reason} from 'shared'
import {KEY_HEADER, POLLING_HEADER} from 'shared/access'
import type {KubeObject} from 'shared/health'
import {type KubeStatus, reasonOfStatus} from 'shared/live'
import {levelOf, violationIn, warningsIn} from 'shared/security'
import {setTime} from '../lib/clock.ts'
import {store, type Store} from '../lib/store.ts'

/**
 * Why something could not be had or done: for the words, see the catalogue of the reasons
 */
export class ApiError extends Error {
    public readonly reason: Reason

    /**
     * Of the answer; 0 when there was none
     */
    public readonly status: number

    public constructor(reason: Reason, status: number = 0) {
        super(reason.raw ?? reason.code)
        this.reason = reason
        this.status = status
    }
}

export function reasonOf(error: unknown): Reason {
    return error instanceof ApiError ? error.reason : {code: 'E_PAGE', raw: error instanceof Error ? error.message : String(error)}
}

/**
 * Whether k3nest can be reached, and when it last said something. Everything that comes from it says so here
 */
export interface Reach {
    up: boolean
    /**
     * In milliseconds of this browser
     */
    heard: number
}

export const reach: Store<Reach> = store<Reach>({up: true, heard: Date.now()})

export function heard(): void {
    const at: number = Date.now()
    if (!reach.get().up || at - reach.get().heard > 1000) reach.set({up: true, heard: at})
}

export function lost(): void {
    if (reach.get().up) reach.set({...reach.get(), up: false})
}

/**
 * The key of the session, which goes beside the cookie. It is the same for all tabs of this browser
 */
const KEY: string = 'k3nest.key'

export const sessionKey = {
    get: (): string | undefined => {
        try {
            return localStorage.getItem(KEY) ?? undefined
        } catch {
            return undefined
        }
    },
    set: (key: string | undefined): void => {
        try {
            if (key) localStorage.setItem(KEY, key)
            else localStorage.removeItem(KEY)
        } catch {
            //A browser that stores nothing signs in again for every page
        }
    },
    /**
     * Another tab has signed in or out
     */
    isChange: (event: StorageEvent): boolean => event.key === KEY || event.key === null
}

let onSignedOut: () => void = () => undefined

/**
 * Who is told when an answer says that the session has ended: nothing else is ever a 401
 */
export function whenSignedOut(act: () => void): void {
    onSignedOut = act
}

export interface Call {
    method?: string
    body?: unknown
    /**
     * Of the body, when it is not plain JSON
     */
    type?: string
    accept?: string
    /**
     * The page asks by itself: it does not keep the session from ending
     */
    polling?: boolean
    signal?: AbortSignal
    /**
     * In milliseconds
     */
    timeout?: number
}

const TIMEOUT: number = 30_000

/**
 * Ask k3nest for something. An answer that is not from it, such as that of a proxy, counts as none
 */
export async function ask(path: string, {method = 'GET', body, type, accept, polling, signal, timeout = TIMEOUT}: Call = {}): Promise<Response> {
    const key: string | undefined = sessionKey.get()
    const late: AbortSignal = AbortSignal.timeout(timeout)
    let response: Response
    try {
        response = await fetch(path, {
            method,
            headers: {
                ...(accept ? {Accept: accept} : {}),
                ...(body === undefined ? {} : {'Content-Type': type ?? 'application/json'}),
                ...(key ? {[KEY_HEADER]: key} : {}),
                ...(polling ? {[POLLING_HEADER]: '1'} : {})
            },
            ...(body === undefined ? {} : {body: typeof body === 'string' ? body : JSON.stringify(body)}),
            credentials: 'same-origin',
            cache: 'no-store',
            redirect: 'error',
            signal: signal ? AbortSignal.any([signal, late]) : late
        })
    } catch (error) {
        signal?.throwIfAborted()
        //It may be slow because Kubernetes is: that alone does not mean that k3nest is gone
        if (late.aborted) throw new ApiError({code: 'E_SLOW', params: {seconds: Math.round(timeout / 1000)}})
        lost()
        throw new ApiError({code: 'E_UNREACHABLE_K3NEST', raw: (error as Error).message})
    }
    if (!response.headers.has('X-K3nest')) {
        lost()
        throw new ApiError({code: 'E_FOREIGN_ANSWER', params: {status: response.status}}, response.status)
    }
    heard()
    if (response.status === 401) {
        //Who signs in again, or changes the password, gets another key. What was still on its way with the old one says
        //nothing about the session of now
        if (key === sessionKey.get()) onSignedOut()
        throw new ApiError({code: 'E_SIGN_IN'}, 401)
    }
    return response
}

interface Envelope<T> {
    errno: string | null
    errMsg: string | null
    params?: Record<string, string | number>
    data: T
}

/**
 * One of k3nest's own actions
 */
export async function api<T>(path: string, call?: Call): Promise<T> {
    const response: Response = await ask(path, call)
    const envelope: Envelope<T> | undefined = await response.json().catch(() => undefined) as Envelope<T> | undefined
    if (!envelope) throw new ApiError({code: 'E_FOREIGN_ANSWER', params: {status: response.status}}, response.status)
    if (envelope.errno || !response.ok) throw new ApiError({code: envelope.errno ?? 'E_INTERNAL', params: envelope.params, raw: envelope.errMsg ?? undefined}, response.status)
    return envelope.data
}

/**
 * What the Kubernetes API answered to a request it refused. Not all of it speaks of itself with a Status: of a kind the cluster does not
 * have, and of an extension that does not answer, there is only a line of text
 */
function statusOf(code: number, text: string): KubeStatus {
    try {
        const status = JSON.parse(text) as KubeStatus | null
        if (status?.kind === 'Status') return status
    } catch {
        //Not JSON: told as it is
    }
    return {kind: 'Status', code, ...text.trim() ? {message: text.trim().slice(0, 500)} : {}} as KubeStatus
}

/**
 * The reason, when a text of Kubernetes says that the namespace allows no such pods
 */
function tooMuch(text: string): Reason | undefined {
    const violation = violationIn(text)
    return violation && {code: 'E_POD_SECURITY', params: {what: violation.what.join(', ')}, raw: text}
}

/**
 * A path of the Kubernetes API, as this person
 */
export async function kube(path: string, call?: Call): Promise<Response> {
    const response: Response = await ask(`/api/k8s${path}`, call)
    setTime('cluster', Date.parse(response.headers.get('Date') ?? ''))
    if (response.ok) return response
    const status: KubeStatus = statusOf(response.status, await response.text().catch(() => ''))
    //Not for who asked: nobody may make such a pod there
    throw new ApiError(tooMuch(status.message ?? '') ?? reasonOfStatus(status), response.status)
}

export async function kubeJson<T>(path: string, call?: Call): Promise<T> {
    return await (await kube(path, call)).json() as T
}

/**
 * Try something that makes pods. Kubernetes takes it also where the namespace allows no such pods, and only warns of it: the pods are
 * refused later, when nobody looks
 * @param namespace
 * @param path with a dry run
 * @param call
 */
export async function tryPods<T>(namespace: string, path: string, call: Call): Promise<T> {
    const response: Response = await kube(path, call)
    const warning: string | undefined = warningsIn(response.headers.get('Warning')).find(tooMuch)
    //One may be warned of more than is refused
    if (warning && violationIn(warning)!.level === levelOf(await kubeJson<KubeObject>(`/api/v1/namespaces/${encodeURIComponent(namespace)}`))) throw new ApiError(tooMuch(warning)!, 403)
    return await response.json() as T
}

/**
 * Wait, unless it is called off
 */
export function pause(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve: () => void, reject: (reason: unknown) => void) => {
        signal?.throwIfAborted()
        const done = (): void => {
            signal?.removeEventListener('abort', stop)
            resolve()
        }
        const timer = setTimeout(done, ms)
        const stop = (): void => {
            clearTimeout(timer)
            reject(signal?.reason)
        }
        signal?.addEventListener('abort', stop, {once: true})
    })
}
