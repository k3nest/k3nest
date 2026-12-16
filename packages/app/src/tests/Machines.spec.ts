import {after, afterEach, before, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {Component, Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {ClusterSpec} from '../components/ClusterSpec.js'
import {Machines} from '../components/Machines.js'
import {NodeRegistry} from '../components/NodeRegistry.js'
import type {MachinePlan} from '../lib/machine.js'
import {qmp} from '../lib/qmp.js'
import {populate} from './fixtures/populate.js'

/**
 * Stand-ins for what needs a Linux host
 */
class FakeHost extends Component {
    public readonly plan: MachinePlan = {architecture: 'x86_64', kvm: false, vhostNet: false}
}

class FakeNetwork extends Component {
    public readonly taps: Set<number> = new Set()

    public async createTap(slot: number): Promise<void> {
        this.taps.add(slot)
    }

    public async removeTap(slot: number): Promise<void> {
        this.taps.delete(slot)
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

describe('Machines', {timeout: 30000}, (): void => {
    const originalPath: string | undefined = process.env.PATH
    let directory: string
    let container: Container
    let machines: Machines
    let registry: NodeRegistry
    let shutdown: FakeShutdown

    const running = (): boolean[] => ['node1', 'node2'].map((name: string): boolean => machines.isRunning(name))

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
        for (const name of ['run', 'storage/logs', 'storage/nodes']) mkdirSync(path.join(directory, name), {recursive: true})
        await container.registerNamed('registry', NodeRegistry)
        registry = await container.get<NodeRegistry>('registry')
        await populate(registry, 2, 'x86_64')
        shutdown = await container.get<FakeShutdown>('shutdown')
        machines = await container.set(Machines, {powerDownInterval: 400})
        for (const name of ['node1', 'node2']) {
            await machines.createDisk(name)
            await registry.recordInstallation(name, 'complete')
        }
    })

    afterEach(async (): Promise<void> => {
        //A test that failed leaves its machines running, and they would keep the test run from ending and from reporting it
        await machines.powerOffAll()
        await container.destroy()
        rmSync(directory, {recursive: true})
    })

    /**
     * Start both nodes and wait until they answer on their QMP sockets. The file of a socket is there a moment earlier
     * @param presses how many presses of the power button they need
     */
    async function start(presses: number): Promise<void> {
        process.env.FAKE_PRESSES = String(presses)
        for (const name of ['node1', 'node2']) await machines.start(name)
        for (const name of ['node1', 'node2']) {
            let answers: boolean = false
            for (const deadline: number = Date.now() + 5000; !answers; await sleep(20)) {
                assert.ok(Date.now() < deadline, `${name} does not answer`)
                answers = await qmp(`${directory}/run/${name}.qmp`, 'query-status').then((): boolean => true, (): boolean => false)
            }
        }
    }

    const file = (name: string, file: string): string => `${directory}/storage/nodes/${name}/${file}`

    it('knows a disk whose installation did not complete', async (): Promise<void> => {
        assert.strictEqual(machines.isUnfinished('node2'), false)
        await registry.recordInstallation('node2', 'pending', {code: 'E_INSTALL'})
        assert.deepStrictEqual([machines.isUnfinished('node2'), machines.isUnfinished('node1')], [true, false])
        await machines.deleteDisk('node2')
        assert.deepStrictEqual([machines.hasDisk('node2'), machines.isUnfinished('node2')], [false, false])
    })

    it('deletes the disk of a node, and nothing while it runs', async (): Promise<void> => {
        await start(1)
        writeFileSync(file('node2', 'ssh_host_key'), 'former key')
        await assert.rejects(machines.deleteDisk('node2'), /is running/)
        assert.strictEqual(await machines.powerOff('node2'), true)
        assert.deepStrictEqual(running(), [true, false])
        await machines.deleteDisk('node2')
        assert.ok(!existsSync(file('node2', 'ssh_host_key')))
        assert.ok(existsSync(file('node1', 'disk.qcow2')))
        //Again, as after a power cut
        await machines.deleteDisk('node2')
        await machines.forget(registry.vm('node2'))
        assert.deepStrictEqual([...(await container.get<FakeNetwork>('network')).taps], [1])
        assert.ok(!existsSync(`${directory}/storage/logs/node2.serial.log`))
        await machines.kill('node1')
        //Neither end is a crash
        assert.deepStrictEqual([shutdown.failures, shutdown.stops], [[], 0])
    })

    it('never makes a disk over another one', async (): Promise<void> => {
        await assert.rejects(machines.createDisk('node1'), /has a disk already/)
    })

    it('keeps the serial line open for writing', async (): Promise<void> => {
        await start(1)
        writeFileSync(`${directory}/run/node1.serial.in`, 'typed\n')
        await until((): boolean => readFileSync(`${directory}/storage/logs/node1.serial.log`, 'utf8') === 'typed\n')
        //The first writer has left: a second one is heard too
        writeFileSync(`${directory}/run/node1.serial.in`, 'again\n')
        await until((): boolean => readFileSync(`${directory}/storage/logs/node1.serial.log`, 'utf8') === 'typed\nagain\n')
        assert.strictEqual(statSync(`${directory}/run/node1.serial.in`).mode & 0o777, 0o600)
        assert.strictEqual(await machines.powerOffAll(), true)
    })

    it('powers the nodes off cleanly', async (): Promise<void> => {
        await start(1)
        assert.deepStrictEqual(running(), [true, true])
        assert.strictEqual(await machines.powerOffAll(), true)
        assert.deepStrictEqual(running(), [false, false])
        assert.deepStrictEqual(shutdown.failures, [])
    })

    it('presses the power button again when a guest ignored it', async (): Promise<void> => {
        await start(3)
        assert.strictEqual(await machines.powerOffAll(), true)
        assert.strictEqual(readFileSync(`${directory}/storage/logs/node1.serial.log`, 'utf8'), 'pressed 1\npressed 2\npressed 3\n')
    })

    it('kills the nodes that do not power off in time', async (): Promise<void> => {
        await start(0)
        const started: number = Date.now()
        assert.strictEqual(await machines.powerOffAll(), false)
        const elapsed: number = Date.now() - started
        assert.ok(elapsed >= 1900 && elapsed < 4000, `${elapsed} ms`)
        assert.deepStrictEqual(running(), [false, false])
    })

    it('reports a node that ends by itself, and goes on also without any: somebody has to see it', async (): Promise<void> => {
        await start(1)
        await qmp(`${directory}/run/node2.qmp`, 'system_powerdown')
        await until((): boolean => !running()[1])
        assert.deepStrictEqual(running(), [true, false])
        assert.match(shutdown.failures.join(), /^node2 ended without a stop request/)
        assert.strictEqual(shutdown.stops, 0)
        await qmp(`${directory}/run/node1.qmp`, 'system_powerdown')
        await until((): boolean => !running()[0])
        assert.strictEqual(shutdown.failures.length, 2)
        assert.strictEqual(shutdown.stops, 0)
        await machines.start('node1')
        assert.deepStrictEqual(running(), [true, false])
    })
})
