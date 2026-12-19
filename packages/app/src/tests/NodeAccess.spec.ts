import {after, afterEach, before, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {Component, Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {execFileSync, spawn} from 'node:child_process'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync} from 'node:fs'
import type {AddressInfo} from 'node:net'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {Readable} from 'node:stream'
import {setTimeout as sleep} from 'node:timers/promises'
import ssh2, {type Connection, type ServerChannel} from 'ssh2'
import {ClusterSpec} from '../components/ClusterSpec.js'
import {type AccessTarget, NodeAccess, type NodeOutput} from '../components/NodeAccess.js'

/**
 * The access to nodes that are on this machine
 */
class LocalNodeAccess extends NodeAccess {
    public changes: Partial<AccessTarget> = {}

    public reading(name: string, command: string, signal: AbortSignal): Promise<NodeOutput> {
        return this.read(name, command, signal)
    }

    protected target(name: string): AccessTarget {
        return {...super.target(name), addresses: [{host: '127.0.0.1', port: this.port}], ...this.changes}
    }
}

class FakeRegistry extends Component {
    public get(name: string): object {
        return {name: name, vm: {slot: 1}}
    }
}

describe('NodeAccess', {timeout: 60000}, (): void => {
    const connections: Set<Connection> = new Set()
    let connectionCount: number = 0
    let running: number = 0
    let mostRunning: number = 0
    let server: InstanceType<typeof ssh2.Server>
    let directory: string
    let container: Container
    let guest: LocalNodeAccess

    class FakeSecrets extends Component {
        public get privateKeyFile(): string {
            return `${directory}/id_ed25519`
        }
    }

    /**
     * Make a key as the supervisor does. The generator of ssh2 sometimes makes one that ssh2 cannot read
     */
    function newKey(name: string): Buffer {
        const file: string = `${directory}/${name}`
        for (const former of [file, `${file}.pub`]) rmSync(former, {force: true})
        execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', file])
        return readFileSync(file)
    }

    /**
     * An SSH server that runs the commands on this machine
     */
    async function listen(port: number = 0): Promise<number> {
        server = new ssh2.Server({hostKeys: [newKey('host_key')]}, (client: Connection): void => {
            connections.add(client)
            client.on('error', (): void => undefined).on('close', (): unknown => connections.delete(client))
            client.on('authentication', (context): void => context.method === 'publickey' && context.username === 'ubuntu' ? context.accept() : context.reject(['publickey']))
            client.on('ready', (): void => {
                connectionCount++
                client.on('session', (accept): void => void accept().on('exec', (acceptExec, _reject, {command}): void => {
                    const channel: ServerChannel = acceptExec()
                    //A group of its own: where the shell starts the command as a process beside it, ending the shell alone
                    //leaves the command running, and the tests never end
                    const child = spawn('sh', ['-c', command], {detached: true})
                    mostRunning = Math.max(mostRunning, ++running)
                    channel.on('error', (): void => undefined).pipe(child.stdin.on('error', (): void => undefined))
                    //No faster than it is read
                    child.stdout.pipe(channel, {end: false})
                    channel.on('close', (): unknown => child.exitCode === null && child.signalCode === null && process.kill(-child.pid!))
                    child.stderr.on('data', (data: Buffer): unknown => channel.stderr.write(data))
                    child.on('close', (code: number | null): void => {
                        running--
                        channel.exit(code ?? 1)
                        channel.end()
                    })
                }))
            })
        })
        return new Promise((resolve: (port: number) => void): unknown => server.listen(port, '127.0.0.1', (): void => resolve((server.address() as AddressInfo).port)))
    }

    const close = (): Promise<void> => new Promise((resolve: () => void): void => {
        server.close((): void => resolve())
        for (const connection of connections) connection.end()
    })

    before((): void => {
        directory = mkdtempSync(path.join(tmpdir(), 'k3n-'))
        newKey('id_ed25519')
    })

    after((): void => rmSync(directory, {recursive: true}))

    beforeEach(async (): Promise<void> => {
        connectionCount = 0
        rmSync(`${directory}/nodes`, {recursive: true, force: true})
        mkdirSync(`${directory}/nodes/node1`, {recursive: true})
        container = new Container()
        await container.registerNamed('log', Logger, {level: 'silent'})
        await container.registerNamed('spec', ClusterSpec, {storage: directory})
        await container.registerNamed('secrets', FakeSecrets)
        await container.registerNamed('registry', FakeRegistry)
        guest = await container.set(LocalNodeAccess, {port: await listen()})
    })

    afterEach(async (): Promise<void> => {
        await container.destroy()
        await close()
    })

    it('returns the output of a command, on one connection', async (): Promise<void> => {
        assert.strictEqual(await guest.run('node1', 'printf hello'), 'hello')
        assert.strictEqual(await guest.run('node1', 'cat', {input: 'through the standard input'}), 'through the standard input')
        assert.strictEqual(connectionCount, 1)
    })

    it('sends a stream larger than the windows of the protocol', async (): Promise<void> => {
        const block: Buffer = Buffer.alloc(1024 * 1024, 'x')
        assert.strictEqual((await guest.run('node1', 'wc -c', {input: Readable.from(Array(20).fill(block))})).trim(), String(20 * 1024 * 1024))
    })

    it('runs no more commands at once than an SSH server accepts', async (): Promise<void> => {
        mostRunning = 0
        const results: string[] = await Promise.all(Array.from({length: 30}, (_: unknown, index: number): Promise<string> => guest.run('node1', `sleep 0.1; printf ${index}`)))
        assert.deepStrictEqual(results.map(Number), Array.from({length: 30}, (_: unknown, index: number): number => index))
        assert.ok(mostRunning > 1 && mostRunning <= 9, String(mostRunning))
    })

    it('fails with what the command wrote to its error output, or its exit status', async (): Promise<void> => {
        await assert.rejects(guest.run('node1', 'echo details >&2; exit 3'), /node1: .* failed: details$/)
        await assert.rejects(guest.run('node1', 'exit 3'), /exit status 3/)
    })

    it('ends with the signal and the timeout', async (): Promise<void> => {
        const controller: AbortController = new AbortController()
        setTimeout((): void => controller.abort(), 100)
        await assert.rejects(guest.run('node1', 'sleep 3', {signal: controller.signal}), {name: 'AbortError'})
        await assert.rejects(guest.run('node1', 'sleep 3', {timeout: 100}), /not ended after 0.1 s/)
    })

    it('says how much of a stream was sent, and gives up when nothing moves', async (): Promise<void> => {
        const seen: number[] = []
        await guest.run('node1', 'cat >/dev/null', {input: Readable.from([Buffer.alloc(10), Buffer.alloc(20)]), progress: (done: number): void => void seen.push(done), timeout: 5000})
        assert.deepStrictEqual(seen, [10, 30])
        //Longer than the limit in all, but never standing still
        const slow = async function* (): AsyncGenerator<Buffer> {
            for (let part: number = 0; part < 5; part++) {
                await sleep(100)
                yield Buffer.from('x')
            }
        }
        assert.strictEqual(await guest.run('node1', 'cat', {input: Readable.from(slow()), timeout: 300}), 'xxxxx')
        const stuck: Readable = new Readable({read: (): void => undefined})
        await assert.rejects(guest.run('node1', 'cat', {input: stuck, timeout: 200}), /nothing moved for 0.2 s/)
    })

    it('gives the output of a command as a stream, and says whether that was all', async (): Promise<void> => {
        const signal: AbortSignal = new AbortController().signal
        const all = async ({output, ended}: NodeOutput): Promise<number> => {
            let size: number = 0
            for await (const part of output) size += (part as Buffer).length
            await ended
            return size
        }
        assert.strictEqual(await all(await guest.reading('node1', 'head -c 20000000 /dev/zero', signal)), 20000000)
        await assert.rejects(all(await guest.reading('node1', 'head -c 1000 /dev/zero; echo no space left >&2; exit 2', signal)), /no space left/)
    })

    it('ends a stream that nobody reads any more, and leaves room for other commands', async (): Promise<void> => {
        for (let i: number = 0; i < 12; i++) {
            const stop: AbortController = new AbortController()
            const {output, ended} = await guest.reading('node1', 'cat /dev/zero', stop.signal)
            //Its windows are full by then
            await new Promise((resolve: (value: unknown) => void): unknown => output.once('data', resolve))
            output.pause()
            await sleep(30)
            stop.abort(new Error('enough'))
            await assert.rejects(ended, /enough/)
        }
        assert.strictEqual(await guest.run('node1', 'echo still here', {timeout: 5000}), 'still here\n')
    })

    it('tries the addresses of a node in order', async (): Promise<void> => {
        guest.changes = {addresses: [{host: '127.0.0.1', port: 1}, {host: '127.0.0.1', port: (server.address() as AddressInfo).port}]}
        assert.strictEqual(await guest.run('node1', 'echo second'), 'second\n')
    })

    it('does not connect to a machine elsewhere whose host key was not confirmed', async (): Promise<void> => {
        guest.changes = {trust: 'confirmed'}
        await assert.rejects(guest.run('node1', 'true'), {errno: 'E_HOST_KEY_CHANGED'})
        assert.strictEqual(connectionCount, 0)
    })

    it('reports a lost connection, then connects again', async (): Promise<void> => {
        const command: Promise<string> = guest.run('node1', 'sleep 3')
        const lost: Promise<void> = assert.rejects(command, /the connection was lost/)
        while (running === 0) await sleep(20)
        connections.forEach((connection: Connection): unknown => connection.end())
        await lost
        assert.strictEqual(await guest.run('node1', 'echo back'), 'back\n')
    })

    it('refuses a node that shows another host key than before, until it is reset', async (): Promise<void> => {
        await guest.run('node1', 'true')
        const port: number = (server.address() as AddressInfo).port
        await close()
        await listen(port)
        //The time to notice that the former connection is gone
        await sleep(100)
        await assert.rejects(guest.run('node1', 'true'), {errno: 'E_HOST_KEY_CHANGED'})
        await assert.rejects(guest.waitUntilReachable('node1', new AbortController().signal), {errno: 'E_HOST_KEY_CHANGED'})
        rmSync(`${directory}/nodes/node1/ssh_host_key`)
        assert.strictEqual(await guest.run('node1', 'echo reset'), 'reset\n')
        assert.ok(existsSync(`${directory}/nodes/node1/ssh_host_key`))
    })

    it('waits for a node that is starting', async (): Promise<void> => {
        const port: number = (server.address() as AddressInfo).port
        await close()
        setTimeout((): unknown => listen(port), 1000)
        await guest.waitUntilReachable('node1', new AbortController().signal)
        assert.strictEqual(await guest.run('node1', 'echo up'), 'up\n')
    })
})
