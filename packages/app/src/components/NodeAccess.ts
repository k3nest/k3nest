import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {readFile, writeFile} from 'node:fs/promises'
import {PassThrough, type Readable} from 'node:stream'
import {setTimeout as sleep} from 'node:timers/promises'
import ssh2, {type Client, type ClientChannel, type ServerHostKeyAlgorithm} from 'ssh2'
import {CommandFailedException} from '../exceptions/CommandFailedException.js'
import {HostKeyChangedException} from '../exceptions/HostKeyChangedException.js'
import {StepException} from '../exceptions/StepException.js'
import {EXTERNAL_USER, fingerprintOf, HOST_KEY_ALGORITHMS, keyAlgorithmOf, type HostKey} from '../lib/external.js'
import {asRoot, isExternal, type NodeRecord} from '../lib/nodes.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {NodeRegistry} from './NodeRegistry.js'
import type {Secrets} from './Secrets.js'

const RETRY_INTERVAL: number = 2000

const REPORT_INTERVAL: number = 120000

/**
 * How many commands run in a node at the same time. The SSH server refuses more than 10 on a connection, and one is left to
 * spare; the others wait. The installation of each agent holds one in the server
 */
const SESSIONS: number = 9

/**
 * How much a command may print, in characters. What a node sends is not trusted: without a limit it could fill the memory of
 * the process that owns all the virtual machines
 */
const OUTPUT_LIMIT: number = 4 * 1024 * 1024

export interface NodeCommandOptions {
    /**
     * Given to the standard input of the command: where the secrets and the files go
     */
    input?: string | Readable
    /**
     * Called with the number of bytes of the input given so far
     */
    progress?: (done: number) => void
    signal?: AbortSignal
    /**
     * How long the command may take, in milliseconds. With a stream as its input: how long nothing may move, and how long
     * it may take after the end of the stream
     */
    timeout?: number
}

/**
 * A machine that is entered once, with what the person gave
 */
export interface OnceTarget {
    host: string
    port: number
    /**
     * The host key that was confirmed, in base64
     */
    hostKey: string
    username: string
    password?: string
    privateKey?: string
    passphrase?: string
}

export interface OnceSession {
    /**
     * Run a command. Its words appear in an error: never put a secret in it, give it as input
     */
    run(command: string, options?: NodeCommandOptions): Promise<string>

    close(): void
}

/**
 * What a command in a node writes
 */
export interface NodeOutput {
    output: Readable
    /**
     * Settles when the command has ended: what it wrote is only all there is when it ended well
     */
    ended: Promise<void>
}

/**
 * How a node is entered
 */
export interface AccessTarget {
    /**
     * Tried in this order
     */
    addresses: { host: string, port: number }[]
    username: string
    privateKeyFile: string
    /**
     * Where the host key of the node is kept
     */
    hostKeyFile: string
    /**
     * first use: the key shown the first time is kept, which is right for a virtual machine on our bridge. confirmed: the key
     * must be there before the first connection
     */
    trust: 'first use' | 'confirmed'
    hostKeyAlgorithms: ServerHostKeyAlgorithm[]
}

/**
 * Runs commands in the nodes, over SSH, as a user who can use sudo. A connection is kept for each node. The host key a node
 * shows must be the same each time
 */
