import {afterEach, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {Component, Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {Inject} from 'lakutata/decorator/di'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import type {Readable} from 'node:stream'
import {text} from 'node:stream/consumers'
import {ClusterSpec} from '../components/ClusterSpec.js'
import type {GuestCommandOptions} from '../components/GuestAccess.js'
import type {K3sRelease} from '../components/K3sReleases.js'
import {Provisioner} from '../components/Provisioner.js'

const TOKEN: string = 'the-cluster-token'

type Step = 'inspect' | 'check' | 'send' | 'forget' | 'configure' | 'install' | 'ready' | 'sync'

/**
 * Nodes that remember what they were told
 */
class FakeGuests extends Component {
    public readonly steps: string[] = []

    public readonly commands: string[] = []

    public readonly configurations: Map<number, string> = new Map()

    /**
     * What "k3s --version" prints in the nodes that are installed
     */
    public readonly installed: Map<number, string> = new Map()

    /**
     * The steps that fail: "2:install"
     */
    public readonly broken: Set<string> = new Set()

    public async waitUntilReachable(): Promise<void> {
    }

    public async run(index: number, command: string, options: GuestCommandOptions): Promise<string> {
        const step: Step = command.includes('k3s --version') ? 'inspect'
            : command.includes('INSTALL_K3S_EXEC') ? 'install'
                    : command.includes('kubectl delete') ? 'forget'
                        : command.includes('kubectl wait') ? 'ready'
                            : command === 'sync' ? 'sync'
                                : command.includes('config.yaml') ? 'configure'
                                    : command.includes('cat >') ? 'send' : 'check'
        this.commands.push(command)
        const input: string = typeof options.input === 'object' ? await text(options.input as Readable) : options.input ?? ''
        await new Promise((resolve: (value: unknown) => void): unknown => setTimeout(resolve, 5))
        this.steps.push(`${index}:${step}`)
        if (this.broken.has(`${index}:${step}`)) throw new Error(`${step} failed`)
        if (step === 'configure') this.configurations.set(index, input)
        if (step === 'inspect') return `${this.installed.get(index)}\n`
        return step === 'check' ? 'no\n' : ''
    }
}

/**
 * Knows which nodes are still to be installed: all of them but those the guests say have k3s
 */
class FakeNodes extends Component {
    @Inject('guestAccess')
    protected readonly guests: FakeGuests

    public isIncomplete(index: number): boolean {
        return !this.guests.installed.has(index)
    }

    public readonly recorded: Map<number, string> = new Map()

    public async recordFailure(index: number, reason: string): Promise<void> {
        this.recorded.set(index, reason)
    }

    public async markComplete(index: number): Promise<void> {
        this.guests.steps.push(`${index}:complete`)
        this.guests.installed.set(index, 'k3s version v1.37.3+k3s1 (abc)')
    }
}

describe('Provisioner', {timeout: 20000}, (): void => {
    let directory: string
    let container: Container
    let provisioner: Provisioner
    let guests: FakeGuests
    let nodes: FakeNodes

    class FakeReleases extends Component {
        public async recordVersion(version: string): Promise<void> {
            guests.steps.push(`record ${version}`)
        }

        public async current(): Promise<K3sRelease> {
            const version: string = 'v1.37.3+k3s1'
            const artifact = {file: `${directory}/artifact`, checksum: 'a'.repeat(64)}
            return {version: version, binary: artifact, images: artifact, installer: artifact}
        }
    }

    class FakeSecrets extends Component {
        public async token(): Promise<string> {
            return TOKEN
        }
    }

    beforeEach(async (): Promise<void> => {
        directory = mkdtempSync(path.join(tmpdir(), 'k3n-'))
        writeFileSync(`${directory}/artifact`, 'content')
        container = new Container()
        await container.registerNamed('log', Logger, {level: 'silent'})
        await container.registerNamed('spec', ClusterSpec, {nodes: 3})
        await container.registerNamed('secrets', FakeSecrets)
        await container.registerNamed('guestAccess', FakeGuests)
        await container.registerNamed('k3sReleases', FakeReleases)
        await container.registerNamed('nodes', FakeNodes)
        guests = await container.get<FakeGuests>('guestAccess')
        nodes = await container.get<FakeNodes>('nodes')
        provisioner = await container.set(Provisioner, {retryInterval: 10, installTimeout: 500})
    })

    afterEach(async (): Promise<void> => {
        await container.destroy()
        rmSync(directory, {recursive: true})
    })

    const provision = async (signal: AbortSignal = new AbortController().signal): Promise<void> => {
        await Promise.all([1, 2, 3].map((index: number): Promise<void> => provisioner.provision(index, signal)))
    }

    const states = (): string[] => [1, 2, 3].map((index: number): string => provisioner.state(index))

    it('installs the server, then the agents', async (): Promise<void> => {
        await provision()
        const installs: string[] = guests.steps.filter((step: string): boolean => step.endsWith(':install'))
        assert.strictEqual(installs[0], '1:install')
        assert.deepStrictEqual([...installs].sort(), ['1:install', '2:install', '3:install'])
        assert.ok(guests.steps.indexOf('2:configure') > guests.steps.indexOf('1:install'))
        assert.match(guests.configurations.get(2)!, /server: "https:\/\/10\.89\.0\.11:6443"/)
        assert.deepStrictEqual([1, 2, 3].map((index: number): string => provisioner.state(index)), ['installed', 'installed', 'installed'])
    })

    it('gives the token through the standard input only', async (): Promise<void> => {
        await provision()
        assert.match(guests.configurations.get(1)!, new RegExp(TOKEN))
        assert.ok(guests.commands.every((command: string): boolean => !command.includes(TOKEN)))
    })

    it('touches nothing when every node has k3s', async (): Promise<void> => {
        for (const index of [1, 2, 3]) guests.installed.set(index, 'k3s version v1.30.0+k3s1 (abc)')
        await provision()
        assert.deepStrictEqual([...guests.steps].sort(), ['1:inspect', '2:inspect', '3:inspect'])
    })

    it('counts a node as installed last, once it is ready and its disk is written, and the agents wait for the server', async (): Promise<void> => {
        await provision()
        const position = (step: string): number => guests.steps.indexOf(step)
        assert.ok(position('1:install') < position('1:ready') && position('1:ready') < position('1:sync') && position('1:sync') < position('1:complete'))
        assert.ok(position('record v1.37.3+k3s1') < position('1:complete'))
        assert.strictEqual(guests.steps.filter((step: string): boolean => step.startsWith('record')).length, 1)
        assert.ok(position('1:complete') < position('1:forget') && position('2:install') < position('2:complete'))
    })

    it('makes the server forget the node that had the name before', async (): Promise<void> => {
        await provision()
        const forgotten = (): string[] => guests.commands.filter((command: string): boolean => command.includes('kubectl delete'))
        assert.strictEqual(forgotten().length, 2)
        assert.ok(forgotten().some((command: string): boolean => /delete node node3 .*delete secret node3\.node-password\.k3s/.test(command)))
        assert.ok(!forgotten().some((command: string): boolean => command.includes('delete node node1')))
    })

    it('reports at once a node that cannot be installed, and installs the others', async (): Promise<void> => {
        guests.broken.add('2:install')
        await provision()
        assert.deepStrictEqual(states(), ['installed', 'failed', 'installed'])
        assert.strictEqual(guests.steps.filter((step: string): boolean => step === '2:install').length, 1)
        assert.match(provisioner.failure(2)!, /installing k3s failed: install failed/)
        assert.match(nodes.recorded.get(2)!, /installing k3s failed/)
        assert.ok(!guests.steps.includes('2:complete'))
    })

    it('reports a node that does not become ready', async (): Promise<void> => {
        guests.broken.add('1:ready')
        const controller: AbortController = new AbortController()
        const server: Promise<void> = provisioner.provision(1, controller.signal)
        const agent: Promise<void> = provisioner.provision(2, controller.signal)
        await server
        assert.strictEqual(provisioner.state(1), 'failed')
        assert.match(provisioner.failure(1)!, /the node was not ready/)
        //Its agents wait for it: it can be rebuilt
        assert.strictEqual(provisioner.state(2), 'waiting for the server')
        guests.broken.clear()
        await provisioner.provision(1, controller.signal)
        await agent
        assert.strictEqual(provisioner.failure(1), undefined)
        assert.deepStrictEqual([provisioner.state(1), provisioner.state(2)], ['installed', 'installed'])
    })

    it('never removes anything from a node', async (): Promise<void> => {
        guests.broken.add('2:install')
        guests.broken.add('3:configure')
        await provision()
        assert.deepStrictEqual(states(), ['installed', 'failed', 'failed'])
        assert.deepStrictEqual(guests.commands.filter((command: string): boolean => /\brm\b|-delete|killall|uninstall/.test(command)), [])
    })

    it('waits for an installed node that does not answer, and never installs it again', async (): Promise<void> => {
        guests.installed.set(1, 'k3s version v1.37.3+k3s1 (abc)')
        guests.broken.add('1:inspect')
        const controller: AbortController = new AbortController()
        const waiting: Promise<void> = provisioner.provision(1, controller.signal)
        while (guests.steps.length < 3) await new Promise((resolve: (value: unknown) => void): unknown => setTimeout(resolve, 5))
        assert.strictEqual(provisioner.failure(1), 'inspect failed')
        assert.ok(guests.steps.every((step: string): boolean => step === '1:inspect'))
        guests.broken.clear()
        await waiting
        assert.deepStrictEqual([provisioner.state(1), provisioner.failure(1)], ['installed', undefined])
    })

    it('stops with the signal', async (): Promise<void> => {
        const controller: AbortController = new AbortController()
        const provisioning: Promise<void> = provision(controller.signal)
        setTimeout((): void => controller.abort(), 12)
        await assert.rejects(provisioning, {name: 'AbortError'})
    })
})
