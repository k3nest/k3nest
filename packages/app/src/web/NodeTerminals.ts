import {Component, type ILogger} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import type {IncomingMessage} from 'node:http'
import {type FileHandle, open} from 'node:fs/promises'
import type {Duplex} from 'node:stream'
import type {ClientChannel} from 'ssh2'
import {CLOSE_SESSION_ENDED} from 'shared/access'
import {type RawData, WebSocket, WebSocketServer} from 'ws'
import type {Audit, AuditEvent} from '../components/Audit.js'
import type {ClusterSpec} from '../components/ClusterSpec.js'
import type {Machines} from '../components/Machines.js'
import type {NodeAccess} from '../components/NodeAccess.js'
import type {NodeRegistry} from '../components/NodeRegistry.js'
import type {Tickets} from '../components/Tickets.js'
import {GatewayException} from '../exceptions/GatewayException.js'
import {RefusedException} from '../exceptions/RefusedException.js'
import {complain} from '../lib/complain.js'
import {endingWith} from './ending.js'
import {Slots} from './Slots.js'
import type {Session, Target, Ticket} from './types.js'

/**
 * A node, as it stands in the registry
 */
interface NodeTarget extends Target {
    readonly node: string
}

/**
 * The machine is switched off: nothing can be opened in it
 */
export class MachineStoppedException extends RefusedException {
    public errno: string = 'E_STOPPED'
}

/**
 * The first byte of each message says which stream it is of, as in the terminals of Kubernetes: the pages have one terminal
 * for both
 */
const STREAMS: { input: number, output: number, status: number, size: number } = {input: 0, output: 1, status: 3, size: 4}

const PROTOCOLS: readonly string[] = ['v5.channel.k8s.io', 'v4.channel.k8s.io']

/**
 * How much may wait to be read by a browser, in bytes. Above high, the node is kept waiting; below low, it goes on
 */
const WAITING: { high: number, low: number } = {high: 1024 * 1024, low: 256 * 1024}

/**
 * The longest message of a browser: a text that is pasted comes as one
 */
const LONGEST: number = 1024 * 1024

const PING: number = 20000

/**
 * How many pings may stay without an answer
 */
const SILENT: number = 3

/**
 * How much of the end of a log is sent first, and how much of it is read at a time, in bytes
 */
const PIECE: number = 256 * 1024

/**
 * How often is looked whether a log has grown, in milliseconds
 */
const LOOK: number = 500

/**
 * The screen is empty again: the machine was started anew, and so was its log
 */
const CLEAR: Buffer = Buffer.from('\x1bc')

/**
 * The WebSocket of one terminal
 */
class Wire {
    /**
     * As the browser has told it last. It does so before the node has answered
     */
    public size: { cols: number, rows: number } = {cols: 80, rows: 24}

    public onInput: (data: Buffer) => void = (): void => undefined

    public onSize: () => void = (): void => undefined

    readonly #timer: NodeJS.Timeout

    #drained: (() => void) | undefined

    #silent: number = 0

