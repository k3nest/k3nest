import {afterEach, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {Component, Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import type {Readable} from 'node:stream'
import {text} from 'node:stream/consumers'
import {ClusterSpec} from '../components/ClusterSpec.js'
import type {K3sRelease} from '../components/K3sReleases.js'
import type {NodeCommandOptions} from '../components/NodeAccess.js'
import {NodeRegistry} from '../components/NodeRegistry.js'
import {Provisioner} from '../components/Provisioner.js'
import {populate} from './fixtures/populate.js'

const TOKENS = {server: 'the-server-token', agent: 'the-agent-token'}

type Step = 'inspect' | 'send' | 'configure' | 'prepare' | 'install' | 'ready' | 'sync' | 'log'

/**
 * Nodes that remember what they were told
 */
class FakeNodes extends Component {
    public readonly steps: string[] = []

    public readonly commands: string[] = []

    public readonly configurations: Map<string, string> = new Map()

    public readonly prepared: Map<string, string> = new Map()

    /**
     * The steps that fail: "node2:install"
     */
    public readonly broken: Set<string> = new Set()

    public async waitUntilReachable(): Promise<void> {
    }

    public async runAsRoot(name: string, lines: string[], options: NodeCommandOptions): Promise<string> {
        return this.run(name, lines.join('; '), options)
    }

    public async run(name: string, command: string, options: NodeCommandOptions): Promise<string> {
        const step: Step = command.includes('k3s --version') ? 'inspect'
            : command.includes('INSTALL_K3S_EXEC') ? 'install'
                : command.includes('kubectl wait') ? 'ready'
                    : command === 'sync' ? 'sync'
                        : command.includes('config.yaml') ? 'configure'
                            : command.includes('sh -s') ? 'prepare'
                            : command.includes('journalctl') ? 'log' : 'send'
        this.commands.push(command)
        const input: string = typeof options.input === 'object' ? await text(options.input as Readable) : options.input ?? ''
        options.progress?.(input.length)
        await new Promise((resolve: (value: unknown) => void): unknown => setTimeout(resolve, 5))
        this.steps.push(`${name}:${step}`)
        if (this.broken.has(`${name}:${step}`)) throw new Error(`${step} failed with ${TOKENS.agent}`)
        if (step === 'configure') this.configurations.set(name, input)
        if (step === 'prepare') this.prepared.set(name, input)
        return step === 'inspect' ? 'k3s version v1.37.3+k3s1 (abc)\n' : ''
    }
}

describe('Provisioner', {timeout: 20000}, (): void => {
    const signal: AbortSignal = new AbortController().signal
    let directory: string
    let container: Container
    let provisioner: Provisioner
    let registry: NodeRegistry
    let nodes: FakeNodes
    let release: K3sRelease

    class FakeReleases extends Component {
        public async recordVersion(version: string): Promise<void> {
            nodes.steps.push(`record ${version}`)
        }
    }

    class FakeSecrets extends Component {
        public async tokens(): Promise<typeof TOKENS> {
            return TOKENS
        }

        public redact(line: string): string {
            return line.replaceAll(TOKENS.agent, '***')
        }
    }

    class FakeKubernetes extends Component {
        public async delete(path: string): Promise<boolean> {
            nodes.steps.push(`delete ${path}`)
            return true
        }
    }

    beforeEach(async (): Promise<void> => {
        directory = mkdtempSync(path.join(tmpdir(), 'k3n-'))
        writeFileSync(`${directory}/artifact`, 'content')
        const artifact = {file: `${directory}/artifact`, checksum: 'a'.repeat(64)}
        release = {version: 'v1.37.3+k3s1', binary: artifact, images: artifact, installer: artifact}
        container = new Container()
        await container.registerNamed('log', Logger, {level: 'silent'})
        await container.registerNamed('spec', ClusterSpec, {storage: directory})
        await container.registerNamed('secrets', FakeSecrets)
        await container.registerNamed('nodeAccess', FakeNodes)
        await container.registerNamed('kubernetes', FakeKubernetes)
        await container.registerNamed('k3sReleases', FakeReleases)
        await container.registerNamed('registry', NodeRegistry)
        registry = await container.get<NodeRegistry>('registry')
        await populate(registry, 2)
        nodes = await container.get<FakeNodes>('nodeAccess')
        provisioner = await container.set(Provisioner, {retryInterval: 10, installTimeout: 300})
    })

    afterEach(async (): Promise<void> => {
        await container.destroy()
        rmSync(directory, {recursive: true})
    })

    it('copies a release, and tells how far it is', async (): Promise<void> => {
        const seen: [number, number][] = []
        await provisioner.copy('node2', release, signal, (done: number, total: number): void => void seen.push([done, total]))
        assert.deepStrictEqual(nodes.steps, ['node2:send', 'node2:send', 'node2:send'])
        assert.deepStrictEqual(seen, [[7, 21], [14, 21], [21, 21], [21, 21]])
    })

    it('gives a token through the standard input only, and an agent never the one of the server', async (): Promise<void> => {
        await provisioner.install('node1', signal)
        //Nobody joins a server that is not there: a node would make a cluster of its own, or wait for ever
        await assert.rejects(provisioner.install('node2', signal), /no server to join/)
        await registry.recordInstallation('node1', 'complete')
        await provisioner.install('node2', signal)
        assert.match(nodes.configurations.get('node1')!, new RegExp(`^token: "${TOKENS.server}"$`, 'm'))
        assert.match(nodes.configurations.get('node2')!, new RegExp(`^token: "${TOKENS.agent}"$`, 'm'))
        assert.ok(!nodes.configurations.get('node2')!.includes(TOKENS.server))
        assert.match(nodes.configurations.get('node2')!, /server: "https:\/\/10\.89\.0\.11:6443"/)
        assert.ok(nodes.commands.every((command: string): boolean => !command.includes(TOKENS.server) && !command.includes(TOKENS.agent)))
    })

    it('makes the server forget the node that had the name before, never itself', async (): Promise<void> => {
        await provisioner.install('node1', signal)
        await registry.recordInstallation('node1', 'complete')
        assert.deepStrictEqual(nodes.steps, ['node1:configure', 'node1:prepare', 'node1:install'])
        nodes.steps.length = 0
        await provisioner.install('node2', signal)
        assert.deepStrictEqual(nodes.steps, [
            'delete /api/v1/nodes/node2', 'delete /api/v1/namespaces/kube-system/secrets/node2.node-password.k3s', 'node2:configure', 'node2:prepare', 'node2:install'
        ])
        //The image cache first, the registries behind it, and what Longhorn needs
        assert.match(nodes.prepared.get('node2')!, /registries\.yaml <<'K3NEST_END'\nmirrors:\n {2}"docker\.io":\n {4}endpoint:\n {6}- "http:\/\/10\.89\.0\.1:5000"\n/)
        assert.deepStrictEqual([...nodes.prepared.get('node2')!.matchAll(/^ {2}"([^"]+)":$/gm)].map(([, name]): string => name), ['docker.io', 'registry.k8s.io', 'ghcr.io', 'quay.io'])
        assert.match(nodes.prepared.get('node2')!, /modprobe iscsi_tcp/)
    })

    it('counts a node as installed last, once its disk is written', async (): Promise<void> => {
        registry.events.on('changed', (): unknown => nodes.steps.push('changed'))
        await provisioner.complete('node1', signal)
        assert.deepStrictEqual(nodes.steps, ['node1:configure', 'node1:sync', 'node1:inspect', 'record v1.37.3+k3s1', 'changed'])
        assert.strictEqual(registry.server?.installation, 'complete')
        nodes.broken.add('node2:sync')
        await assert.rejects(provisioner.complete('node2', signal), {errno: 'E_DISK'})
        assert.strictEqual(registry.get('node2').installation, 'pending')
    })

    it('says what went wrong with a code, once, and without the tokens', async (): Promise<void> => {
        await registry.recordInstallation('node1', 'complete')
        nodes.broken.add('node2:install').add('node2:send')
        await assert.rejects(provisioner.install('node2', signal), {errno: 'E_INSTALL', message: 'installing k3s failed: install failed with ***'})
        await assert.rejects(provisioner.copy('node2', release, signal, (): void => undefined), {errno: 'E_COPY'})
        assert.strictEqual(nodes.steps.filter((step: string): boolean => step === 'node2:install').length, 1)
        assert.strictEqual(nodes.steps.filter((step: string): boolean => step === 'node2:send').length, 1)
    })

    it('reports a node that does not become ready', async (): Promise<void> => {
        nodes.broken.add('node1:ready')
        await assert.rejects(provisioner.waitUntilReady('node2', signal), {errno: 'E_NOT_READY'})
        nodes.broken.clear()
        await provisioner.waitUntilReady('node2', signal)
    })

    it('waits for an installed node that does not answer, and never installs it again', async (): Promise<void> => {
        nodes.broken.add('node1:inspect')
        const waiting: Promise<void> = provisioner.inspect('node1', signal)
        while (nodes.steps.length < 3) await new Promise((resolve: (value: unknown) => void): unknown => setTimeout(resolve, 5))
        assert.match(provisioner.silence('node1')!.raw!, /^inspect failed/)
        assert.ok(nodes.steps.every((step: string): boolean => step === 'node1:inspect'))
        nodes.broken.clear()
        await waiting
        assert.strictEqual(provisioner.silence('node1'), undefined)
    })

    it('never removes anything from a node', async (): Promise<void> => {
        await registry.recordInstallation('node1', 'complete')
        await provisioner.copy('node2', release, signal, (): void => undefined)
        await provisioner.install('node2', signal)
        await provisioner.complete('node2', signal)
        assert.deepStrictEqual(nodes.commands.filter((command: string): boolean => /\brm\b|-delete|killall|uninstall/.test(command)), [])
    })

    it('stops with the signal', async (): Promise<void> => {
        const controller: AbortController = new AbortController()
        nodes.broken.add('node1:ready')
        setTimeout((): void => controller.abort(), 12)
        await assert.rejects(provisioner.waitUntilReady('node2', controller.signal), {name: 'AbortError'})
    })
})
