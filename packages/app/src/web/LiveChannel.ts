import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import type {IncomingMessage} from 'node:http'
import type {Duplex} from 'node:stream'
import {CLOSE_SESSION_ENDED, type Permission} from 'shared/access'
import type {KubeStatus, LiveEnd, LiveMessage, LiveRequest, LiveWatch} from 'shared/live'
import {type RawData, WebSocket, WebSocketServer} from 'ws'
import type {PersonalApi} from '../components/ClusterApi.js'
import {GatewayException} from '../exceptions/GatewayException.js'
import type {KubeException} from '../exceptions/KubeException.js'
import {readStatus} from '../lib/kube/client.js'
import {personOf} from '../lib/kube/headers.js'
import {Lines} from '../lib/kube/lines.js'
import {type KubeCall, kubeWatch} from '../lib/kube/path.js'
import {statusOfError, tellable} from './answers.js'
import {TABLE} from './KubeProxy.js'
import {Slots} from './Slots.js'
import type {Topics, TopicSource} from './Topics.js'
import type {Session, Target, TargetHandler, Ticket, TicketKind} from './types.js'

/**
 * How much may wait to be read by a browser, in bytes. Above high, Kubernetes is kept waiting; below low, it goes on
 */
const WAITING: { high: number, low: number } = {high: 1024 * 1024, low: 256 * 1024}

/**
 * How many pings may stay without an answer
 */
const SILENT: number = 4

/**
 * What one browser may follow at the same time. The page of an ingress controller needs 36, and what the page before it has followed goes
 * on for some seconds (counted, 2026-12-17)
 */
const FOLLOWED: number = 50

const LONGEST_MESSAGE: number = 64 * 1024

const LONGEST_EVENT: number = 4 * 1024 * 1024

/**
 * How many messages a browser may send between two pings
 */
const MESSAGES: number = 400

const ACCEPT: Readonly<Record<NonNullable<LiveWatch['as']>, string>> = {
    object: 'application/json',
    table: TABLE,
    metadata: 'application/json;as=PartialObjectMetadata;v=v1;g=meta.k8s.io'
}

/**
 * Something a browser follows
 */
interface Followed {
    stop(): void
    /**
     * The browser does not keep up
     */
    pause(): void
    resume(): void
}

/**
 * One live channel: the WebSocket of one page. The events of Kubernetes pass through it as they are: they are cut at the
 * line feeds, and get a head with the number of the request
 */
class Channel {
    readonly #followed: Map<number, Followed> = new Map()

    readonly #timer: NodeJS.Timeout

    #slow: NodeJS.Timeout | undefined

    #silent: number = 0

    #messages: number = 0

