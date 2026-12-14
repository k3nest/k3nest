import type {Reason} from 'shared'
import type {KubeObject} from 'shared/health'
import {type KubeStatus, type LiveEnd, reasonOfStatus} from 'shared/live'
import {ApiError, kubeJson, pause, reasonOf} from '../api/http'
import {signedIn} from '../api/session'
import type {TableColumn, TableRow} from '../data/kinds'
import type {Followed, ListSpec, ListState} from '../data/list'
import {now} from '../lib/clock'
import {blocked} from './channel'
import {channel, isAway, isLive, learn, untilBetter} from './line'
import {madeAt, plain} from './project'
import {reading} from './turns'

interface Table {
    columnDefinitions?: TableColumn[]
    rows?: { cells: unknown[], object?: KubeObject | null }[]
}

interface KubeList extends Table {
    metadata: { resourceVersion?: string, continue?: string }
    items?: KubeObject[]
}

const PAGE: number = 500
/**
 * More than this is never held: a browser that runs out of memory shows nothing at all
 */
const MOST_PAGES: number = 30

/**
 * For how long a list is followed after the last one who looked at it: the next page often needs it again
 */
const GRACE: number = 5000

const AGAIN: number = 10_000

const TABLE: string = 'application/json;as=Table;v=v1;g=meta.k8s.io,application/json'

/**
 * The rows of a table in the form of objects. Those of Secrets have nothing but their cells
 */
function rowsOf({rows = []}: Table, path: string, columns: TableColumn[] = []): TableRow[] {
    const namespace: string | undefined = /\/namespaces\/([^/]+)\//.exec(path)?.[1]
    const age: number = columns.findIndex(({name}: TableColumn) => name === 'Age')
    return rows.map(({cells, object}): TableRow => {
        if (object?.metadata) return {metadata: plain(object).metadata, cells}
        const at: string | undefined = madeAt(cells[age], now())
        return {metadata: {name: String(cells[0]), ...namespace ? {namespace: decodeURIComponent(namespace)} : {}, ...at ? {creationTimestamp: at} : {}}, cells}
    })
}

const versionOf = (metadata: object | undefined): string | undefined => (metadata as { resourceVersion?: string } | undefined)?.resourceVersion || undefined

const keyOf = ({metadata}: KubeObject): string => `${metadata.namespace ?? ''}/${metadata.name}`

/**
 * One list that is read once, and then followed
 */
export class Kept implements Followed {
    #state: ListState = {}

    #objects: Map<string, KubeObject> = new Map()

    #dirty: boolean = false

    #version: string = ''

    #holders: number = 0

    #run: AbortController | undefined

    #leaving: ReturnType<typeof setTimeout> | undefined

    readonly #listeners: Set<() => void> = new Set()

    public constructor(protected readonly spec: ListSpec, protected readonly onLeft: () => void) {
    }

    public get state(): ListState {
        if (this.#dirty) {
            this.#dirty = false
            this.#state = {...this.#state, items: [...this.#objects.values()]}
        }
        return this.#state
    }

    /**
     * Whether it is known what is in the list, or why not
     */
    public get settled(): boolean {
        return !!this.#state.items || !!this.#state.reason && !isAway(this.#state.reason)
    }

    public subscribe(listener: () => void): () => void {
        this.#listeners.add(listener)
        return () => this.#listeners.delete(listener)
    }

    /**
     * Follow it until what is returned is called
     */
    public hold(): () => void {
        this.#holders++
        clearTimeout(this.#leaving)
        if (!this.#run) {
            this.#run = new AbortController()
            void this.#keep(this.#run.signal)
        }
        let held: boolean = true
        return () => {
            if (!held) return
            held = false
            if (--this.#holders) return
            this.#leaving = setTimeout(() => {
                this.#run?.abort()
                this.#run = undefined
                this.onLeft()
            }, GRACE)
        }
    }

    /**
     * Put in what the API answered to a change, before the watch tells of it
     */
    public take(object: KubeObject): void {
        const known: KubeObject | undefined = this.#objects.get(keyOf(object))
        if (!this.#state.items || this.#state.columns || !known) return
        //The watch may have been faster, and may know more
        if (Number(versionOf(known.metadata)) >= Number(versionOf(object.metadata))) return
        this.#objects.set(keyOf(object), this.#project(object))
        this.#changed()
    }

    #project(object: KubeObject): KubeObject {
        return this.spec.project ? this.spec.project(object) : object
    }

