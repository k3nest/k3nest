import {Component, type ILogger} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import type {IncomingMessage, ServerResponse} from 'node:http'
import type {Socket} from 'node:net'
import type {Duplex} from 'node:stream'
import type {Permission} from 'shared/access'
import type {KubeStatus} from 'shared/live'
import type {PersonalApi} from '../components/ClusterApi.js'
import {GatewayException} from '../exceptions/GatewayException.js'
import {complain} from '../lib/complain.js'
import {type KubeUpgrade, readStatus} from '../lib/kube/client.js'
import {personOf} from '../lib/kube/headers.js'
import {kubeChannel, kubeDownload, type KubeStream} from '../lib/kube/path.js'
import {passOn, refuse, STALLED, statusOfError, tellable} from './answers.js'
import type {AuditSink} from './AuditSink.js'
import {endingWith} from './ending.js'
import {Slots} from './Slots.js'
import type {Session, Target, TargetHandler, Ticket, TicketKind} from './types.js'

/**
 * A terminal, a followed log or the file of a log. path is the one in Kubernetes, with its query
 */
export interface KubeTarget extends Target {
    readonly type: 'kube'
    readonly path: string
}

/**
 * The subprotocols. For a terminal, the first byte of each message says which stream it is of: 0 input, 1 output, 2 errors,
 * 3 how it ended, 4 the size; v5 can also close the input. The messages of a log are its bytes
 */
const PROTOCOLS: Readonly<Record<KubeStream['kind'], readonly string[]>> = {
    exec: ['v5.channel.k8s.io', 'v4.channel.k8s.io'],
    attach: ['v5.channel.k8s.io', 'v4.channel.k8s.io'],
    log: ['binary.k8s.io']
}

const KEEP_ALIVE: number = 15000

/**
 * How long the other side has to close after one side did, in milliseconds
 */
const CLOSING: number = 5000

/**
 * Connects a browser with a container: the two sockets are tied together, and the frames between them are not read. Either
 * side that does not read stops the other
 */
export class KubePipe extends Component implements TargetHandler<KubeTarget> {
    public readonly permission: Permission = 'cluster.view'

    @Inject('log')
    protected readonly log: ILogger

    @Inject('clusterApi')
    protected readonly api: PersonalApi

    @Inject('audit')
    protected readonly audit: AuditSink

    protected readonly terminals: Slots = new Slots('terminals', {person: 8, all: 40, reserved: 16})

    protected readonly logs: Slots = new Slots('logs', {person: 24, all: 100, reserved: 30})

    readonly #open: Set<Duplex> = new Set()

