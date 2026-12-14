import type {NodeView, Operation, Reason} from 'shared'
import type {ApiState, ClusterTopic, LiveEnd, LiveTopic, PendingRight, TopicEvent} from 'shared/live'
import {pause, reach, type ApiError} from '../api/http'
import {store, type Store} from '../lib/store'
import {blocked, Channel} from './channel'
import {merged} from './merged'

/**
 * The live channel of this page
 */
export const channel: Channel = new Channel()

/**
 * The Kubernetes API, as k3nest sees it. undefined until somebody said something about it
 */
export const apiState: Store<ApiState | undefined> = store<ApiState | undefined>(undefined)

/**
 * The namespaces in which operators can still do what an administrator has taken from them; '*' when it is not known which
 */
export const tooOpen: Store<string[]> = store<string[]>([])

/**
 * What the supervisor is doing
 */
export const doing: Store<string | undefined> = store<string | undefined>(undefined)

export const nodeViews: Store<NodeView[] | undefined> = store<NodeView[] | undefined>(undefined)

export const operations: Store<Operation[] | undefined> = store<Operation[] | undefined>(undefined)

/**
 * Learn how the API is from a request to it that failed or not: a page that has no live channel knows nothing else
 */
export function learn(error?: ApiError): void {
    const before: ApiState | undefined = apiState.get()
    if (!error) {
        if (before?.state !== 'ready') apiState.set({state: 'ready', since: new Date().toISOString()})
        return
    }
    const {code, params} = error.reason
    if (code !== 'E_CLUSTER_DOWN' && code !== 'E_CLUSTER_STARTING') return
    const state: ApiState['state'] = code === 'E_CLUSTER_DOWN' ? 'down' : 'starting'
    if (before?.state === state) return
    apiState.set({state, since: String(params?.since ?? new Date().toISOString()), ...params?.cause ? {reason: {code: params.cause} as ApiState['reason']} : {}})
}

/**
 * Wait until it is worth asking again: at once when the connection or the API is back, and after a while in any case
 */
export async function untilBetter(attempt: number, signal: AbortSignal): Promise<void> {
    const ok = (): boolean => reach.get().up && apiState.get()?.state !== 'down' && apiState.get()?.state !== 'starting'
    const wasOk: boolean = ok()
    const stop: (() => void)[] = []
    const better = new Promise<void>((resolve: () => void) => {
        const look = (): void => {
            if (!wasOk && ok()) resolve()
        }
        stop.push(reach.subscribe(look), apiState.subscribe(look))
    })
    try {
        await Promise.race([better, pause([1000, 2000, 4000, 8000, 15_000][Math.min(attempt, 4)] * (.8 + Math.random() * .4), signal)])
    } finally {
        for (const each of stop) each()
    }
}

/**
 * Follow a topic of k3nest. One that it does not tell about stays what it was
 */
function follow<T extends LiveTopic>(topic: T, take: (event: unknown) => void, signal: AbortSignal): void {
    const start = (attempt: number): void => {
        const release: () => void = channel.follow({
            request: () => ({op: 'topic', topic}),
            event: take,
            end: (reason: LiveEnd | 'resync') => {
                if (reason === 'refused' || reason === 'denied') return
                void pause(Math.min(1000 * 2 ** attempt, 30_000), signal).then(() => start(attempt + 1), () => undefined)
            }
        })
        signal.addEventListener('abort', release, {once: true})
    }
    start(0)
}

/**
 * Follow what k3nest itself tells, until the signal
 */
export function followTopics(signal: AbortSignal): void {
    follow('cluster', (event: unknown) => {
        if (!('all' in (event as TopicEvent<ClusterTopic>))) return
        const {api, rights: pending = [], phase} = (event as { all: ClusterTopic }).all
        doing.set(phase)
        apiState.set(api)
        tooOpen.set(pending.filter(({wanted}: PendingRight) => wanted === 'closed').map(({namespace}: PendingRight) => namespace))
    }, signal)
    follow('nodes', (event: unknown) => {
        const said = event as TopicEvent<NodeView[], NodeView | { name: string, removed: true }>
        if ('all' in said) return nodeViews.set(said.all)
        const {changed} = said
        if ('removed' in changed) nodeViews.set((nodeViews.get() ?? []).filter(({name}: NodeView) => name !== changed.name))
        else nodeViews.set(merged(nodeViews.get(), changed, ({name}: NodeView) => name, 'last'))
    }, signal)
    follow('operations', (event: unknown) => {
        const said = event as TopicEvent<Operation[], Operation>
        operations.set('all' in said ? said.all : merged(operations.get(), said.changed, ({id}: Operation) => id, 'first'))
    }, signal)
}

/**
 * Whether what is followed arrives by itself. If not, it is read again and again
 */
export function isLive(): boolean {
    return !blocked.get()
}

/**
 * The reason of an error of the API that says only that it is not there
 */
export function isAway(reason: Reason | undefined): boolean {
    return !!reason && ['E_UNREACHABLE_K3NEST', 'E_FOREIGN_ANSWER', 'E_SLOW', 'E_CLUSTER_DOWN', 'E_CLUSTER_STARTING', 'E_SIGN_IN', 'E_STOPPING', 'E_STARTING'].includes(reason.code)
}