    #changed(): void {
        this.#dirty = true
        this.#tell()
    }

    #tell(): void {
        for (const listener of [...this.#listeners]) listener()
    }

    #set(change: Partial<ListState>): void {
        this.#state = {...this.state, ...change}
        this.#tell()
    }

    async #keep(signal: AbortSignal): Promise<void> {
        for (let attempt: number = 0; !signal.aborted;) {
            try {
                await this.#read(signal)
                attempt = 0
                if (this.spec.every || !isLive()) {
                    await pause(this.spec.every ?? AGAIN, signal)
                    //Nobody looks: there is time until somebody does
                    if (document.hidden) await new Promise<void>((resolve: () => void) => document.addEventListener('visibilitychange', () => resolve(), {once: true, signal}))
                } else await this.#follow(signal)
            } catch (error) {
                if (signal.aborted) return
                const reason: Reason = reasonOf(error)
                if (error instanceof ApiError) learn(error)
                const status: number = error instanceof ApiError ? error.status : 0
                //The pages of a long list were read too slowly: from the first one again
                if (status === 410 && attempt < 3) {
                    await pause(500 * ++attempt, signal).catch(() => undefined)
                    continue
                }
                //A refusal does not change by asking again, but the rights of somebody do
                const refused: boolean = status >= 400 && status < 500 && status !== 429 && status !== 401
                //What was there stays where it is as long as nobody says that it may not be read: an answer that breaks off in
                //the middle says nothing about the list
                if (refused) {
                    this.#objects.clear()
                    this.#dirty = false
                    this.#state = {reason}
                    this.#tell()
                } else if (!this.state.items) this.#set({reason, reading: undefined})
                if (reason.code === 'E_SIGN_IN') {
                    //The page goes on from here when the same person is back
                    await signedIn(signal).catch(() => undefined)
                    continue
                }
                await (refused ? pause(60_000, signal) : untilBetter(attempt++, signal)).catch(() => undefined)
            }
        }
    }

    async #read(signal: AbortSignal): Promise<void> {
        const {path, labelSelector, fieldSelector, rank = 0, every, table} = this.spec
        const objects: Map<string, KubeObject> = new Map()
        let columns: TableColumn[] | undefined
        let next: string | undefined
        for (let page: number = 0; ; page++) {
            if (page === MOST_PAGES) throw new ApiError({code: 'E_TOO_MANY', params: {limit: PAGE * MOST_PAGES}}, 400)
            const query: URLSearchParams = new URLSearchParams({limit: String(PAGE), ...labelSelector ? {labelSelector} : {}, ...fieldSelector ? {fieldSelector} : {}, ...next ? {continue: next} : {}, ...table ? {includeObject: 'Metadata'} : {}})
            const list: KubeList = await reading.take(rank, () => kubeJson<KubeList>(`${path}?${query}`, {polling: true, signal, ...table ? {accept: TABLE} : {}}))
            columns ??= list.columnDefinitions
            //An API that somebody added may know nothing of tables
            for (const object of list.items ?? rowsOf(list, path, columns)) objects.set(keyOf(object), list.items ? this.#project(object) : object)
            this.#version = list.metadata.resourceVersion ?? ''
            next = list.metadata.continue || undefined
            if (!next) break
            if (!this.#state.items) this.#set({reading: objects.size})
        }
        if (!every) learn()
        this.#objects = objects
        this.#dirty = true
        this.#state = {items: [], ...columns ? {columns} : {}}
        this.#tell()
    }

    /**
     * Follow the list, until it has to be read again
     */
    async #follow(signal: AbortSignal): Promise<void> {
        for (let attempt: number = 0; ;) {
            const began: number = Date.now()
            const {reason, status} = await this.#watch(signal)
            if (reason === 'gone' || reason === 'resync') return
            if (reason === 'denied' || reason === 'refused') throw new ApiError(status ? reasonOfStatus(status) : {code: 'E_FORBIDDEN'}, status?.code ?? 403)
            if (reason === 'limit') {
                await pause(10_000, signal)
                return
            }
            //The API server ends every watch after some minutes. One that ends at once, again and again, is another thing
            if (reason === 'closed' && Date.now() - began > 5000) attempt = 0
            else if (reason === 'down' || attempt) await untilBetter(attempt++, signal)
            else attempt++
        }
    }

    #watch(signal: AbortSignal): Promise<{ reason: LiveEnd | 'resync', status?: KubeStatus }> {
        const {path, labelSelector, fieldSelector} = this.spec
        return new Promise((resolve, reject) => {
            const over = (reason: LiveEnd | 'resync', status?: KubeStatus): void => {
                signal.removeEventListener('abort', stop)
                unblock()
                release()
                resolve({reason, status})
            }
            const stop = (): void => {
                unblock()
                release()
                reject(signal.reason as Error)
            }
            //Nothing will ever come this way: it is read again and again from now on
            const unblock: () => void = blocked.subscribe(() => blocked.get() && over('resync'))
            const release: () => void = channel.follow({
                request: () => ({op: 'watch', path, from: this.#version, ...this.#state.columns ? {as: 'table', includeObject: 'Metadata'} : {as: 'object'}, ...labelSelector ? {labelSelector} : {}, ...fieldSelector ? {fieldSelector} : {}}),
                event: (event: unknown) => {
                    const {type, object} = event as { type: string, object: KubeObject }
                    if (type === 'ERROR') {
                        const status = object as unknown as KubeStatus
                        return over(status.code === 410 ? 'gone' : 'closed', status)
                    }
                    this.#version = versionOf(object.metadata) ?? versionOf((object as unknown as Table).rows?.[0]?.object?.metadata) ?? this.#version
                    if (type === 'BOOKMARK') return
                    for (const one of this.#state.columns ? rowsOf(object as unknown as Table, path, this.#state.columns) : [this.#project(object)]) {
                        if (type === 'DELETED') this.#objects.delete(keyOf(one))
                        else this.#objects.set(keyOf(one), one)
                    }
                    this.#changed()
                },
                end: over
            })
            signal.addEventListener('abort', stop, {once: true})
        })
    }
}

const kept: Map<string, Kept> = new Map()

/**
 * The list for a question. Whoever asks the same gets the same one
 */
export function listOf(spec: ListSpec): Kept {
    const key: string = JSON.stringify([spec.path, spec.labelSelector, spec.fieldSelector, spec.table])
    const known: Kept | undefined = kept.get(key)
    if (known) return known
    const made: Kept = new Kept(spec, () => kept.delete(key))
    kept.set(key, made)
    return made
}

/**
 * Give all lists what the API answered to a change
 */
export function takeEverywhere(path: string, object: KubeObject): void {
    for (const [key, each] of kept) if ((JSON.parse(key) as string[])[0] === path) each.take(object)
}
