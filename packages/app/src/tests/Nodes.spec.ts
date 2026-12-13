import {after, afterEach, before, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {Component, Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {ClusterSpec} from '../components/ClusterSpec.js'
import {Nodes, type NodeStatus} from '../components/Nodes.js'
import type {MachinePlan} from '../lib/machine.js'
import {qmp} from '../lib/qmp.js'

/**
 * Stand-ins for what needs a Linux host
 */
class FakeHost extends Component {
    public readonly plan: MachinePlan = {architecture: 'x86_64', kvm: false, vhostNet: false}
}

class FakeNetwork extends Component {
    public async createTap(): Promise<void> {
    }
}

class FakeBaseImages extends Component {
    public readonly file: string = '/base.img'
}

class FakeShutdown extends Component {
    public readonly failures: string[] = []

    public stops: number = 0

    public reportFailure(reason: string): void {
        this.failures.push(reason)
    }

    public async stop(): Promise<void> {
        this.stops++
    }
}

/**
 * Wait for a condition, 5 seconds at most
 * @param condition
 */
async function until(condition: () => boolean): Promise<void> {
    for (const deadline: number = Date.now() + 5000; !condition(); await sleep(20)) assert.ok(Date.now() < deadline, `Never true: ${condition}`)
}

describe('Nodes', {timeout: 30000}, (): void => {
    const originalPath: string | undefined = process.env.PATH
    let directory: string
    let container: Container
    let nodes: Nodes
    let shutdown: FakeShutdown

    const running = (): boolean[] => nodes.status.map((node: NodeStatus): boolean => node.running)

    before((): void => {
        process.env.PATH = `${fileURLToPath(new URL('../../fixtures/bin', import.meta.url))}:${originalPath}`
    })

    after((): void => {
        process.env.PATH = originalPath
        delete process.env.FAKE_PRESSES
    })

    beforeEach(async (): Promise<void> => {
        directory = mkdtempSync(path.join(tmpdir(), 'k3n-'))
        container = new Container()
        await container.registerNamed('log', Logger, {level: 'silent'})
        await container.registerNamed('spec', ClusterSpec, {storage: `${directory}/storage`, runDirectory: `${directory}/run`, shutdownTimeout: 2})
        await container.registerNamed('host', FakeHost)
        await container.registerNamed('network', FakeNetwork)
        await container.registerNamed('baseImages', FakeBaseImages)
        await container.registerNamed('shutdown', FakeShutdown)
        for (const name of ['run', 'storage/logs', 'storage/nodes/node1', 'storage/nodes/node2']) mkdirSync(path.join(directory, name), {recursive: true})
        for (const index of [1, 2]) writeFileSync(path.join(directory, `storage/nodes/node${index}/disk.qcow2`), 'former disk')
        shutdown = await container.get<FakeShutdown>('shutdown')
        nodes = await container.set(Nodes, {powerDownInterval: 400})
    })

    afterEach(async (): Promise<void> => {
        await container.destroy()
        rmSync(directory, {recursive: true})
    })

    /**
     * Start both nodes and wait until their QMP sockets are there
     * @param presses how many presses of the power button they need
     */
    async function start(presses: number): Promise<void> {
        process.env.FAKE_PRESSES = String(presses)
        for (const index of [1, 2]) await nodes.start(index)
        await until((): boolean => [1, 2].every((index: number): boolean => existsSync(`${directory}/run/node${index}.qmp`)))
    }

    const file = (index: number, name: string): string => `${directory}/storage/nodes/node${index}/${name}`

    it('refuses to start a node whose installation did not complete, and leaves its disk alone', async (): Promise<void> => {
        writeFileSync(file(2, 'incomplete'), '')
        assert.strictEqual(nodes.isUnfinished(2), true)
        assert.strictEqual(await nodes.failureOf(2), 'its installation was interrupted')
        await nodes.recordFailure(2, 'no space left')
        assert.strictEqual(await nodes.failureOf(2), 'no space left')
        await assert.rejects(nodes.start(2), /node2 is unfinished/)
        assert.strictEqual(readFileSync(file(2, 'disk.qcow2'), 'utf8'), 'former disk')
        //Made before this was recorded: it counts as installed
        assert.deepStrictEqual([nodes.isUnfinished(1), nodes.isIncomplete(1)], [false, false])
    })

    it('makes a new node once the former one is discarded', async (): Promise<void> => {
        await start(1)
        writeFileSync(file(2, 'ssh_host_key'), 'former key')
        await nodes.discard(2, true)
        assert.deepStrictEqual(running(), [true, false])
        assert.deepStrictEqual([nodes.hasDisk(2), nodes.isIncomplete(2), nodes.isUnfinished(2)], [false, true, false])
        assert.ok(!existsSync(file(2, 'ssh_host_key')))
        await nodes.start(2)
        assert.strictEqual(readFileSync(file(2, 'disk.qcow2'), 'utf8'), 'new disk\n')
        assert.deepStrictEqual([nodes.isIncomplete(2), nodes.isUnfinished(2)], [true, true])
        await nodes.markComplete(2)
        assert.deepStrictEqual([nodes.isIncomplete(2), nodes.isUnfinished(2)], [false, false])
        await nodes.discard(2, false)
        //Neither end is a crash
        assert.deepStrictEqual([shutdown.failures, shutdown.stops], [[], 0])
        await nodes.powerOff()
    })

    it('powers the nodes off cleanly', async (): Promise<void> => {
        await start(1)
        assert.deepStrictEqual(running(), [true, true])
        assert.strictEqual(await nodes.powerOff(), true)
        assert.deepStrictEqual(running(), [false, false])
        assert.deepStrictEqual(shutdown.failures, [])
    })

    it('presses the power button again when a guest ignored it', async (): Promise<void> => {
        await start(3)
        assert.strictEqual(await nodes.powerOff(), true)
        assert.strictEqual(readFileSync(`${directory}/storage/logs/node1.serial.log`, 'utf8'), 'pressed 1\npressed 2\npressed 3\n')
    })

    it('kills the nodes that do not power off in time', async (): Promise<void> => {
        await start(0)
        const started: number = Date.now()
        assert.strictEqual(await nodes.powerOff(), false)
        const elapsed: number = Date.now() - started
        assert.ok(elapsed >= 1900 && elapsed < 4000, `${elapsed} ms`)
        assert.deepStrictEqual(running(), [false, false])
    })

    it('reports a node that ends by itself, and stops the supervisor with the last one', async (): Promise<void> => {
        await start(1)
        await qmp(`${directory}/run/node2.qmp`, 'system_powerdown')
        await until((): boolean => !running()[1])
        assert.deepStrictEqual(running(), [true, false])
        assert.match(shutdown.failures.join(), /^node2 ended without a stop request/)
        assert.strictEqual(shutdown.stops, 0)
        await qmp(`${directory}/run/node1.qmp`, 'system_powerdown')
        await until((): boolean => !running()[0])
        assert.strictEqual(shutdown.failures.length, 2)
        assert.strictEqual(shutdown.stops, 1)
    })
})
