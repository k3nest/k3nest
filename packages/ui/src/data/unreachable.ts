import {layoutOf, type Layout} from 'shared/health'
import type {Snapshot, Source, Trouble} from './model'

const EMPTY: Snapshot = {link: {state: 'browser'}, may: [], cluster: undefined, nodes: [], nodesKnown: false, load: {}, operations: [], tooOpen: [], rights: {}}
const NOTHING: Trouble = {}
const NO_LAYOUT: Layout = layoutOf(undefined, '')

/**
 * The source until the pages are connected to the supervisor: it knows nothing, and says so
 */
export const unreachable: Source = {
    subscribe: () => () => undefined,
    snapshot: () => EMPTY,
    open: () => () => undefined,
    trouble: () => NOTHING,
    namespace: () => undefined,
    sizes: () => Promise.reject(new Error('There is no connection')),
    planRebuild: () => Promise.reject(new Error('There is no connection')),
    rebuildNode: () => Promise.reject(new Error('There is no connection')),
    planRecovery: () => Promise.reject(new Error('There is no connection')),
    recover: () => Promise.reject(new Error('There is no connection')),
    startNode: () => Promise.reject(new Error('There is no connection')),
    decide: () => Promise.reject(new Error('There is no connection')),
    operationLog: () => Promise.resolve({text: '', size: 0}),
    pod: () => undefined,
    logs: {read: () => Promise.resolve([]), follow: () => Promise.resolve()},
    list: () => ({state: {}, subscribe: () => () => undefined, hold: () => () => undefined}),
    read: () => Promise.reject(new Error('There is no connection')),
    kinds: () => Promise.resolve([]),
    count: () => Promise.resolve(0),
    layout: () => NO_LAYOUT,
    askRight: () => undefined,
    look: () => Promise.reject(new Error('There is no connection')),
    change: () => Promise.reject(new Error('There is no connection')),
    changeAll: () => Promise.resolve([])
}