    protected async destroy(): Promise<void> {
        for (const socket of this.#open) socket.destroy()
    }

    /**
     * Look at what a ticket is asked for: a WebSocket that is refused tells a page nothing, this can. Kubernetes is asked
     * whether the person may, and decides again when the ticket is used
     */
    public async check(target: Target, session: Session, kind: TicketKind): Promise<KubeTarget> {
        const path: string = String(target.path)
        const stream: KubeStream = kind === 'download' ? kubeDownload(path) : kubeChannel(path)
        this.slotsOf(stream).check(session)
        const {namespace, name, resource} = stream.resource
        //Since v1.35 Kubernetes wants the right to create a terminal, although it is a GET
        const verb: string = stream.kind === 'log' ? 'get' : 'create'
        const {status} = await this.api.as(personOf(session.identity)).json<{ status: { allowed: boolean } }>({
            method: 'POST',
            url: '/apis/authorization.k8s.io/v1/selfsubjectaccessreviews',
            body: {
                apiVersion: 'authorization.k8s.io/v1',
                kind: 'SelfSubjectAccessReview',
                spec: {resourceAttributes: {verb: verb, resource: resource, subresource: stream.kind, namespace: namespace, name: name}}
            },
            signal: session.signal
        })
        if (!status.allowed) throw new GatewayException('E_KUBE_DENIED', 'Kubernetes does not let this person {verb} {resource} in {namespace}', {verb: verb, resource: `${resource}/${stream.kind}`, namespace: namespace})
        return {type: 'kube', path: stream.url}
    }

    /**
     * Tie the connection of a browser that came with a ticket to one of Kubernetes
     */
    public async channel({target, session}: Ticket<KubeTarget>, request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
        socket.on('error', (): unknown => socket.destroy())
        const stream: KubeStream = kubeChannel(target.path)
        let release: (() => void) | undefined
        try {
            const offered: string[] = (request.headers['sec-websocket-protocol'] ?? '').split(',').map((name: string): string => name.trim())
            const protocols: string[] = PROTOCOLS[stream.kind].filter((name: string): boolean => offered.includes(name))
            if (!protocols.length) throw new GatewayException('E_KUBE_QUERY', 'The browser speaks none of the protocols of Kubernetes', {name: 'protocol'})
            release = this.slotsOf(stream).take(session)
            socket.on('close', release)
            const upgraded: KubeUpgrade | IncomingMessage = await this.api.as(personOf(session.identity)).upgrade({
                url: stream.url,
                headers: {
                    'Sec-WebSocket-Version': '13',
                    'Sec-WebSocket-Key': request.headers['sec-websocket-key'],
                    'Sec-WebSocket-Protocol': protocols.join(', ')
                },
                signal: endingWith(session, socket)
            })
            if (!('head' in upgraded)) return await this.refuseChannel(socket, upgraded)
            await this.tie(stream, session, socket, head, upgraded)
        } catch (error) {
            release?.()
            if (socket.destroyed || session.signal.aborted) return void socket.destroy()
            const status: KubeStatus = statusOfError(tellable(error, this.log))
            answerUpgrade(socket, status.code, JSON.stringify(status))
        }
    }

    /**
     * Give the log of a container as a file
     */
    public async download({target, session}: Ticket<KubeTarget>, request: IncomingMessage, response: ServerResponse): Promise<void> {
        let release: (() => void) | undefined
        try {
            const stream: KubeStream = kubeDownload(target.path)
            release = this.logs.take(session)
            request.setTimeout(STALLED, (): unknown => response.destroy())
            const answer: IncomingMessage = await this.api.as(personOf(session.identity)).send({
                url: stream.url,
                headers: {'Accept-Encoding': request.headers['accept-encoding'] as string | undefined},
                signal: endingWith(session, response)
            })
            if (answer.statusCode === 401) {
                answer.destroy()
                throw await this.api.refusal()
            }
            const container: string | null = stream.query.get('container')
            //The names of pods and containers have letters, digits, dots and dashes only; what passed the rules of a path
            //could still have more
            const name: string = `${stream.resource.name}${container ? `-${container}` : ''}`.replace(/[^\w.-]/g, '_')
            await passOn(answer, response, answer.statusCode === 200 ? {'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${name}.log"`} : {})
        } catch (error) {
            if (response.headersSent || response.destroyed || session.signal.aborted) return void response.destroy()
            refuse(response, tellable(error, this.log))
        } finally {
            release?.()
        }
    }

    protected slotsOf({kind}: KubeStream): Slots {
        return kind === 'log' ? this.logs : this.terminals
    }

    protected async refuseChannel(socket: Duplex, answer: IncomingMessage): Promise<void> {
        const status = await readStatus(answer)
        if (status.code === 401) throw await this.api.refusal()
        answerUpgrade(socket, status.code, JSON.stringify(status))
    }

    protected async tie(stream: KubeStream, session: Session, socket: Duplex, head: Buffer, upgraded: KubeUpgrade): Promise<void> {
        const {socket: upstream, headers} = upgraded
        const destroyBoth = (): void => {
            socket.destroy()
            upstream.destroy()
        }
        //First of all: an error that nobody listens to would end the supervisor, and the virtual machines with it
        upstream.on('error', destroyBoth)
        socket.on('error', destroyBoth)
        if (stream.kind !== 'log') await this.remember(stream, session, socket, upstream)
        if (socket.destroyed || upstream.destroyed || session.signal.aborted) return destroyBoth()
        this.#open.add(socket)
        const end = (): void => destroyBoth()
        session.signal.addEventListener('abort', end)
        socket.on('close', (): void => {
            this.#open.delete(socket)
            session.signal.removeEventListener('abort', end)
            destroyBoth()
        })
        upstream.on('close', destroyBoth)
        for (const side of [socket, upstream]) side.on('end', (): unknown => setTimeout(destroyBoth, CLOSING).unref())
        ;(socket as Socket).setKeepAlive?.(true, KEEP_ALIVE)
        ;(socket as Socket).setNoDelay?.(true)
        const answer: string[] = ['upgrade', 'connection', 'sec-websocket-accept', 'sec-websocket-protocol']
            .filter((name: string): boolean => headers[name] !== undefined)
            .map((name: string): string => `${name}: ${String(headers[name])}\r\n`)
        socket.write(`HTTP/1.1 101 Switching Protocols\r\n${answer.join('')}\r\n`)
        if (upgraded.head.length) socket.write(upgraded.head)
        if (head.length) upstream.write(head)
        if (stream.kind !== 'log') socket.on('data', (chunk: Buffer): void => {
            //A message, not the answer to a ping, which the browser gives by itself
            if ([1, 2].includes(chunk[0] & 0x0f)) session.touch()
        })
        socket.pipe(upstream)
        upstream.pipe(socket)
    }

    /**
     * Write down that a terminal was opened, before anything can be typed, and when it was closed
     */
    protected async remember({path, query}: KubeStream, session: Session, socket: Duplex, upstream: Duplex): Promise<void> {
        const opened: number = Date.now()
        const container: string | null = query.get('container')
        const params: Record<string, string> = container ? {container: container} : {}
        await this.audit.confirm({session: session, action: 'kube.exec.open', target: path, result: 101, params: params}).catch((error: Error): never => {
            upstream.destroy()
            complain(this.log, 'The audit log cannot be written, so a terminal is not opened: %s', error.message)
            throw new GatewayException('E_AUDIT', 'The audit log cannot be written')
        })
        const closed = (): void => this.audit.record({session: session, action: 'kube.exec.close', target: path, result: 101, params: {...params, seconds: Math.round((Date.now() - opened) / 1000)}})
        if (socket.destroyed) closed()
        else socket.once('close', closed)
    }
}

/**
 * Answer a request for a WebSocket with an error. A page cannot read it, the tools of a developer can
 */
function answerUpgrade(socket: Duplex, code: number, body: string): void {
    if (socket.destroyed || !socket.writable) return void socket.destroy()
    socket.end(`HTTP/1.1 ${code} Refused\r\nContent-Type: application/json\r\nX-Content-Type-Options: nosniff\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`)
}
