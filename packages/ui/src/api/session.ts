import type {EnterRequest, LinkView, SessionView, SetupView, SignedIn} from 'shared/access'
import {setTime} from '../lib/clock'
import {type IngressPorts, USUAL} from '../lib/entry'
import {share} from '../lib/share'
import {store, type Store} from '../lib/store'
import {api, ApiError, sessionKey, whenSignedOut} from './http'

/**
 * Who is in front of the page.
 *  checking  nobody knows yet
 *  out       nobody is signed in
 *  in        somebody is
 *  covered   somebody was, and the session has ended: the page waits below the sign-in, and goes on for the same person
 */
export type SessionState =
    | { state: 'checking' }
    | { state: 'out', setup?: SetupView }
    | { state: 'in', view: SessionView }
    | { state: 'covered', view: SessionView, setup?: SetupView }

export const session: Store<SessionState> = store<SessionState>({state: 'checking'})

/**
 * The ports people reach the applications of the cluster at
 */
export const ingressPorts: Store<IngressPorts> = store<IngressPorts>(USUAL)

const outsideOf = (at: SessionState): string | undefined => at.state === 'in' || at.state === 'covered' ? at.view.outside : undefined

/**
 * The address of the cluster, when it is one that k3nest did not make: its machines are only looked at
 */
export const useOutside = (): string | undefined => session.use(outsideOf)

/**
 * The build of the pages that are open. When k3nest serves another one, they have to be loaded again
 */
let build: string | undefined
export const outdated: Store<boolean> = store<boolean>(false)

/**
 * How often the session is looked at without anybody asking, in milliseconds
 */
const LOOK: number = 60_000

function take(view: SessionView): void {
    //What stands in for the door while working on the pages tells less
    if (view.now) setTime('k3nest', Date.parse(view.now))
    if (view.build) {
        build ??= view.build
        if (build !== view.build) outdated.set(true)
    }
    if (view.ingress) ingressPorts.set(share(ingressPorts.get(), view.ingress))
    const before: SessionState = session.get()
    if ((before.state === 'covered' || before.state === 'in') && before.view.identity.id !== view.identity.id) {
        //Somebody else: nothing of the first one may stay, not in the memory of the page either
        location.assign('/')
        return
    }
    session.set({state: 'in', view})
}

async function leave(): Promise<void> {
    const before: SessionState = session.get()
    if (before.state === 'out' || before.state === 'covered') return
    session.set(before.state === 'in' ? {state: 'covered', view: before.view} : {state: 'out'})
    try {
        const setup: SetupView = await api<SetupView>('/api/setup', {polling: true})
        const at: SessionState = session.get()
        if (at.state === 'out' || at.state === 'covered') session.set({...at, setup})
    } catch {
        //The form is there all the same, and says what is wrong when it is sent
    }
}

/**
 * Look whether somebody is signed in. Where k3nest cannot be reached that stays open, and is looked at again
 */
export async function look(): Promise<void> {
    try {
        take(await api<SessionView>('/api/session', {polling: true}))
    } catch (error) {
        if (!(error instanceof ApiError)) throw error
        //A 401 has gone through whenSignedOut
    }
}

/**
 * Follow the session, for as long as the page is open
 */
export function startSession(): () => void {
    whenSignedOut(() => void leave())
    void look()
    const timer = setInterval(() => {
        const {state} = session.get()
        if (state === 'in' || state === 'checking') void look()
    }, LOOK)
    //Until k3nest answers for the first time, it is asked more often
    const soon = setInterval(() => session.get().state === 'checking' && void look(), 3000)
    const otherTab = (event: StorageEvent): void => {
        if (sessionKey.isChange(event)) void look()
    }
    addEventListener('storage', otherTab)
    const stop: () => void = keepAlive()
    return () => {
        clearInterval(timer)
        clearInterval(soon)
        removeEventListener('storage', otherTab)
        stop()
    }
}

/**
 * The person is there, although nothing is asked for: somebody who reads a log moves the mouse now and then. Told once a
 * minute at most
 */
function keepAlive(): () => void {
    let told: number = Date.now()
    const act = (): void => {
        if (Date.now() - told < LOOK || session.get().state !== 'in') return
        told = Date.now()
        void api<SessionView>('/api/session/active', {method: 'POST'}).then(take, () => undefined)
    }
    const events: string[] = ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'wheel']
    for (const event of events) addEventListener(event, act, {passive: true, capture: true})
    return () => {
        for (const event of events) removeEventListener(event, act, {capture: true})
    }
}

function enter({key, session: view}: SignedIn): void {
    sessionKey.set(key)
    take(view)
}

export async function signIn(username: string, password: string): Promise<void> {
    enter(await api<SignedIn>('/api/session', {method: 'POST', body: {username, password}}))
}

/**
 * What a one-time link can do. Looking leaves it usable
 */
export function lookAtLink(secret: string): Promise<LinkView> {
    return api<LinkView>('/api/enter', {method: 'POST', body: {secret, action: 'look'} satisfies EnterRequest})
}

export async function useLink(request: Exclude<EnterRequest, { action: 'look' }>): Promise<void> {
    enter(await api<SignedIn>('/api/enter', {method: 'POST', body: request}))
}

export async function signOut(): Promise<void> {
    await api('/api/session', {method: 'DELETE'}).catch((error: ApiError) => {
        if (error.status !== 401) throw error
    })
    sessionKey.set(undefined)
    //Nothing of what was on the pages stays in memory
    location.assign('/')
}

/**
 * Type the password again: k3nest asks for nothing for a few minutes
 */
export async function confirmPassword(password: string): Promise<void> {
    take(await api<SessionView>('/api/session/confirm', {method: 'POST', body: {password}}))
}

export async function stayHere(): Promise<void> {
    take(await api<SessionView>('/api/session/active', {method: 'POST'}))
}

export async function changePassword(current: string, next: string): Promise<void> {
    enter(await api<SignedIn>('/api/profile/password', {method: 'POST', body: {current, next}}))
}

/**
 * Wait until somebody is signed in
 */
export function signedIn(signal: AbortSignal): Promise<void> {
    return new Promise((resolve: () => void, reject: (reason: unknown) => void) => {
        if (session.get().state === 'in') return resolve()
        const stop: () => void = session.subscribe(() => {
            if (session.get().state !== 'in') return
            stop()
            resolve()
        })
        signal.addEventListener('abort', () => {
            stop()
            reject(signal.reason)
        }, {once: true})
    })
}