    constructor(protected readonly socket: WebSocket, protected readonly session: Session, log: ILogger) {
        socket.on('message', (data: RawData): void => this.receive(data as Buffer))
        socket.on('pong', (): void => void (this.#silent = 0))
        socket.on('error', (error: Error): void => log.debug('Terminal of a node: %s', error.message))
        this.#timer = setInterval((): void => {
            if (++this.#silent > SILENT) return socket.terminate()
            socket.ping()
        }, PING)
        const end = (): void => socket.close(CLOSE_SESSION_ENDED, 'The session has ended')
        session.signal.addEventListener('abort', end, {once: true})
        socket.on('close', (): void => {
            session.signal.removeEventListener('abort', end)
            clearInterval(this.#timer)
            this.#drained?.()
        })
        if (session.signal.aborted) end()
    }

    public get closed(): boolean {
        return this.socket.readyState !== WebSocket.OPEN
    }

    /**
     * Send what the node has written
     * @param data
     * @returns resolves once there is room for more, or the browser is gone; undefined when there is room at once
     */
    public write(data: Buffer): Promise<void> | undefined {
        if (this.closed) return undefined
        this.socket.send(Buffer.concat([Buffer.from([STREAMS.output]), data]), {binary: true}, (): void => {
            if (this.socket.bufferedAmount > WAITING.low) return
            this.#drained?.()
            this.#drained = undefined
        })
        if (this.socket.bufferedAmount <= WAITING.high) return undefined
        return new Promise((resolve: () => void): void => void (this.#drained = resolve))
    }

    /**
     * Say how it ended, in the words of Kubernetes, and hang up
     */
    public finish(status: object): void {
        if (this.closed) return
        this.socket.send(Buffer.concat([Buffer.from([STREAMS.status]), Buffer.from(JSON.stringify(status))]), {binary: true})
        this.close()
    }

    public close(): void {
        this.socket.close(1000)
        setTimeout((): void => this.socket.terminate(), 2000).unref()
    }

    /**
     * Keep the browser waiting while the node does not read
     */
    public hold(until: Promise<void>): void {
        this.socket.pause()
        void until.then((): void => this.socket.resume())
    }

    protected receive(data: Buffer): void {
        const rest: Buffer = data.subarray(1)
        if (data[0] === STREAMS.input) {
            this.session.touch()
            this.onInput(rest)
        } else if (data[0] === STREAMS.size) {
            let size: { Width?: unknown, Height?: unknown }
            try {
                size = JSON.parse(rest.toString('utf8')) ?? {}
            } catch {
                return
            }
            const [cols, rows] = [size.Width, size.Height].map(Number)
            if (![cols, rows].every((value: number): boolean => Number.isInteger(value) && value > 0 && value < 2000)) return
            this.size = {cols: cols, rows: rows}
            this.onSize()
        }
    }
}

/**
 * The terminals of the nodes: a shell in one, over SSH, and what it writes to its serial line. Both go on without Kubernetes:
 * this is where one looks when it does not
 */
export class NodeTerminals extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('tickets')
    protected readonly tickets: Tickets

    @Inject('registry')
    protected readonly registry: NodeRegistry

    @Inject('machines')
    protected readonly machines: Machines

    @Inject('nodeAccess')
    protected readonly access: NodeAccess

    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('audit')
    protected readonly audit: Audit

    protected readonly shells: Slots = new Slots('terminals', {person: 4, all: 12, reserved: 0})

    protected readonly logs: Slots = new Slots('logs', {person: 8, all: 40, reserved: 10})

    readonly #server: WebSocketServer = new WebSocketServer({
        noServer: true,
        maxPayload: LONGEST,
        perMessageDeflate: false,
        handleProtocols: (offered: Set<string>): string | false => PROTOCOLS.find((name: string): boolean => offered.has(name)) ?? false
    })

    readonly #open: Set<WebSocket> = new Set()

    protected async init(): Promise<void> {
        this.tickets.accept<NodeTarget>('nodeShell', {
            permission: 'nodes.console',
            check: ({node}: Target, session: Session): NodeTarget => {
                const {name, kind} = this.registry.get(String(node))
                //Whether a machine of somebody runs shows when it is entered
                if (kind === 'vm' && !this.machines.isRunning(name)) throw new MachineStoppedException('{node} is not running', {node: name})
                this.shells.check(session)
                return {type: 'nodeShell', node: name}
            },
            channel: (ticket: Ticket<NodeTarget>, request: IncomingMessage, socket: Duplex, head: Buffer): void => this.accept(ticket, this.shells, request, socket, head, (wire: Wire, signal: AbortSignal): Promise<void> => this.shell(ticket, wire, signal))
        })
        this.tickets.accept<NodeTarget>('nodeLog', {
            permission: 'nodes.logs',
            check: ({node}: Target, session: Session): NodeTarget => {
                //Only a virtual machine has a serial line here
                const {name} = this.registry.vm(String(node))
                this.logs.check(session)
                return {type: 'nodeLog', node: name}
            },
            channel: (ticket: Ticket<NodeTarget>, request: IncomingMessage, socket: Duplex, head: Buffer): void => this.accept(ticket, this.logs, request, socket, head, (wire: Wire, signal: AbortSignal): Promise<void> => this.follow(ticket, wire, signal))
        })
    }

    protected async destroy(): Promise<void> {
        for (const socket of this.#open) socket.terminate()
    }

    /**
     * Answer the browser, and serve it until one of them hangs up
     */
    protected accept({target, session}: Ticket<NodeTarget>, slots: Slots, request: IncomingMessage, socket: Duplex, head: Buffer, serve: (wire: Wire, signal: AbortSignal) => Promise<void>): void {
        const release: () => void = slots.take(session)
        socket.on('close', release)
        const signal: AbortSignal = endingWith(session, socket)
        this.#server.handleUpgrade(request, socket, head, (client: WebSocket): void => {
            this.#open.add(client)
            client.on('close', (): void => void this.#open.delete(client))
            const wire: Wire = new Wire(client, session, this.log)
            serve(wire, signal).catch((error: Error): void => {
                if (signal.aborted) return
                this.log.warn('The terminal of %s: %s', target.node, error.message)
                wire.finish({status: 'Failure', reason: error instanceof GatewayException ? error.errno : 'E_UNREACHABLE', message: error.message})
            })
        })
    }

    /**
     * A shell in a node, as the user who can use sudo. Nothing can be typed before it stands in the audit log
     */
    protected async shell({target: {node}, session}: Ticket<NodeTarget>, wire: Wire, signal: AbortSignal): Promise<void> {
        const channel: ClientChannel = await this.access.shell(node, (): { cols: number, rows: number } => wire.size, signal)
        const opened: number = Date.now()
        const entry = (action: string): AuditEvent => ({session: session, action: action, target: node, result: 'done'})
        try {
            await this.audit.confirm(entry('node.shell.open'))
        } catch (error) {
            channel.close()
            complain(this.log, 'The audit log cannot be written, so a terminal is not opened: %s', (error as Error).message)
            throw new GatewayException('E_AUDIT', 'The audit log cannot be written')
        }
        let code: number | undefined
        channel.on('exit', (status: number | null): void => void (code = status ?? undefined))
        channel.on('close', (): void => {
            this.audit.record({...entry('node.shell.close'), params: {seconds: Math.round((Date.now() - opened) / 1000)}})
            //Without a code the connection broke: the machine was switched off, or hangs
            if (code === undefined) return wire.close()
            wire.finish(code ? {status: 'Failure', reason: 'NonZeroExitCode', message: `exit code ${code}`, details: {causes: [{reason: 'ExitCode', message: String(code)}]}} : {status: 'Success'})
        })
        if (signal.aborted || wire.closed) return void channel.close()
        wire.onSize = (): void => void channel.setWindow(wire.size.rows, wire.size.cols, 0, 0)
        wire.onSize()
        wire.onInput = (data: Buffer): void => {
            if (!channel.writable || channel.write(data)) return
            wire.hold(new Promise((resolve: () => void): void => {
                channel.once('drain', resolve)
                channel.once('close', resolve)
            }))
        }
        channel.on('data', (data: Buffer): void => {
            const full: Promise<void> | undefined = wire.write(data)
            if (!full) return
            //The node waits until the browser has read: nothing is kept for one that does not
            channel.pause()
            void full.then((): unknown => channel.resume())
        })
        //It is there, though it may not have written anything yet
        void wire.write(Buffer.alloc(0))
    }

    /**
     * The log of the serial line: the end of it, and then what is written to it. It is read as fast as the browser reads
     */
    protected async follow({target: {node}}: Ticket<NodeTarget>, wire: Wire, signal: AbortSignal): Promise<void> {
        const path: string = this.spec.serialLog(node)
        let at: number | undefined
        await wire.write(Buffer.alloc(0))
        while (!signal.aborted && !wire.closed) {
            //Opened each time: the file of a machine that is made anew is another one
            const file: FileHandle | undefined = await open(path, 'r').catch((): undefined => undefined)
            let more: boolean = false
            if (file) {
                try {
                    const {size} = await file.stat()
                    const first: boolean = at === undefined
                    if (at !== undefined && size < at) {
                        at = 0
                        await wire.write(CLEAR)
                    }
                    at ??= Math.max(0, size - PIECE)
                    const {buffer, bytesRead} = await file.read(Buffer.alloc(Math.min(PIECE, size - at)), 0, Math.min(PIECE, size - at), at)
                    //A line that was cut off is left out
                    const from: number = first && at > 0 ? buffer.indexOf(0x0a) + 1 : 0
                    at += bytesRead
                    more = at < size
                    if (bytesRead > from) await wire.write(buffer.subarray(from, bytesRead))
                } finally {
                    await file.close()
                }
            }
            if (!more) await new Promise((resolve: (value: unknown) => void): void => {
                const timer: NodeJS.Timeout = setTimeout(stop, LOOK)
                function stop(): void {
                    clearTimeout(timer)
                    signal.removeEventListener('abort', stop)
                    resolve(undefined)
                }
                signal.addEventListener('abort', stop)
            })
        }
    }
}
