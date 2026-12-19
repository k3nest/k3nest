import assert from 'node:assert'
import {type ChildProcess, fork} from 'node:child_process'
import {once} from 'node:events'
import {chmodSync, existsSync, readFileSync, rmSync} from 'node:fs'
import {setTimeout as sleep} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import type {Role} from 'shared'
import type {UserView} from 'shared/access'
import type {KubeLocation} from '../../config/gateway.js'
import {Browser, PASSWORD} from './Browser.js'
import {newStorage, UI} from './UI.js'

const PROGRAM: string = fileURLToPath(import.meta.url)

interface StartOptions {
    /**
     * Set in its environment. Unlike a new k3nest it speaks HTTPS, as most of what can go wrong at the door is there; UI_TLS: 'off'
     * is the default of k3nest
     */
    env?: Record<string, string>
    /**
     * A new one by default
     */
    storage?: string
    port?: number
    /**
     * Changes to the options of the components
     */
    components?: Record<string, object>
    /**
     * How far its clock is off, in milliseconds
     */
    clock?: number
    kube?: KubeLocation
}

type Call = { id: number, name: string, member: string, args: unknown[] }

type Reply = { id: number, value?: any, error?: string }

/**
 * The supervisor without a cluster, in a process of its own
 */
export class SupervisorProcess {
    #calls: number = 0

    /**
     * What it wrote to its log
     */
    public output: string = ''

    public port: number = 0

    public controlPort: number = 0

    protected constructor(protected readonly child: ChildProcess, public readonly storage: string, protected readonly secure: boolean) {
        for (const stream of [child.stdout!, child.stderr!]) stream.on('data', (data: Buffer): void => void (this.output += data.toString()))
    }

    public static async start({env = {}, storage = newStorage(), port = 0, components = {}, clock = 0, kube}: StartOptions = {}): Promise<SupervisorProcess> {
        const child: ChildProcess = fork(PROGRAM, [JSON.stringify({storage: storage, port: port, components: components, clock: clock, kube: kube})], {env: {...process.env, UI_TLS: 'self', ...env}, stdio: ['ignore', 'pipe', 'pipe', 'ipc']})
        const supervisor: SupervisorProcess = new SupervisorProcess(child, storage, env.UI_TLS !== 'off')
        const [ready] = await Promise.race([once(child, 'message'), once(child, 'exit').then(([code]): never => {
            throw new Error(`It ended with ${code}:\n${supervisor.output}`)
        })]) as [{ port: number, controlPort: number }]
        Object.assign(supervisor, ready)
        return supervisor
    }

    /**
     * Wait until it has written something to its log. That comes by another way than the answers, and may be later than them
     */
    public async said(what: RegExp): Promise<void> {
        for (const deadline: number = Date.now() + 5000; !what.test(this.output) && Date.now() < deadline;) await sleep(20)
        assert.match(this.output, what)
    }

    public browser(secure: boolean = this.secure, host?: string): Browser {
        return new Browser(this.port, secure, host)
    }

    /**
     * Call a method of a component, or of the process, or read a property
     * @param name
     * @param member
     * @param args
     */
    public async call(name: string, member: string, ...args: unknown[]): Promise<any> {
        const id: number = ++this.#calls
        this.child.send({id: id, name: name, member: member, args: args} satisfies Call)
        for (; ;) {
            const [reply] = await once(this.child, 'message') as [Reply]
            if (reply.id !== id) continue
            if (reply.error !== undefined) throw new Error(reply.error)
            return reply.value
        }
    }

    /**
     * Send a message to the control channel, as the k3nest command does
     * @param message
     */
    public async control(message: object): Promise<any> {
        const response: Response = await fetch(`http://127.0.0.1:${this.controlPort}/`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json', Authorization: `Bearer ${readFileSync(`${this.storage}/run/control.token`, 'utf8')}`},
            body: JSON.stringify(message)
        })
        return response.json()
    }

    /**
     * The secret of a new one-time link
     */
    public async link(): Promise<string> {
        return (await this.control({cmd: 'admin.link'})).payload.url.split('#')[1]
    }

    /**
     * A browser of an administrator, called alice
     */
    public async administrator(): Promise<Browser> {
        return this.person('alice', 'administrator')
    }

    /**
     * Give somebody another role
     */
    public async setRole(username: string, role: Role): Promise<void> {
        const users: UserView[] = await this.call('accounts', 'users')
        await this.call('accounts', 'setAccess', users.find(({name}: UserView): boolean => name === username)!.id, {role: role, namespaces: []})
    }

    /**
     * A browser of somebody with a role, signed in with the password
     * @param username
     * @param role
     */
    public async person(username: string, role: Role): Promise<Browser> {
        await this.call('accounts', 'create', username, PASSWORD, role, {mustChangePassword: false})
        const browser: Browser = this.browser()
        const {status, text} = await browser.enter('/api/session', {username: username, password: PASSWORD})
        if (status !== 200) throw new Error(text)
        return browser
    }

    /**
     * @param keep whether the storage is used again
     */
    public async stop(keep: boolean = false): Promise<void> {
        if (this.child.exitCode === null && this.child.signalCode === null) {
            this.child.kill('SIGTERM')
            await once(this.child, 'exit')
        }
        if (keep || !existsSync(this.storage)) return
        chmodSync(this.storage, 0o700)
        rmSync(this.storage, {recursive: true, force: true})
    }
}

if (process.argv[1] === PROGRAM) {
    const {storage, port, components, clock, kube} = JSON.parse(process.argv[2])
    const now: () => number = Date.now
    if (clock) Date.now = (): number => now() + clock
    const controlPort: number = await freePort()
    const ui: UI = await UI.launch({storage: storage, port: port, controlPort: controlPort, ...(kube ? {kube: kube} : {})}, components)
    //The tests were stopped
    process.on('disconnect', (): never => process.exit(1))
    process.on('message', (call: Call): void => {
        void (async (): Promise<void> => {
            const reply: Reply = {id: call.id}
            try {
                const component: any = call.name === 'process' ? process : await ui.object(call.name)
                reply.value = typeof component[call.member] === 'function' ? await component[call.member](...call.args) : component[call.member]
            } catch (error) {
                reply.error = (error as Error).message
            }
            process.send!(reply)
        })()
    })
    process.send!({port: ui.port, controlPort: controlPort})
}

/**
 * A free port below those that a system gives out by itself, from 32768 on in Linux: one of those may be given out again
 * before the supervisor listens on it, even to the UI of the same supervisor (seen)
 */
async function freePort(): Promise<number> {
    const {createServer} = await import('node:net')
    for (; ;) {
        const port: number = 20000 + Math.floor(Math.random() * 12000)
        const server = createServer().listen(port, '127.0.0.1')
        if (!await once(server, 'listening').then((): boolean => true, (): boolean => false)) continue
        server.close()
        await once(server, 'close')
        return port
    }
}