export class NodeAccess extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('secrets')
    protected readonly secrets: Secrets

    @Inject('registry')
    protected readonly registry: NodeRegistry

    @Configurable(DTO.Number().port())
    protected readonly port: number = 22

    readonly #connections: Map<string, Promise<Client>> = new Map()

    readonly #sessions: Map<string, number> = new Map()

    /**
     * The connections of the terminals, each with one shell, by the name of the node
     */
    readonly #shells: Map<string, Set<Client>> = new Map()

    protected async destroy(): Promise<void> {
        for (const connection of this.#connections.values()) connection.then((client: Client): unknown => client.end(), (): void => undefined)
        for (const clients of this.#shells.values()) for (const client of clients) client.end()
    }

    /**
     * How a node is entered
     * @param name
     */
    protected target(name: string): AccessTarget {
        const node: NodeRecord = this.registry.get(name)
        if (isExternal(node)) return {
            //Directly first, which needs nothing on the machine to work; its address in the network stays when the other changes
            addresses: [{host: node.external.host, port: node.external.port}, ...node.external.tailnet ? [{host: node.external.tailnet.address, port: 22}] : []],
            username: EXTERNAL_USER,
            privateKeyFile: `${this.spec.nodeDirectory(name)}/ssh_key`,
            hostKeyFile: `${this.spec.nodeDirectory(name)}/ssh_host_key`,
            trust: 'confirmed',
            hostKeyAlgorithms: HOST_KEY_ALGORITHMS
        }
        return {
            addresses: [{host: this.spec.nodeAddress(node.vm.slot), port: this.port}],
            username: 'ubuntu',
            privateKeyFile: this.secrets.privateKeyFile,
            //Next to the disk: it goes away with it
            hostKeyFile: `${this.spec.nodeDirectory(name)}/ssh_host_key`,
            trust: 'first use',
            hostKeyAlgorithms: ['ssh-ed25519']
        }
    }

    /**
     * Wait until a node accepts connections. A node that is starting does not for a while
     * @param name
     * @param signal
     * @param timeout how long to wait, in milliseconds; for ever by default
     */
    public async waitUntilReachable(name: string, signal: AbortSignal, timeout: number = Infinity): Promise<void> {
        const deadline: number = Date.now() + timeout
        for (let reported: number = Date.now(); ;) {
            signal.throwIfAborted()
            try {
                await this.connect(name)
                return
            } catch (error) {
                if (error instanceof HostKeyChangedException) throw error
                if (Date.now() >= deadline) throw new StepException('E_UNREACHABLE', 'the node cannot be reached: {reason}', {reason: (error as Error).message})
                if (Date.now() - reported > REPORT_INTERVAL) {
                    this.log.warn('%s cannot be reached yet: %s', name, (error as Error).message)
                    reported = Date.now()
                }
            }
            await sleep(RETRY_INTERVAL, undefined, {signal: signal})
        }
    }

    /**
     * Open a shell with a terminal in a node. It has a connection of its own: those of the commands are limited, and the
     * installation of a node must never wait for somebody who left a terminal open
     * @param name
     * @param size
     * @param signal ends it, also while it is opened
     * @returns its input and output. What it prints is read only as fast as the caller reads
     */
    public async shell(name: string, size: () => { cols: number, rows: number }, signal: AbortSignal): Promise<ClientChannel> {
        signal.throwIfAborted()
        const clients: Set<Client> = this.#shells.get(name) ?? new Set()
        this.#shells.set(name, clients)
        const client: Client = await this.open(name, (): void => undefined)
        const end = (): void => void client.end()
        client.on('close', (): void => {
            signal.removeEventListener('abort', end)
            clients.delete(client)
            if (!clients.size && this.#shells.get(name) === clients) this.#shells.delete(name)
        })
        clients.add(client)
        signal.addEventListener('abort', end, {once: true})
        try {
            signal.throwIfAborted()
            return await new Promise((resolve: (channel: ClientChannel) => void, reject: (error: Error) => void): void => {
                client.once('close', (): void => reject(new Error('the connection was closed')))
                client.shell({term: 'xterm-256color', width: 0, height: 0, ...size()}, (error: Error | undefined, channel: ClientChannel): void => {
                    if (error) return reject(error)
                    channel.on('error', (): void => undefined)
                    //The connection is there for this shell alone
                    channel.on('close', end)
                    resolve(channel)
                })
            })
        } catch (error) {
            client.end()
            throw error
        }
    }

    /**
     * The host key a machine shows, before anything is sent to it: no password, no key. The person compares it with what the
     * machine says of itself before anything else is done
     * @param host
     * @param port
     * @param signal
     */
    public async introduce(host: string, port: number, signal: AbortSignal): Promise<HostKey> {
        signal.throwIfAborted()
        return new Promise((resolve: (key: HostKey) => void, reject: (error: Error) => void): void => {
            const client: Client = new ssh2.Client()
            let shown: Buffer | undefined
            const end = (): void => void client.end()
            signal.addEventListener('abort', end, {once: true})
            const done = (error?: Error): void => {
                signal.removeEventListener('abort', end)
                if (shown) return resolve({algorithm: keyAlgorithmOf(shown), key: shown.toString('base64'), fingerprint: fingerprintOf(shown)})
                reject(signal.aborted ? signal.reason as Error : new StepException('E_UNREACHABLE', '{host}:{port} cannot be reached: {reason}', {host: host, port: port, reason: error?.message ?? 'the connection was closed'}))
            }
            client.on('error', (error: Error): void => done(error))
            client.on('close', (): void => done())
            client.connect({
                host: host,
                port: port,
                //Nobody: the connection ends at the host key, before any user is named to the server
                username: 'k3nest-introduction',
                readyTimeout: 20000,
                algorithms: {serverHostKey: HOST_KEY_ALGORITHMS},
                hostVerifier: (key: Buffer): boolean => {
                    shown = Buffer.from(key)
                    return false
                }
            })
        })
    }

    /**
     * A connection with a password or a key that the person gave, to a machine whose host key the person confirmed. It is
     * used once and closed: the password is not kept
     * @param target
     * @param signal
     */
    public async visit(target: OnceTarget, signal: AbortSignal): Promise<OnceSession> {
        signal.throwIfAborted()
        const client: Client = new ssh2.Client()
        await new Promise<void>((resolve: () => void, reject: (error: Error) => void): void => {
            let shown: string = ''
            client.on('ready', (): void => resolve())
            client.on('error', (error: Error): void => reject(shown && shown !== target.hostKey
                ? new HostKeyChangedException('{host} shows another SSH host key than the one that was confirmed', {host: target.host})
                : (error as Error & { level?: string }).level === 'client-authentication'
                    ? new StepException('E_LOGIN_REFUSED', '{host} refuses {user} with these credentials', {host: target.host, user: target.username})
                    : new StepException('E_UNREACHABLE', '{host}:{port} cannot be reached: {reason}', {host: target.host, port: target.port, reason: error.message})))
            client.on('close', (): void => reject(new StepException('E_UNREACHABLE', '{host}:{port} closed the connection', {host: target.host, port: target.port})))
            client.connect({
                host: target.host,
                port: target.port,
                username: target.username,
                ...target.password === undefined ? {} : {password: target.password},
                ...target.privateKey === undefined ? {} : {privateKey: target.privateKey, ...target.passphrase ? {passphrase: target.passphrase} : {}},
                //Nothing else: no keyboard questions, no agent
                tryKeyboard: false,
                readyTimeout: 20000,
                keepaliveInterval: 10000,
                keepaliveCountMax: 3,
                algorithms: {serverHostKey: HOST_KEY_ALGORITHMS},
                hostVerifier: (key: Buffer): boolean => {
                    shown = key.toString('base64')
                    return shown === target.hostKey
                }
            })
        })
        const end = (): void => void client.end()
        signal.addEventListener('abort', end, {once: true})
        return {
            run: (command: string, options: NodeCommandOptions = {}): Promise<string> => this.executeOn(client, target.host, command, {signal: signal, ...options}),
            close: (): void => {
                signal.removeEventListener('abort', end)
                client.end()
            }
        }
    }

    /**
     * Close the connections to a node
     * @param name
     */
    public disconnect(name: string): void {
        for (const client of this.#shells.get(name) ?? []) client.end()
        this.#connections.get(name)?.then((client: Client): unknown => client.end(), (): void => undefined)
        this.#connections.delete(name)
    }

    /**
     * Run a shell command in a node and return its output
     * @param name
     * @param command it appears in the error: never put a secret in it
     * @param options
     */
    public async run(name: string, command: string, options: NodeCommandOptions = {}): Promise<string> {
        const running = (): number => this.#sessions.get(name) ?? 0
        while (running() >= SESSIONS) await sleep(100, undefined, {signal: options.signal})
        this.#sessions.set(name, running() + 1)
        try {
            return await this.execute(name, command, options)
        } finally {
            this.#sessions.set(name, running() - 1)
        }
    }

    /**
     * Run shell lines in a node as root, up to the first that fails. They must not contain single quotes
     * @param name
     * @param lines
     * @param options
     */
    public async runAsRoot(name: string, lines: string[], options: NodeCommandOptions = {}): Promise<string> {
        return this.run(name, asRoot(lines), options)
    }

    /**
     * Run a command as root whose output is too much to be held: it comes as a stream, no faster than it is read
     * @param name
     * @param lines as of runAsRoot
     * @param signal
     */
    public async readAsRoot(name: string, lines: string[], signal: AbortSignal): Promise<NodeOutput> {
        return this.read(name, asRoot(lines), signal)
    }

    protected async read(name: string, command: string, signal: AbortSignal): Promise<NodeOutput> {
        const running = (): number => this.#sessions.get(name) ?? 0
        while (running() >= SESSIONS) await sleep(100, undefined, {signal: signal})
        this.#sessions.set(name, running() + 1)
        const leave = (): void => void this.#sessions.set(name, running() - 1)
        try {
            const client: Client = await this.connect(name)
            return await new Promise<NodeOutput>((resolve: (output: NodeOutput) => void, reject: (error: Error) => void): void => {
                const failed = (reason: string): CommandFailedException => {
                    const failure: CommandFailedException = new CommandFailedException('{node}: {command} failed: {reason}', {node: name, command: command, reason: reason})
                    failure.reason = reason
                    return failure
                }
                client.exec(command, (error: Error | undefined, channel: ClientChannel): void => {
                    if (error) return reject(failed(error.message))
                    let errors: string = ''
                    let status: number | string | undefined
                    const output: PassThrough = new PassThrough()
                    let giveUp: (reason: unknown) => void = (): void => undefined
                    //What nobody reads any more would keep the channel from ever saying that it is closed
                    const abort = (): void => {
                        channel.unpipe(output)
                        channel.resume()
                        channel.close()
                        output.destroy()
                        giveUp(signal.reason)
                    }
                    signal.addEventListener('abort', abort, {once: true})
                    channel.stderr.setEncoding('utf8').on('data', (data: string): void => void (errors = (errors + data).slice(-4000)))
                    channel.on('exit', (code: number | null, signalName?: string): void => void (status = code ?? signalName))
                    channel.on('error', (): void => undefined)
                    const ended: Promise<void> = new Promise<void>((done: () => void, fail: (reason: unknown) => void): void => {
                        giveUp = fail
                        channel.on('close', (): void => {
                            signal.removeEventListener('abort', abort)
                            leave()
                            if (status === 0) done()
                            else fail(failed(status === undefined ? 'the connection was lost' : errors.trim() || `exit status ${status}`))
                        })
                    })
                    //Whoever reads may have given up before
                    ended.catch((): void => undefined)
                    channel.end()
                    if (signal.aborted) abort()
                    resolve({output: channel.pipe(output), ended: ended})
                })
            })
        } catch (error) {
            leave()
            throw error
        }
    }

    protected async execute(name: string, command: string, options: NodeCommandOptions): Promise<string> {
        options.signal?.throwIfAborted()
        return this.executeOn(await this.connect(name), name, command, options)
    }

    /**
     * Run a command on a connection that is open
     * @param client
     * @param name what the error calls the machine
     * @param command
     * @param options
     */
    protected executeOn(client: Client, name: string, command: string, options: NodeCommandOptions): Promise<string> {
        const {input, signal, timeout, progress} = options
        const late: AbortController = new AbortController()
        const limit: NodeJS.Timeout | undefined = timeout ? setTimeout((): void => late.abort(), timeout) : undefined
        const ended: AbortSignal = AbortSignal.any([...(signal ? [signal] : []), late.signal])
        return new Promise((resolve: (output: string) => void, reject: (error: Error) => void): void => {
            const fail = (reason: string): void => {
                const failure: CommandFailedException = new CommandFailedException('{node}: {command} failed: {reason}', {
                    node: name,
                    command: command,
                    reason: reason
                })
                failure.reason = reason
                reject(failure)
            }
            client.exec(command, (error: Error | undefined, channel: ClientChannel): void => {
                if (error) return fail(error.message)
                let output: string = ''
                let errors: string = ''
                let status: number | string | undefined
                const abort = (): void => {
                    if (typeof input === 'object') input.destroy()
                    channel.close()
                    if (signal?.aborted) reject(signal.reason)
                    else fail(`${typeof input === 'object' ? 'nothing moved for' : 'not ended after'} ${timeout! / 1000} s`)
                }
                ended.addEventListener('abort', abort, {once: true})
                if (ended.aborted) return abort()
                channel.setEncoding('utf8').on('data', (data: string): void => {
                    if (output.length + data.length <= OUTPUT_LIMIT) return void (output += data)
                    channel.close()
                    fail('it printed more than it may')
                })
                channel.stderr.setEncoding('utf8').on('data', (data: string): void => void (errors = (errors + data).slice(-4000)))
                channel.on('exit', (code: number | null, signalName?: string): void => void (status = code ?? signalName))
                //Writing to a command that has ended already: its exit status tells the rest
                channel.on('error', (): void => undefined)
                channel.on('close', (): void => {
                    ended.removeEventListener('abort', abort)
                    if (typeof input === 'object') input.destroy()
                    if (status === 0) return resolve(output)
                    fail(status === undefined ? 'the connection was lost' : errors.trim() || `exit status ${status}`)
                })
                if (typeof input !== 'object') return void channel.end(input ?? '')
                let done: number = 0
                input.on('error', (reason: Error): void => {
                    channel.close()
                    fail(reason.message)
                }).on('data', (data: Buffer): void => {
                    limit?.refresh()
                    progress?.(done += data.length)
                }).pipe(channel)
            })
        }).finally((): void => clearTimeout(limit))
    }

    /**
     * The connection to a node, opened when there is none
     * @param name
     */
    protected connect(name: string): Promise<Client> {
        const current: Promise<Client> | undefined = this.#connections.get(name)
        if (current) return current
        const forget = (): void => {
            if (this.#connections.get(name) === connection) this.#connections.delete(name)
        }
        const connection: Promise<Client> = this.open(name, forget)
        this.#connections.set(name, connection)
        connection.catch(forget)
        return connection
    }

    protected async open(name: string, onClose: () => void): Promise<Client> {
        const target: AccessTarget = this.target(name)
        let failure: unknown
        for (const {host, port} of target.addresses) {
            try {
                return await this.openAt(name, target, host, port, onClose)
            } catch (error) {
                if (error instanceof HostKeyChangedException) throw error
                failure ??= error
            }
        }
        throw failure
    }

    protected async openAt(name: string, target: AccessTarget, host: string, port: number, onClose: () => void): Promise<Client> {
        const expected: string = (await readFile(target.hostKeyFile, 'utf8').catch((): string => '')).trim()
        if (!expected && target.trust === 'confirmed') throw new HostKeyChangedException('The SSH host key of {node} was not confirmed', {node: name})
        const privateKey: Buffer = await readFile(target.privateKeyFile)
        let shown: string = ''
        const client: Client = new ssh2.Client()
        await new Promise<void>((resolve: () => void, reject: (error: Error) => void): void => {
            client.on('ready', (): void => resolve())
            //After the connection is made, a loss is noticed by the commands running, and by the next one
            client.on('error', (error: Error): void => reject(expected && shown && shown !== expected
                ? new HostKeyChangedException('{node} shows another SSH host key than before: refused. If its disk was replaced on purpose, delete {file}', {
                    node: name,
                    file: target.hostKeyFile
                })
                : error))
            //The other side hung up: nothing more can be run on it, though it is not closed yet
            client.on('end', onClose)
            client.on('close', (): void => {
                onClose()
                reject(new Error('the connection was closed'))
            })
            client.connect({
                host: host,
                port: port,
                username: target.username,
                privateKey: privateKey,
                //A guest on TCG takes seconds to agree on the keys
                readyTimeout: 20000,
                //A guest that hangs is noticed after 30 seconds
                keepaliveInterval: 10000,
                keepaliveCountMax: 3,
                algorithms: {serverHostKey: target.hostKeyAlgorithms},
                hostVerifier: (key: Buffer): boolean => {
                    shown = key.toString('base64')
                    return !expected || shown === expected
                }
            })
        })
        if (!expected) await writeFile(target.hostKeyFile, `${shown}\n`)
        return client
    }
}
