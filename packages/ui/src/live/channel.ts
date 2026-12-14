import {CLOSE_SESSION_ENDED} from 'shared/access'
import type {KubeStatus, LiveEnd, LiveMessage, LiveTopic, LiveWatch} from 'shared/live'
import {api, ApiError, heard, lost, pause} from '../api/http'
import {look, signedIn} from '../api/session'
import {store, type Store} from '../lib/store'

/**
 * Something followed over the live channel
 */
export interface Follower {
    /**
     * What to ask for, with the version of now: it is asked for again whenever the channel was broken
     */
    request(): Omit<LiveWatch, 'id'> | { op: 'topic', topic: LiveTopic }
    event(event: unknown): void
    /**
     * It has ended, and is not followed any more. resync: read the list again
     */
    end(reason: LiveEnd | 'resync', status?: KubeStatus): void
}

/**
 * How long the channel may be silent, in milliseconds: k3nest says something every 15 seconds
 */
const SILENCE: number = 32_000

const WAITS: readonly number[] = [1000, 2000, 4000, 8000, 15_000]

/**
 * How often a WebSocket may fail, or its ticket be refused, before it is taken for impossible: Safari on an iPhone opens none
 * under a certificate it does not trust
 */
const HOPELESS: number = 3

/**
 * Whether there is no live channel, although k3nest answers. Then the lists are read again and again instead
 */
export const blocked: Store<boolean> = store<boolean>(false)

/**
 * The one live channel of a page, for everything it follows
 */
export class Channel {
    readonly #followers: Map<number, Follower> = new Map()

    readonly #sent: Set<number> = new Set()

    #socket: WebSocket | undefined

    #next: number = 1

    #run: AbortController | undefined

    #wake: () => void = () => undefined

    #silent: ReturnType<typeof setTimeout> | undefined

    #failures: number = 0

    /**
     * Follow something, until the function that is returned is called
     */
    public follow(follower: Follower): () => void {
        const id: number = this.#next++
        this.#followers.set(id, follower)
        this.#ask(id, follower)
        return () => {
            if (!this.#followers.delete(id) || !this.#sent.delete(id)) return
            this.#send({op: 'stop', id})
        }
    }

    /**
     * Be connected from now on
     */
    public start(): void {
        if (this.#run) return
        this.#run = new AbortController()
        void this.#keep(this.#run.signal)
    }

    public stop(): void {
        this.#run?.abort()
        this.#run = undefined
        this.#close()
    }

    /**
     * Try at once: the browser is online again, or somebody looks at the page
     */
    public retry(): void {
        this.#wake()
    }

    #ask(id: number, follower: Follower): void {
        if (this.#socket?.readyState !== WebSocket.OPEN) return
        this.#sent.add(id)
        this.#send({...follower.request(), id})
    }

    #send(message: object): void {
        if (this.#socket?.readyState === WebSocket.OPEN) this.#socket.send(JSON.stringify(message))
    }

    #close(): void {
        clearTimeout(this.#silent)
        this.#sent.clear()
        const socket: WebSocket | undefined = this.#socket
        this.#socket = undefined
        if (!socket) return
        socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null
        socket.close()
    }

    async #keep(signal: AbortSignal): Promise<void> {
        for (let attempt: number = 0; !signal.aborted;) {
            try {
                //A WebSocket that is refused tells a page nothing, the request for its ticket does
                const {ticket} = await api<{ ticket: string }>('/api/tickets', {method: 'POST', body: {kind: 'channel', target: {type: 'live'}}, polling: true, signal})
                const lasted: boolean = await this.#connect(ticket, signal)
                this.#failures = lasted ? 0 : this.#failures + 1
                blocked.set(this.#failures >= HOPELESS)
                if (lasted) attempt = 0
            } catch (error) {
                if (signal.aborted) return
                if (error instanceof ApiError && error.status === 401) {
                    //At once when it was only the key of a session that has been replaced
                    await signedIn(signal).catch(() => undefined)
                    continue
                }
                //Too many pages are open, for one: this one has to do without
                if (error instanceof ApiError && error.status >= 400) blocked.set(++this.#failures >= HOPELESS)
            }
            const wait: number = WAITS[Math.min(attempt++, WAITS.length - 1)]
            await Promise.race([pause(wait, signal), new Promise<void>((resolve: () => void) => void (this.#wake = resolve))]).catch(() => undefined)
        }
    }

    /**
     * @returns once it is closed: whether it was open at all
     */
    #connect(ticket: string, signal: AbortSignal): Promise<boolean> {
        return new Promise((resolve: (lasted: boolean) => void) => {
            const socket: WebSocket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/channel/${ticket}`)
            let opened: boolean = false
            const over = (): void => {
                signal.removeEventListener('abort', over)
                if (this.#socket === socket) this.#close()
                resolve(opened)
            }
            const listen = (): void => {
                clearTimeout(this.#silent)
                this.#silent = setTimeout(() => {
                    lost()
                    over()
                }, SILENCE)
            }
            this.#socket = socket
            signal.addEventListener('abort', over)
            listen()
            socket.onopen = () => {
                opened = true
                heard()
                for (const [id, follower] of this.#followers) this.#ask(id, follower)
            }
            socket.onmessage = ({data}: MessageEvent<string>) => {
                heard()
                listen()
                this.#receive(JSON.parse(data) as LiveMessage)
            }
            socket.onclose = ({code}: CloseEvent) => {
                //Only k3nest knows why: a session that has ended looks like a cable that was pulled
                if (code === CLOSE_SESSION_ENDED) void look()
                over()
            }
        })
    }

    #receive(message: LiveMessage): void {
        if ('op' in message) {
            if (message.op !== 'resync') return
            //This page was too slow, and k3nest has ended everything
            const ids: number[] = [...this.#sent]
            this.#sent.clear()
            for (const id of ids) {
                const follower: Follower | undefined = this.#followers.get(id)
                if (!follower) continue
                if (follower.request().op === 'topic') this.#ask(id, follower)
                else this.#end(id, follower, 'resync')
            }
            return
        }
        const follower: Follower | undefined = this.#followers.get(message.id)
        if (!follower) return
        if ('event' in message) follower.event(message.event)
        else this.#end(message.id, follower, message.end.reason, message.end.status)
    }

    #end(id: number, follower: Follower, reason: LiveEnd | 'resync', status?: KubeStatus): void {
        this.#followers.delete(id)
        this.#sent.delete(id)
        follower.end(reason, status)
    }
}
