import {after, afterEach, before, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {Component, Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {execFileSync} from 'node:child_process'
import {appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {createServer, type Server} from 'node:http'
import type {AddressInfo} from 'node:net'
import {tmpdir} from 'node:os'
import {setTimeout as sleep} from 'node:timers/promises'
import {CLOSE_SESSION_ENDED} from 'shared/access'
import ssh2, {type Connection, type ServerChannel} from 'ssh2'
import {WebSocket} from 'ws'
import {type AccessTarget, NodeAccess} from '../components/NodeAccess.js'
import {Tickets} from '../components/Tickets.js'
import {ExternalMachineException, NodeUnknownException} from '../exceptions/RefusedException.js'
import {NodeTerminals} from '../web/NodeTerminals.js'
import type {Session, Target} from '../web/types.js'

type Told = { output: string, status: { status: string, reason?: string, details?: { causes: { message: string }[] } } | undefined, code: number | undefined }

describe('NodeTerminals', {timeout: 60000}, (): void => {
    const connections: Set<Connection> = new Set()
    const browsers: Set<WebSocket> = new Set()
    const audited: { action: string, target?: string, params?: object }[] = []
    let port: number = 0
    let shells: number = 0
    let sent: number = 0
    let auditFails: boolean = false
    let stopped: boolean = false
    let directory: string
    let container: Container
    let guest: InstanceType<typeof ssh2.Server>
    let door: Server
    let tickets: Tickets
    let ending: AbortController
    let touched: number = 0

    class LocalAccess extends NodeAccess {
        protected target(name: string): AccessTarget {
            return {...super.target(name), addresses: [{host: '127.0.0.1', port: port}]}
        }
    }

    class FakeRegistry extends Component {
        public get(name: string): object {
            if (name === 'lan-box') return {name: name, kind: 'external', external: {host: '127.0.0.1', port: port}}
            if (name !== 'node1') throw new NodeUnknownException('There is no node {name}', {name: name})
            return {name: name, kind: 'vm', vm: {slot: 1}}
        }

        public vm(name: string): object {
            if (name === 'lan-box') throw new ExternalMachineException('{node} is not a virtual machine', {node: name})
            return this.get(name)
        }
    }

    class FakeMachines extends Component {
        public isRunning(): boolean {
            return !stopped
        }
    }

    class FakeSpec extends Component {
        public nodeAddress(): string {
            return '127.0.0.1'
        }

        public nodeDirectory(name: string): string {
            return `${directory}/${name}`
        }

        public serialLog(name: string): string {
            return `${directory}/${name}.serial.log`
        }
    }

    class FakeSecrets extends Component {
        public get privateKeyFile(): string {
            return `${directory}/id`
        }
    }

    class FakeAudit extends Component {
        public record(entry: { action: string }): void {
            audited.push(entry)
        }

        public async confirm(entry: { action: string }): Promise<void> {
            if (auditFails) throw new Error('the disk is full')
            audited.push(entry)
        }
    }

    const session = (role: string = 'administrator'): Session => ({
        id: 's1',
        identity: {id: `id-${role}`, name: role, role: role},
        signal: ending.signal,
        fresh: true,
        may: (): boolean => true,
        requireFresh: (): void => undefined,
        touch: (): void => void touched++
    }) as unknown as Session

    /**
     * A guest whose shell knows a few words
     */
    function serve(channel: ServerChannel, size: { cols: number, rows: number }): void {
        shells++
        channel.on('close', (): void => void shells--).on('error', (): void => undefined)
        channel.write('$ ')
        const flood = (): void => {
            while (!channel.destroyed) {
                sent += 32768
                if (!channel.write(Buffer.alloc(32768, 120))) return void channel.once('drain', flood)
            }
        }
        channel.on('data', (data: Buffer): void => {
            const line: string = data.toString()
            if (line === 'size\r') channel.write(`${size.cols}x${size.rows}\r\n`)
            else if (line === 'exit 3\r') {
                channel.exit(3)
                channel.end()
            } else if (line === 'exit\r') {
                channel.exit(0)
                channel.end()
            } else if (line === 'flood\r') flood()
            else channel.write(line)
        })
    }

    async function browse(type: string, {size = {Width: 100, Height: 30}, as = session()}: { size?: object, as?: Session } = {}): Promise<{ socket: WebSocket, told: Told, type: (text: string) => void, until: (what: (told: Told) => boolean) => Promise<void> }> {
        const {ticket} = await tickets.issue(as, 'channel', {type: type, node: 'node1'})
        const redeemed = tickets.redeem(ticket, 'channel', as)!
        door.removeAllListeners('upgrade')
        door.on('upgrade', (request, socket, head): void => {
            socket.on('error', (): void => undefined)
            void tickets.handler(type).channel!(redeemed, request, socket, head)
        })
        const socket: WebSocket = new WebSocket(`ws://127.0.0.1:${(door.address() as AddressInfo).port}`, ['v5.channel.k8s.io', 'v4.channel.k8s.io'])
        browsers.add(socket)
        const told: Told = {output: '', status: undefined, code: undefined}
        socket.on('message', (data: Buffer): void => {
            if (data[0] === 1) told.output += data.subarray(1).toString()
            if (data[0] === 3) told.status = JSON.parse(data.subarray(1).toString())
        })
        socket.on('close', (code: number): void => void (told.code = code)).on('error', (): void => undefined)
        socket.on('open', (): void => socket.send(Buffer.concat([Buffer.from([4]), Buffer.from(JSON.stringify(size))])))
        const until = async (what: (told: Told) => boolean): Promise<void> => {
            for (const late: number = Date.now() + 15000; !what(told);) {
                if (Date.now() > late) assert.fail(`It did not happen: ${JSON.stringify({...told, output: told.output.slice(-200)})}`)
                await sleep(10)
            }
        }
        return {socket: socket, told: told, type: (text: string): void => socket.send(Buffer.concat([Buffer.from([0]), Buffer.from(text)])), until: until}
    }

    before(async (): Promise<void> => {
        directory = mkdtempSync(`${tmpdir()}/k3nest-terminals-`)
        mkdirSync(`${directory}/node1`)
        for (const name of ['id', 'host']) execFileSync('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-f', `${directory}/${name}`])
        guest = new ssh2.Server({hostKeys: [readFileSync(`${directory}/host`)]}, (client: Connection): void => {
            connections.add(client)
            client.on('error', (): void => undefined).on('close', (): unknown => connections.delete(client))
            client.on('authentication', (context): void => context.method === 'publickey' ? context.accept() : context.reject(['publickey']))
            client.on('session', (accept): void => {
                const size: { cols: number, rows: number } = {cols: 0, rows: 0}
                accept().on('pty', (acceptPty, _reject, {cols, rows}): void => {
                    Object.assign(size, {cols: cols, rows: rows})
                    acceptPty?.()
                }).on('window-change', (acceptChange, _reject, {cols, rows}): void => {
                    Object.assign(size, {cols: cols, rows: rows})
                    acceptChange?.()
                }).on('shell', (acceptShell): void => serve(acceptShell(), size))
            })
        })
        await new Promise<void>((resolve: () => void): unknown => guest.listen(0, '127.0.0.1', resolve))
        port = (guest.address() as AddressInfo).port
        door = createServer()
        await new Promise<void>((resolve: () => void): unknown => door.listen(0, '127.0.0.1', resolve))
    })

    beforeEach(async (): Promise<void> => {
        ending = new AbortController()
        container = new Container()
        await container.registerNamed('log', Logger)
        for (const [name, component] of Object.entries({spec: FakeSpec, registry: FakeRegistry, machines: FakeMachines, secrets: FakeSecrets, audit: FakeAudit, tickets: Tickets, nodeAccess: LocalAccess})) await container.registerNamed(name, component as typeof Component)
        await container.set(NodeTerminals, {})
        tickets = await container.get<Tickets>('tickets')
    })

    afterEach(async (): Promise<void> => {
        for (const browser of browsers) browser.terminate()
        browsers.clear()
        await container.destroy()
        for (const client of connections) client.end()
        audited.length = sent = touched = 0
        auditFails = stopped = false
    })

    after((): void => {
        guest.close()
        door.close()
        rmSync(directory, {recursive: true, force: true})
    })

    it('gives a shell of the size of the page, which follows it, and stands in the audit log', async (): Promise<void> => {
        const {told, type, until, socket} = await browse('nodeShell')
        await until(({output}): boolean => output.includes('$ '))
        type('size\r')
        await until(({output}): boolean => output.includes('100x30'))
        socket.send(Buffer.concat([Buffer.from([4]), Buffer.from('{"Width":44,"Height":12}')]))
        for (const nonsense of ['{"Width":-1,"Height":5}', 'null', 'x', '{"Width":1e9,"Height":1}']) socket.send(Buffer.concat([Buffer.from([4]), Buffer.from(nonsense)]))
        type('size\r')
        await until(({output}): boolean => output.includes('44x12'))
        assert.strictEqual(touched, 2)
        type('exit 3\r')
        await until(({code}): boolean => code !== undefined)
        assert.strictEqual(told.status?.details?.causes[0].message, '3')
        assert.deepStrictEqual(audited.map(({action, target}): unknown => [action, target]), [['node.shell.open', 'node1'], ['node.shell.close', 'node1']])
        //Nothing typed or printed stands there
        assert.ok(!JSON.stringify(audited.map(({action, params}): unknown => [action, params])).includes('size'))
    })

    it('leaves no shell behind when the browser or the session goes', async (): Promise<void> => {
        for (const end of ['browser', 'session']) {
            const {told, until, socket} = await browse('nodeShell')
            await until(({output}): boolean => output.includes('$ '))
            assert.strictEqual(shells, 1)
            if (end === 'browser') socket.terminate()
            else ending.abort('signedOut')
            for (const late: number = Date.now() + 5000; (shells || connections.size) && Date.now() < late;) await sleep(10)
            assert.deepStrictEqual([shells, connections.size], [0, 0], end)
            if (end === 'session') assert.strictEqual(told.code, CLOSE_SESSION_ENDED)
        }
    })

    it('keeps a node waiting that prints faster than the browser reads', async (): Promise<void> => {
        const {type, until, socket} = await browse('nodeShell')
        await until(({output}): boolean => output.includes('$ '))
        socket.pause()
        type('flood\r')
        let before: number = -1
        for (const late: number = Date.now() + 15000; before !== sent && Date.now() < late;) {
            before = sent
            await sleep(700)
        }
        assert.strictEqual(sent, before, 'The node still writes')
        assert.ok(sent < 64 * 1024 * 1024, String(sent))
        socket.resume()
        await until((): boolean => sent > before)
    })

    it('opens nothing that cannot stand in the audit log, and nothing in a machine that is off', async (): Promise<void> => {
        auditFails = true
        const {told, until} = await browse('nodeShell')
        await until(({code}): boolean => code !== undefined)
        assert.strictEqual(told.status?.reason, 'E_AUDIT')
        assert.ok(!told.output.includes('$ '))
        stopped = true
        const ask = (type: string, node: string): Promise<unknown> => tickets.issue(session(), 'channel', {type: type, node: node} as Target)
        await assert.rejects(ask('nodeShell', 'node1'), {errno: 'E_STOPPED'})
        //A machine of somebody is not ours to run: a shell is tried, and it has no serial line
        await ask('nodeShell', 'lan-box')
        await assert.rejects(ask('nodeLog', 'lan-box'), {errno: 'E_EXTERNAL'})
        for (const type of ['nodeShell', 'nodeLog']) for (const node of ['node9', '../../etc/passwd', '']) await assert.rejects(ask(type, node), {errno: 'E_NODE_UNKNOWN'})
    })

    it('says that a node cannot be reached', async (): Promise<void> => {
        const right: number = port
        port = 1
        const {told, until} = await browse('nodeShell')
        await until(({code}): boolean => code !== undefined)
        port = right
        assert.strictEqual(told.status?.reason, 'E_UNREACHABLE')
        assert.strictEqual(audited.length, 0)
    })

    it('shows the end of the serial log, then what comes, and begins anew with the machine', async (): Promise<void> => {
        const file: string = `${directory}/node1.serial.log`
        writeFileSync(file, `first line\r\n${'y'.repeat(98)}\r\n`.repeat(4000))
        const {told, until, type, socket} = await browse('nodeLog')
        await until(({output}): boolean => output.length > 200000)
        assert.ok(told.output.length <= 256 * 1024)
        assert.match(told.output, /^(first line|y{98})\r\n/)
        appendFileSync(file, 'login: ')
        await until(({output}): boolean => output.endsWith('login: '))
        //It is there to read: what is typed goes nowhere
        type('root\r')
        writeFileSync(file, 'booting\r\n')
        await until(({output}): boolean => output.endsWith('\x1bcbooting\r\n'))
        rmSync(file)
        await sleep(700)
        writeFileSync(file, 'again\r\n')
        await until(({output}): boolean => output.includes('again'))
        assert.strictEqual(socket.readyState, WebSocket.OPEN)
        assert.strictEqual(audited.length, 0)
    })

    it('has a limit for each person', async (): Promise<void> => {
        const open = await Promise.all(Array.from({length: 4}, async (_, i: number): Promise<unknown> => sleep(i * 150).then(async (): Promise<unknown> => {
            const {until} = await browse('nodeShell')
            return until(({output}): boolean => output.includes('$ '))
        })))
        assert.strictEqual(open.length, 4)
        await assert.rejects(tickets.issue(session(), 'channel', {type: 'nodeShell', node: 'node1'}), {errno: 'E_LIMIT'})
    })
})