    constructor(
        protected readonly socket: WebSocket,
        protected readonly session: Session,
        protected readonly api: PersonalApi,
        protected readonly topics: Topics,
        protected readonly watches: Slots,
        protected readonly log: ILogger,
        protected readonly timing: { patience: number, ping: number }
    ) {
        socket.on('message', (data: RawData, binary: boolean): void => this.receive(data, binary))
        socket.on('pong', (): void => void (this.#silent = 0))
        socket.on('error', (error: Error): void => this.log.debug('Live channel: %s', error.message))
        this.#timer = setInterval((): void => this.ping(), timing.ping)
        const end = (): void => this.close(CLOSE_SESSION_ENDED, 'The session has ended')
        session.signal.addEventListener('abort', end)
        socket.on('close', (): void => {
            session.signal.removeEventListener('abort', end)
            clearInterval(this.#timer)
            this.stopAll()
        })
        if (session.signal.aborted) end()
    }

    /**
     * Close it. A browser that does not answer is not waited for
     */
    public close(code: number, reason: string): void {
        this.stopAll()
        this.socket.close(code, reason)
        setTimeout((): void => this.socket.terminate(), 1000).unref()
    }

    protected stopAll(): void {
        clearTimeout(this.#slow)
        this.#slow = undefined
        for (const followed of this.#followed.values()) followed.stop()
        this.#followed.clear()
    }

    protected ping(): void {
        this.#messages = 0
        if (++this.#silent > SILENT) return this.socket.terminate()
        this.socket.ping()
        this.tell({op: 'ping'})
    }

    protected tell(message: LiveMessage): void {
        this.send(JSON.stringify(message))
    }

    protected send(data: string | Buffer): void {
        if (this.socket.readyState !== WebSocket.OPEN) return
        this.socket.send(data, {binary: false}, (): void => this.sent())
        if (this.#slow || this.socket.bufferedAmount <= WAITING.high) return
        for (const followed of this.#followed.values()) followed.pause()
        this.#slow = setTimeout((): void => this.startOver(), this.timing.patience)
    }

    protected sent(): void {
        if (!this.#slow || this.socket.bufferedAmount > WAITING.low) return
        clearTimeout(this.#slow)
        this.#slow = undefined
        for (const followed of this.#followed.values()) followed.resume()
    }

    /**
     * The browser is too far behind. Nothing is kept for it: it reads the lists again when it has read what is on its way
     */
    protected startOver(): void {
        this.stopAll()
        this.tell({op: 'resync'})
    }

    protected receive(data: RawData, binary: boolean): void {
        if (++this.#messages > MESSAGES) return this.close(1008, 'Too many messages')
        let request: LiveRequest
        try {
            request = JSON.parse((data as Buffer).toString('utf8'))
            if (binary || !Number.isSafeInteger(request.id)) throw new TypeError('No request')
        } catch {
            return this.close(1007, 'This is no request')
        }
        const {id} = request
        if (request.op === 'stop') {
            this.#followed.get(id)?.stop()
            this.#followed.delete(id)
        } else if (this.#followed.has(id)) this.end(id, 'refused', new GatewayException('E_KUBE_QUERY', 'The number {name} is in use', {name: id}))
        else if (this.#followed.size >= FOLLOWED) this.end(id, 'limit', new GatewayException('E_LIMIT', 'Too much is followed', {what: 'followed', limit: FOLLOWED}))
        else if (request.op === 'topic') this.followTopic(id, String(request.topic))
        else if (request.op === 'watch') void this.watch(request)
        else this.end(id, 'refused', new GatewayException('E_KUBE_QUERY', 'There is no such request', {name: 'op'}))
        //One that was already behind before this was added
        if (this.#slow) this.#followed.get(id)?.pause()
    }

    /**
     * Tell the browser that something has ended, and why
     */
    protected end(id: number, reason: LiveEnd, error?: GatewayException | KubeException, status?: KubeStatus): void {
        const told: KubeStatus | undefined = status ?? (error && statusOfError(error))
        this.tell({id: id, end: {reason: reason, ...(told ? {status: told} : {})}})
    }

    protected followTopic(id: number, name: string): void {
        const source: TopicSource | undefined = this.topics.get(name)
        if (!source) return this.end(id, 'refused', new GatewayException('E_TOPIC_UNKNOWN', 'There is no such topic'))
        let paused: boolean = false
        let missed: boolean = false
        const sendAll = (): void => this.tell({id: id, event: {all: source.all()}})
        const stop: () => void = source.subscribe((change?: unknown): void => {
            //Changes are not kept for a slow browser: it gets everything once it is back
            if (paused) missed = true
            else if (change === undefined) sendAll()
            else this.tell({id: id, event: {changed: change}})
        })
        this.#followed.set(id, {
            stop: stop,
            pause: (): void => void (paused = true),
            resume: (): void => {
                paused = false
                if (!missed) return
                missed = false
                sendAll()
            }
        })
        sendAll()
    }

    protected async watch(request: LiveWatch): Promise<void> {
        const {id} = request
        const abort: AbortController = new AbortController()
        let answer: IncomingMessage | undefined
        let paused: boolean = false
        let release: (() => void) | undefined
        const followed: Followed = {
            stop: (): void => {
                abort.abort()
                release?.()
            },
            pause: (): void => {
                paused = true
                answer?.pause()
            },
            resume: (): void => {
                paused = false
                answer?.resume()
            }
        }
        //Before anything is waited for: it can be stopped from now on
        this.#followed.set(id, followed)
        const finish = (reason: LiveEnd, error?: GatewayException | KubeException, status?: KubeStatus): void => {
            if (abort.signal.aborted) return
            followed.stop()
            this.#followed.delete(id)
            this.end(id, reason, error, status)
        }
        try {
            const call: KubeCall = kubeWatch(String(request.path), {
                from: String(request.from),
                ...textsOf(request, 'labelSelector', 'fieldSelector', 'includeObject')
            })
            release = this.watches.take(this.session)
            answer = await this.api.as(personOf(this.session.identity)).send({
                url: call.url,
                headers: {Accept: call.secrets ? TABLE : ACCEPT[request.as ?? 'object'] ?? ACCEPT.object},
                signal: abort.signal
            })
            if (answer.statusCode !== 200) return finish(...await this.refusalOf(answer))
            const [head, tail]: Buffer[] = [Buffer.from(`{"id":${id},"event":`), Buffer.from('}')]
            const lines: Lines = new Lines(LONGEST_EVENT)
            const cut = (chunk: Buffer): void => {
                try {
                    for (const line of lines.push(chunk)) {
                        if (abort.signal.aborted) return
                        if (call.secrets && !isTableEvent(line)) return finish('refused', new GatewayException('E_CLUSTER_ANSWER', 'Kubernetes did not answer with a table of the Secrets'))
                        this.send(Buffer.concat([head, line, tail]))
                    }
                } catch (error) {
                    if (!(error instanceof RangeError)) throw error
                    finish('limit', new GatewayException('E_TOO_LARGE', 'An event is longer than {limit} bytes', {limit: LONGEST_EVENT}))
                }
            }
            answer.on('end', (): void => finish('closed'))
            //Kubernetes also breaks off who does not keep up: that alone does not mean that it is down
            answer.on('error', (): void => finish(this.api.state.state === 'ready' ? 'closed' : 'down'))
            answer.on('data', cut)
            if (paused) answer.pause()
        } catch (error) {
            if (abort.signal.aborted) return
            const told: GatewayException | KubeException = tellable(error, this.log)
            finish(told.errno === 'E_LIMIT' ? 'limit' : told.errno.startsWith('E_CLUSTER_') ? 'down' : 'refused', told)
        }
    }

    protected async refusalOf(answer: IncomingMessage): Promise<[LiveEnd, GatewayException?, KubeStatus?]> {
        const status: KubeStatus = await readStatus(answer)
        //The session of k3nest with Kubernetes, not the one of the person
        if (status.code === 401) {
            const refusal: GatewayException = await this.api.refusal()
            return [refusal.errno === 'E_CLUSTER_CREDENTIAL' ? 'down' : 'refused', refusal]
        }
        const reason: LiveEnd = status.code === 403 ? 'denied' : status.code === 410 ? 'gone' : status.code === 429 || status.code >= 500 ? 'closed' : 'refused'
        return [reason, undefined, status]
    }
}

/**
 * The parameters that are there, as texts
 */
function textsOf<Name extends keyof LiveWatch>(request: LiveWatch, ...names: Name[]): Partial<Record<Name, string>> {
    return Object.fromEntries(names.filter((name: Name): boolean => typeof request[name] === 'string' && request[name] !== '').map((name: Name): [string, unknown] => [name, request[name]])) as Partial<Record<Name, string>>
}

/**
 * Whether an event carries a table, or the end of the watch. Anything else could hold the values of Secrets
 */
function isTableEvent(line: Buffer): boolean {
    return /^\s*{\s*"type"\s*:\s*"[A-Z]+"\s*,\s*"object"\s*:\s*{\s*"kind"\s*:\s*"(Table|Status)"/.test(line.subarray(0, 128).toString('latin1'))
}

/**
 * The live channels of the browsers: one WebSocket for each page, for everything it follows
 */
export class LiveChannel extends Component implements TargetHandler {
    public readonly permission: Permission = 'cluster.view'

    @Inject('log')
    protected readonly log: ILogger

    @Inject('clusterApi')
    protected readonly api: PersonalApi

    @Inject('topics')
    protected readonly topics: Topics

    /**
     * How long a browser may lag behind, in milliseconds, before it has to start over
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly patience: number = 30000

    /**
     * The time between two pings, in milliseconds. A browser that hears none for two of them knows that it is cut off
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly ping: number = 15000

    protected readonly channels: Slots = new Slots('channels', {person: 12, all: 200, reserved: 40})

    protected readonly watches: Slots = new Slots('watches', {person: 4 * FOLLOWED, all: 500, reserved: 4 * FOLLOWED})

    readonly #open: Set<Channel> = new Set()

    //Without compression: it would hold memory for each channel, and the events back
    readonly #server: WebSocketServer = new WebSocketServer({noServer: true, perMessageDeflate: false, maxPayload: LONGEST_MESSAGE})

    protected async destroy(): Promise<void> {
        for (const channel of this.#open) channel.close(1001, 'k3nest is stopping')
    }

    /**
     * Look at what a ticket is asked for, while a refusal can still be explained
     */
    public check(target: Target, session: Session, _kind: TicketKind): Target {
        this.channels.check(session)
        return {type: target.type}
    }

    /**
     * Take over the connection of a browser that came with a ticket
     */
    public channel({session}: Ticket, request: IncomingMessage, socket: Duplex, head: Buffer): void {
        const release: () => void = this.channels.take(session)
        socket.once('close', release)
        this.#server.handleUpgrade(request, socket, head, (client: WebSocket): void => {
            const channel: Channel = new Channel(client, session, this.api, this.topics, this.watches, this.log, {patience: this.patience, ping: this.ping})
            this.#open.add(channel)
            client.on('close', (): unknown => this.#open.delete(channel))
        })
    }
}
