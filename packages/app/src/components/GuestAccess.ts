import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {readFile, writeFile} from 'node:fs/promises'
import type {Readable} from 'node:stream'
import {setTimeout as sleep} from 'node:timers/promises'
import ssh2, {type Client, type ClientChannel} from 'ssh2'
import {CommandFailedException} from '../exceptions/CommandFailedException.js'
import {HostKeyChangedException} from '../exceptions/HostKeyChangedException.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {Secrets} from './Secrets.js'

const RETRY_INTERVAL: number = 2000

const REPORT_INTERVAL: number = 120000

/**
 * How many commands run in a node at the same time. The SSH server refuses more than 10 on a connection, and one is left to
 * spare; the others wait. The installation of each agent holds one in the server
 */
const SESSIONS: number = 9

export interface GuestCommandOptions {
    /**
     * Given to the standard input of the command: where the secrets and the files go
     */
    input?: string | Readable
    signal?: AbortSignal
    /**
     * In milliseconds
     */
    timeout?: number
}

/**
 * Runs commands in the nodes, over SSH, as the user ubuntu, who can use sudo. A connection is kept for each node. The host
 * key a node shows the first time is kept with its disk, and it must show the same one from then on
 */
export class GuestAccess extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('secrets')
    protected readonly secrets: Secrets

    @Configurable(DTO.Number().port())
    protected readonly port: number = 22

    readonly #connections: Map<number, Promise<Client>> = new Map()

    readonly #sessions: Map<number, number> = new Map()

    protected async destroy(): Promise<void> {
        for (const connection of this.#connections.values()) connection.then((client: Client): unknown => client.end(), (): void => undefined)
    }

    /**
     * Wait until a node accepts connections. A node that is starting does not for a while
     * @param index
     * @param signal
     * @param timeout how long to wait, in milliseconds; for ever by default
     */
    public async waitUntilReachable(index: number, signal: AbortSignal, timeout: number = Infinity): Promise<void> {
        const deadline: number = Date.now() + timeout
        for (let reported: number = Date.now(); ;) {
            signal.throwIfAborted()
            try {
                await this.connect(index)
                return
            } catch (error) {
                if (error instanceof HostKeyChangedException) throw error
                if (Date.now() >= deadline) throw new Error(`the node cannot be reached: ${(error as Error).message}`)
                if (Date.now() - reported > REPORT_INTERVAL) {
                    this.log.warn('%s cannot be reached yet: %s', this.spec.nodeName(index), (error as Error).message)
                    reported = Date.now()
                }
            }
            await sleep(RETRY_INTERVAL, undefined, {signal: signal})
        }
    }

    /**
     * Close the connection to a node that is being replaced
     * @param index
     */
    public disconnect(index: number): void {
        this.#connections.get(index)?.then((client: Client): unknown => client.end(), (): void => undefined)
        this.#connections.delete(index)
    }

    /**
     * Run a shell command in a node and return its output
     * @param index
     * @param command it appears in the error: never put a secret in it
     * @param options
     */
    public async run(index: number, command: string, options: GuestCommandOptions = {}): Promise<string> {
        const running = (): number => this.#sessions.get(index) ?? 0
        while (running() >= SESSIONS) await sleep(100, undefined, {signal: options.signal})
        this.#sessions.set(index, running() + 1)
        try {
            return await this.execute(index, command, options)
        } finally {
            this.#sessions.set(index, running() - 1)
        }
    }

    protected async execute(index: number, command: string, options: GuestCommandOptions): Promise<string> {
        const {input, signal, timeout} = options
        signal?.throwIfAborted()
        const client: Client = await this.connect(index)
        const ended: AbortSignal = AbortSignal.any([...(signal ? [signal] : []), ...(timeout ? [AbortSignal.timeout(timeout)] : [])])
        return new Promise((resolve: (output: string) => void, reject: (error: Error) => void): void => {
            const fail = (reason: string): void => {
                const failure: CommandFailedException = new CommandFailedException('{node}: {command} failed: {reason}', {
                    node: this.spec.nodeName(index),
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
                    else fail(`not ended after ${timeout! / 1000} s`)
                }
                ended.addEventListener('abort', abort, {once: true})
                if (ended.aborted) return abort()
                channel.setEncoding('utf8').on('data', (data: string): void => void (output += data))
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
                if (typeof input === 'object') input.on('error', (reason: Error): void => {
                    channel.close()
                    fail(reason.message)
                }).pipe(channel)
                else channel.end(input ?? '')
            })
        })
    }

    protected address(index: number): string {
        return this.spec.nodeAddress(index)
    }

    /**
     * The connection to a node, opened when there is none
     * @param index
     */
    protected connect(index: number): Promise<Client> {
        const current: Promise<Client> | undefined = this.#connections.get(index)
        if (current) return current
        const forget = (): void => {
            if (this.#connections.get(index) === connection) this.#connections.delete(index)
        }
        const connection: Promise<Client> = this.open(index, forget)
        this.#connections.set(index, connection)
        connection.catch(forget)
        return connection
    }

    protected async open(index: number, onClose: () => void): Promise<Client> {
        //Next to the disk: resetting a node by deleting its directory forgets its key too
        const keyFile: string = `${this.spec.nodeDirectory(index)}/ssh_host_key`
        const expected: string = (await readFile(keyFile, 'utf8').catch((): string => '')).trim()
        const privateKey: Buffer = await readFile(this.secrets.privateKeyFile)
        let shown: string = ''
        const client: Client = new ssh2.Client()
        await new Promise<void>((resolve: () => void, reject: (error: Error) => void): void => {
            client.on('ready', (): void => resolve())
            //After the connection is made, a loss is noticed by the commands running, and by the next one
            client.on('error', (error: Error): void => reject(expected && shown && shown !== expected
                ? new HostKeyChangedException('{node} shows another SSH host key than before: refused. If its disk was replaced on purpose, delete {file}', {
                    node: this.spec.nodeName(index),
                    file: keyFile
                })
                : error))
            //The other side hung up: nothing more can be run on it, though it is not closed yet
            client.on('end', onClose)
            client.on('close', (): void => {
                onClose()
                reject(new Error('the connection was closed'))
            })
            client.connect({
                host: this.address(index),
                port: this.port,
                username: 'ubuntu',
                privateKey: privateKey,
                //A guest on TCG takes seconds to agree on the keys
                readyTimeout: 20000,
                //A guest that hangs is noticed after 30 seconds
                keepaliveInterval: 10000,
                keepaliveCountMax: 3,
                algorithms: {serverHostKey: ['ssh-ed25519']},
                hostVerifier: (key: Buffer): boolean => {
                    shown = key.toString('base64')
                    return !expected || shown === expected
                }
            })
        })
        if (!expected) await writeFile(keyFile, `${shown}\n`)
        return client
    }
}
