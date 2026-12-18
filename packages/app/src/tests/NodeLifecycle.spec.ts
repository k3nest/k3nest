import {afterEach, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {Component, Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {EventEmitter} from 'node:events'
import {existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import type {Finding, NodeRole, NodeView, Operation, OperationStep, Plan, StepCode, StructureChange, StructurePlan} from 'shared'
import type {KubeObject} from 'shared/health'
import {ClusterNodes} from '../components/ClusterNodes.js'
import {ClusterRecovery} from '../components/ClusterRecovery.js'
import {ClusterSpec} from '../components/ClusterSpec.js'
import {type Confirmation, NodeLifecycle} from '../components/NodeLifecycle.js'
import {NodeRegistry} from '../components/NodeRegistry.js'
import {NodeViews} from '../components/NodeViews.js'
import {Operations} from '../components/Operations.js'
import {Reconciler} from '../components/Reconciler.js'
import {Structure} from '../components/Structure.js'
import {LanTakenException} from '../exceptions/RefusedException.js'
import {StepException} from '../exceptions/StepException.js'
import type {MachinePlan} from '../lib/machine.js'
import type {NodeRecord} from '../lib/nodes.js'
import type {Choice, StepContext} from '../lib/operations.js'
import {budget, claimOf, FakeKubernetes, localVolume, pod} from './fixtures/FakeKubernetes.js'

const signal: AbortSignal = new AbortController().signal

const BY: Operation['by'] = {kind: 'user', name: 'ada'}

/**
 * What outlives the supervisor: the disks, and Kubernetes
 */
class World {
    public readonly disks: Set<string> = new Set()

    public kubernetes: FakeKubernetes = new FakeKubernetes()

    /**
     * What was done that cannot be seen otherwise
     */
    public readonly calls: string[] = []

    /**
     * Where something stops: "node2:copy". It fails there, or stays there when it is in stuck
     */
    public readonly broken: Map<string, Error> = new Map()

    public readonly stuck: Set<string> = new Set()

    public findings: Finding[] = []

    /**
     * Where the published ports were led, one after the other, and where the API is asked for
     */
    public readonly forwarded: string[] = []

    public located: string | undefined

    /**
     * The servers whose API does not answer, by address
     */
    public readonly silent: Set<string> = new Set()

    /**
     * What etcd says on a server, and how long the API has been silent when it is, in milliseconds
     */
    public etcd: { leader?: boolean, learner?: boolean } = {leader: false, learner: false}

    public silence: number = 60000

    /**
     * Whether k3nest is connected to a cluster it did not make
     */
    public outside: boolean = false

    public stopPatience: number = 10000

    readonly #waiting: Map<string, () => void> = new Map()

    public releaseAll(): void {
        //Also what has not got there yet
        this.stuck.clear()
        for (const place of this.#waiting.keys()) this.release(place)
    }

    /**
     * Let something go on that was stuck
     */
    public release(place: string): void {
        this.stuck.delete(place)
        this.#waiting.get(place)?.()
    }

    public async at(place: string, stop?: AbortSignal): Promise<void> {
        this.calls.push(place)
        if (this.stuck.has(place)) await new Promise<void>((resolve: () => void, reject: (reason: unknown) => void): void => {
            this.#waiting.set(place, resolve)
            if (stop?.aborted) reject(stop.reason)
            stop?.addEventListener('abort', (): void => reject(stop.reason))
        })
        const error: Error | undefined = this.broken.get(place)
        if (error) throw error
    }
}

/**
 * A supervisor with everything that decides, on machines, guests and a Kubernetes that are played
 */
class Supervisor {
    public registry: NodeRegistry

    public operations: Operations

    public lifecycle: NodeLifecycle

    public views: NodeViews

    public structure: Structure

    public recovery: ClusterRecovery

    protected readonly container: Container = new Container()

    protected readonly running: Set<string> = new Set()

    public reconciler: Reconciler & { begin(): Promise<void>, end(): Promise<boolean> }

    /**
     * Why the cluster could not be brought up
     */
    public failure: string | undefined

    public constructor(protected readonly world: World, protected readonly storage: string) {
    }

    public async build(): Promise<this> {
        const {world, running} = this
        const registryOf = (): NodeRegistry => this.registry
        class Host extends Component {
            public readonly plan: MachinePlan = {architecture: 'aarch64', kvm: true, vhostNet: false}
        }
        class Machines extends Component {
            public readonly events: EventEmitter = new EventEmitter()

            readonly #starts: Map<string, Date> = new Map()

            public isRunning(name: string): boolean {
                return running.has(name)
            }

            public startedAt(name: string): Date | undefined {
                return running.has(name) ? this.#starts.get(name) : undefined
            }

            public hasDisk(name: string): boolean {
                return world.disks.has(name)
            }

            public async createDisk(name: string): Promise<void> {
                assert.strictEqual(registryOf().get(name).installation, 'pending')
                await world.at(`${name}:disk`)
                world.disks.add(name)
            }

            public async growDisk(name: string, size: string): Promise<void> {
                assert.ok(!running.has(name), `${name} runs while its disk grows`)
                await world.at(`${name}:grow ${size}`)
            }

            public async deleteDisk(name: string): Promise<void> {
                assert.ok(!running.has(name), `${name} runs while its disk is deleted`)
                await world.at(`${name}:delete`)
                world.disks.delete(name)
            }

            public async start(name: string): Promise<void> {
                assert.ok(world.disks.has(name))
                await world.at(`${name}:start`)
                running.add(name)
                this.#starts.set(name, new Date())
                //One that was a member comes back by itself
                if (registryOf().get(name).installation === 'complete') world.kubernetes.register(name)
                this.events.emit('changed', name)
            }

            readonly #ending: Map<string, Promise<boolean>> = new Map()

            public isStopping(name: string): boolean {
                return this.#ending.has(name)
            }

            public async ended(name: string): Promise<void> {
                await this.#ending.get(name)
            }

            public powerOff(name: string): Promise<boolean> {
                const ending: Promise<boolean> = world.at(`${name}:off`).then((): boolean => {
                    running.delete(name)
                    this.#ending.delete(name)
                    this.events.emit('changed', name)
                    return true
                })
                this.#ending.set(name, ending)
                return ending
            }

            public async powerOffAll(): Promise<boolean> {
                running.clear()
                return true
            }

            public kill(name: string): Promise<boolean> {
                return this.powerOff(name)
            }

            public async forget({name}: NodeRecord): Promise<void> {
                world.calls.push(`${name}:forget`)
            }
        }
        class Provisioner extends Component {
            public silence(): undefined {
            }

            public async inspect(name: string, stop: AbortSignal): Promise<void> {
                await world.at(`${name}:inspect`, stop)
            }

            public reach(name: string, stop: AbortSignal): Promise<void> {
                return world.at(`${name}:reach`, stop)
            }

            public copy(name: string, _release: unknown, stop: AbortSignal): Promise<void> {
                return world.at(`${name}:copy`, stop)
            }

            public async install(name: string, stop: AbortSignal): Promise<void> {
                await world.at(`${name}:install`, stop)
                world.kubernetes.nodes.delete(name)
                if (registryOf().get(name).role === 'server') world.kubernetes.registerServer(name)
                else world.kubernetes.register(name)
            }

            public async switchRole(name: string, role: NodeRole, stop: AbortSignal): Promise<void> {
                assert.ok(registryOf().joinAddress(name), 'there is a server to join')
                await world.at(`${name}:${role}`, stop)
                if (role === 'server') world.kubernetes.registerServer(name)
            }

            public waitUntilReady(name: string, stop: AbortSignal): Promise<void> {
                return world.at(`${name}:ready`, stop)
            }

            public async etcdOf(name: string, stop: AbortSignal): Promise<World['etcd']> {
                await world.at(`${name}:etcd`, stop)
                return world.etcd
            }

            public async resetEtcd(name: string, stop: AbortSignal): Promise<void> {
                //One that has not joined yet is nothing to forget
                for (const {name: other, role, installation} of registryOf().vms) assert.ok(other === name || role === 'agent' || installation === 'pending' || !running.has(other), `${other} runs while ${name} forgets it`)
                await world.at(`${name}:reset`, stop)
                world.kubernetes.down = false
            }

            public async complete(name: string, stop: AbortSignal): Promise<void> {
                await world.at(`${name}:sync`, stop)
                await registryOf().recordInstallation(name, 'complete')
            }
        }
        class Releases extends Component {
            public version = async (): Promise<string> => 'v1.37.3+k3s1'

            public has = (): boolean => true

            public current = (_architecture: string, stop: AbortSignal): Promise<void> => world.at('files', stop)
        }
        class Capacity extends Component {
            public assess = async (): Promise<Finding[]> => world.findings

            public assessAll = async (): Promise<Finding[]> => world.findings

            public assessResize = async (): Promise<Finding[]> => world.findings
        }
        class Quiet extends Component {
            public readonly file: string = '/'

            public ensure = async (): Promise<void> => undefined

            public checkDisks = async (): Promise<void> => undefined

            public setup = async (): Promise<void> => undefined

            public open = async (): Promise<void> => undefined

            public start = async (): Promise<void> => undefined

            public update = async (): Promise<void> => undefined

            public resume = (): void => undefined

            public write = async (): Promise<void> => undefined

            public remove = async (): Promise<void> => undefined

            public disconnect = (): void => undefined

            public run = async (name: string, command: string): Promise<void> => world.at(`${name}:${command}`)

            public runAsRoot = async (name: string, lines: string[]): Promise<void> => world.at(`${name}:${lines.some((line: string): boolean => line.includes('/^server: /d')) ? 'forget join' : 'root'}`)

            public leaveTailnet = ({node, signal: stop}: StepContext): Promise<void> => world.at(`${node}:leaveTailnet`, stop)

            public export = async (): Promise<boolean> => true

            public forget = async (): Promise<void> => void world.calls.push('kubeconfig:forget')

            public forwardTo = async (address: string | undefined): Promise<void> => void world.forwarded.push(address ?? 'nowhere')

            public redact = (text: string): string => text

            public dropToken = async (): Promise<void> => undefined

            public isActive = (): boolean => true

            public check = async (_name: string | undefined, address: string): Promise<void> => {
                if (address === '192.168.1.9') throw new LanTakenException('{address} is used by another device', {address: address})
            }
        }
        const failed = (reason: string): void => void (this.failure = reason)
        class Shutdown extends Component {
            public register = (): void => undefined

            public reportFailure = failed

            public stop = async (): Promise<void> => undefined
        }
        class TestReconciler extends Reconciler {
            protected async launched(): Promise<void> {
            }

            public begin(): Promise<void> {
                return super.launched()
            }

            public end(): Promise<boolean> {
                return this.stop()
            }
        }
        const {container} = this
        await container.registerNamed('log', Logger, {level: 'silent'})
        await container.registerNamed('spec', ClusterSpec, {storage: this.storage, runDirectory: `${this.storage}/run`})
        await container.registerNamed('host', Host)
        await container.registerNamed('registry', NodeRegistry)
        await container.registerNamed('machines', Machines)
        await container.registerNamed('kubernetes', class extends Component {
            public isReady = (): Promise<boolean> => world.kubernetes.isReady()

            public list = (path: string): Promise<KubeObject[]> => world.kubernetes.list(path)

            public get = (path: string): Promise<KubeObject | undefined> => world.kubernetes.get(path)

            public patch = (path: string, changes: object, stop: AbortSignal): Promise<void> => world.kubernetes.patch(path, changes, stop)

            public delete = (path: string, stop: AbortSignal): Promise<boolean> => world.kubernetes.delete(path, stop)

            public evict = (namespace: string, name: string, stop: AbortSignal): ReturnType<FakeKubernetes['evict']> => world.kubernetes.evict(namespace, name, stop)
        })
        await container.registerNamed('provisioner', Provisioner)
        await container.registerNamed('k3sReleases', Releases)
        await container.registerNamed('capacity', Capacity)
        for (const name of ['secrets', 'baseImages', 'seeds', 'dnsmasq', 'nodeAccess', 'network', 'kubeconfig', 'tailnet', 'tailnetRouter', 'externalMachines', 'headscaleHost', 'lanAddresses']) await container.registerNamed(name, Quiet)
        await container.registerNamed('shutdown', Shutdown)
        await container.registerNamed('clusterApi', class extends Component {
            public locate = (address: string): void => void (world.located = address)

            public get state(): { state: string, since: string } {
                return {state: world.silent.has(world.located ?? '') ? 'down' : 'ready', since: new Date(0).toISOString()}
            }

            public answers = async (address: string): Promise<boolean> => !world.silent.has(address) && !world.kubernetes.down

            public get silentSince(): Date | undefined {
                return world.kubernetes.down ? new Date(Date.now() - world.silence) : undefined
            }
        })
        await container.registerNamed('clusterNodes', ClusterNodes, {interval: 20})
        await container.registerNamed('operations', Operations, {progressInterval: 1})
        await container.registerNamed('lifecycle', NodeLifecycle, {interval: 5, patience: 60, returnTimeout: 500})
        await container.registerNamed('nodeViews', NodeViews, {delay: 0})
        await container.registerNamed('structure', Structure)
        await container.registerNamed('outsideConnection', class extends Component {
            public load = async (): Promise<void> => void (world.outside && registryOf().connected())
        })
        await container.registerNamed('recovery', ClusterRecovery, {patience: 30000, returnTimeout: 500, interval: 5})
        //Nobody moves a volume here
        await container.registerNamed('volumeMoves', class extends Component {
        })
        this.structure = await container.get<Structure>('structure')
        this.registry = await container.get<NodeRegistry>('registry')
        this.operations = await container.get<Operations>('operations')
        this.lifecycle = await container.get<NodeLifecycle>('lifecycle')
        this.views = await container.get<NodeViews>('nodeViews')
        this.recovery = await container.get<ClusterRecovery>('recovery')
        this.reconciler = await container.set(TestReconciler, {stopPatience: this.world.stopPatience, lookInterval: 10, serverInterval: 10, serverPatience: 20}) as unknown as Supervisor['reconciler']
        return this
    }

    /**
     * Start, as the container does
     */
    public async up(phase: string = 'running'): Promise<this> {
        await this.build()
        await this.reconciler.begin()
        const at = (wanted: string): boolean => !!this.failure || (this.reconciler as unknown as Reconciler).phase === wanted
        await until((): boolean => at(phase) || at('empty'))
        //People say which nodes there are: one of each, unless the test is about a cluster without any
        if (!this.failure && phase !== 'empty' && !this.world.outside && !this.registry.nodes.length) for (const role of ['server', 'agent'] as const) await this.lifecycle.add({}, 1, role, BY, {force: true}, signal)
        await until((): boolean => at(phase))
        return this
    }

    /**
     * Leave it as it is, stuck in what it does. It is ended after the test
     */
    public abandon(): void {
        void this.operations.stop()
    }

    public async stop(): Promise<void> {
        await this.reconciler.end()
        await this.container.destroy()
    }

    public view(name: string): NodeView {
        return this.views.get(name)
    }

    /**
     * Order a removal, accepting all that the plan says
     */
    public async order(name: string, kind: 'node.remove' | 'node.rebuild' = 'node.remove', changes: Partial<Confirmation> = {}): Promise<Operation> {
        const plan: Plan = await this.lifecycle.planRemoval(name, kind, signal)
        return this.lifecycle.remove(name, kind, {by: BY, plan: plan.hash, allow: plan.findings.flatMap(({allow}: Finding): string[] => allow ? [allow] : []), confirm: name, ...changes}, signal)
    }
}

async function until(condition: () => boolean): Promise<void> {
    for (const deadline: number = Date.now() + 8000; !condition(); await sleep(3)) assert.ok(Date.now() < deadline, `Never true: ${condition}`)
}

const states = ({steps}: Operation): string => steps.map(({state}: OperationStep): string => state[0]).join('')

describe('The life of nodes', {timeout: 60000}, (): void => {
    let world: World
    let storage: string
    let supervisor: Supervisor
    const supervisors: Supervisor[] = []

    const up = async (phase?: string): Promise<Supervisor> => {
        supervisor = new Supervisor(world, storage)
        supervisors.push(supervisor)
        return supervisor.up(phase)
    }

    const restart = async (phase?: string): Promise<Supervisor> => {
        await supervisor.stop()
        supervisors.pop()
        world.stuck.clear()
        world.calls.length = 0
        world.kubernetes.calls.length = 0
        return up(phase)
    }

    const names = (): string[] => supervisor.registry.nodes.map(({name}: NodeRecord): string => name)

    const settled = async ({id}: Operation): Promise<Operation> => supervisor.operations.settled(id)

    beforeEach((): void => {
        world = new World()
        storage = mkdtempSync(path.join(tmpdir(), 'k3n-'))
    })

    afterEach(async (): Promise<void> => {
        world.kubernetes.down = false
        world.releaseAll()
        //All of them, also when one fails: whatever goes on asking would keep the test run from ending, and from telling it
        const stops: PromiseSettledResult<void>[] = await Promise.allSettled(supervisors.splice(0).map((other: Supervisor): Promise<void> => other.stop()))
        rmSync(storage, {recursive: true, force: true})
        for (const stop of stops) if (stop.status === 'rejected') throw stop.reason
    })

    describe('a new cluster', (): void => {
        it('is made by operations, with the files before any node', async (): Promise<void> => {
            await up()
            const operations: Operation[] = supervisor.operations.all.reverse()
            assert.deepStrictEqual(operations.map(({kind, node, state}: Operation): unknown[] => [kind, node, state]), [
                ['node.add', 'node1', 'succeeded'], ['node.add', 'node2', 'succeeded']
            ])
            assert.deepStrictEqual(operations[1].steps.map(({code}: OperationStep): StepCode => code), ['prepare', 'start', 'reach', 'copy', 'waitServer', 'install', 'waitReady', 'sync'])
            assert.strictEqual(world.calls.find((call: string): boolean => !call.startsWith('kubeconfig')), 'files')
            assert.ok(world.calls.indexOf('node1:sync') < world.calls.indexOf('node2:install'))
            const {installation, machine, kubernetes, operation, can} = supervisor.view('node2')
            assert.deepStrictEqual([installation, machine?.state, kubernetes, operation], ['installed', 'running', {ready: true, schedulable: true, version: 'v1.37.3+k3s1', duties: ['workloads']}, null])
            assert.deepStrictEqual([can.remove.allowed, can.rebuild.allowed, can.power.reason?.code], [true, true, 'E_RUNNING'])
            //Whether it may go is for the whole set of changes to say: another server may come with it
            assert.deepStrictEqual([supervisor.view('node1').can.remove, supervisor.view('node1').can.rebuild], [{allowed: true}, {allowed: false, reason: {code: 'E_ONLY_SERVER'}}])
        })

        it('begins empty, and is made by the first server that somebody adds', async (): Promise<void> => {
            await up('empty')
            assert.deepStrictEqual([supervisor.failure, names(), supervisor.registry.server, world.disks.size], [undefined, [], undefined, 0])
            const agent: Plan = await supervisor.lifecycle.planAdd({}, 1, 'agent', signal)
            assert.deepStrictEqual([agent.startable, agent.findings.find(({level}: Finding): boolean => level === 'blocker')?.code], [false, 'NO_SERVER'])
            await assert.rejects(supervisor.lifecycle.add({}, 1, 'agent', BY, {}, signal), {errno: 'E_NO_SERVER'})
            const [operation] = await supervisor.lifecycle.add({}, 1, 'server', BY, {}, signal)
            assert.ok(!operation.steps.some(({code}: OperationStep): boolean => code === 'waitServer'), 'it waits for nobody')
            assert.strictEqual((await settled(operation)).state, 'succeeded')
            await until((): boolean => (supervisor.reconciler as unknown as Reconciler).phase === 'running')
            assert.strictEqual(world.located, '10.89.0.11')
            //Empty again after a restart without nodes is not a loss
            assert.strictEqual(world.forwarded.at(-1), '10.89.0.11')
        })

        it('waits for a person when the files cannot be had, and makes no disk', async (): Promise<void> => {
            world.broken.set('files', new Error('no route to host'))
            await up('empty')
            const [operation] = await supervisor.lifecycle.add({}, 1, 'server', BY, {}, signal)
            assert.deepStrictEqual([(await settled(operation)).state, operation.error?.raw, world.disks.size], ['failed', 'no route to host', 0])
            world.broken.clear()
            await supervisor.operations.decide(operation.id, 'retry')
            assert.strictEqual((await settled(operation)).state, 'succeeded')
        })

        it('leaves a node alone that could not be installed, also after a restart', async (): Promise<void> => {
            world.broken.set('node2:copy', new StepException('E_COPY', 'copying k3s failed: {reason}', {reason: 'no space left'}))
            await up()
            assert.deepStrictEqual([supervisor.view('node2').installation, supervisor.view('node2').failure?.params], ['failed', {reason: 'no space left'}])
            assert.strictEqual(supervisor.operations.of('node2'), undefined)
            world.broken.clear()
            await restart()
            assert.strictEqual(supervisor.view('node2').failure?.code, 'E_COPY')
            assert.ok(!world.calls.some((call: string): boolean => call.startsWith('node2')), world.calls.join())
            assert.ok(world.disks.has('node2'))
            await assert.rejects(supervisor.lifecycle.start('node2', BY), {errno: 'E_REFUSED'})
            //A person decides
            assert.strictEqual((await settled(await supervisor.order('node2', 'node.rebuild'))).state, 'succeeded')
            assert.deepStrictEqual(world.calls.filter((call: string): boolean => call.startsWith('node2')), ['node2:off', 'node2:delete', 'node2:disk', 'node2:start', 'node2:reach', 'node2:copy', 'node2:install', 'node2:ready', 'node2:sync'])
            assert.strictEqual(supervisor.view('node2').installation, 'installed')
        })

        it('says that an installation was interrupted, and that one without a disk was not begun', async (): Promise<void> => {
            world.stuck.add('node2:copy')
            await up('installing')
            await until((): boolean => world.calls.includes('node2:copy') && supervisor.view('node1').installation === 'installed')
            await restart()
            assert.strictEqual(supervisor.view('node2').failure?.code, 'E_INTERRUPTED')
            assert.ok(!world.calls.includes('node2:start'))
            //Added, and stopped before anything was made
            world.stuck.add('files')
            await supervisor.lifecycle.add({}, 1, 'agent', BY, {}, signal)
            await until((): boolean => supervisor.operations.of('node3')?.steps[0].state === 'running')
            await restart('running')
            assert.strictEqual((await settled(supervisor.operations.all.find(({node}: Operation): boolean => node === 'node3')!)).state, 'succeeded')
            assert.strictEqual(supervisor.view('node3').installation, 'installed')
        })

        it('lets the agents wait for a server that has failed, until it is rebuilt', async (): Promise<void> => {
            world.broken.set('node1:install', new StepException('E_INSTALL', 'no'))
            await up('installing')
            await until((): boolean => supervisor.operations.of('node2')?.waitingFor?.code === 'WAIT_SERVER')
            const add: Plan = await supervisor.lifecycle.planAdd({}, 1, 'agent', signal)
            assert.deepStrictEqual([add.startable, add.findings.find(({level}: Finding): boolean => level === 'blocker')?.code], [false, 'SERVER_FAILED'])
            await assert.rejects(supervisor.order('node1'), {errno: 'E_ONLY_SERVER'})
            world.broken.clear()
            await settled(await supervisor.order('node1', 'node.rebuild'))
            await until((): boolean => supervisor.view('node2').installation === 'installed')
        })
    })

    describe('adding', (): void => {
        beforeEach((): Promise<unknown> => up())

        it('adds nodes to a cluster that runs', async (): Promise<void> => {
            const operations: Operation[] = await supervisor.lifecycle.add({memory: 4096}, 2, 'agent', BY, {}, signal)
            assert.deepStrictEqual(operations.map(({node}: Operation): unknown => node), ['node3', 'node4'])
            for (const operation of operations) assert.strictEqual((await settled(operation)).state, 'succeeded')
            assert.deepStrictEqual([supervisor.view('node4').machine?.memory, supervisor.view('node4').machine?.disk], [4096, '20G'])
            assert.deepStrictEqual(supervisor.registry.get('node3').added.by, BY)
        })

        it('refuses what the host has no room for, unless it is forced', async (): Promise<void> => {
            world.findings = [{code: 'MEMORY_SHORT', level: 'blocker', group: 'host'}]
            assert.strictEqual((await supervisor.lifecycle.planAdd({}, 1, 'agent', signal)).startable, false)
            await assert.rejects(supervisor.lifecycle.add({}, 1, 'agent', BY, {}, signal), {errno: 'E_CAPACITY', statusCode: 422})
            assert.deepStrictEqual(names(), ['node1', 'node2'])
            const [forced] = await supervisor.lifecycle.add({}, 1, 'agent', BY, {force: true}, signal)
            assert.strictEqual((await settled(forced)).state, 'succeeded')
        })

        it('looks again before the disk is made, and can be given up then', async (): Promise<void> => {
            world.stuck.add('node3:reach')
            world.stuck.add('node4:reach')
            const operations: Operation[] = await supervisor.lifecycle.add({}, 3, 'agent', BY, {}, signal)
            assert.strictEqual(operations[2].waitingFor?.code, 'WAIT_QUEUED')
            world.findings = [{code: 'MEMORY_SHORT', level: 'blocker', group: 'host'}]
            await until((): boolean => world.calls.includes('node3:reach'))
            await supervisor.operations.decide(operations[0].id, 'cancel')
            const refused: Operation = await settled(operations[2])
            assert.deepStrictEqual([refused.state, refused.error?.code, refused.choices], ['failed', 'E_CAPACITY', ['retry', 'restore']])
            assert.ok(!world.disks.has('node5'))
            await supervisor.operations.decide(refused.id, 'restore')
            assert.strictEqual((await settled(refused)).state, 'cancelled')
            //Nothing was made of it. The one that was begun stays, to be removed
            assert.deepStrictEqual(names(), ['node1', 'node2', 'node3', 'node4'])
            assert.deepStrictEqual([supervisor.view('node3').installation, supervisor.view('node3').failure?.code, supervisor.view('node3').machine?.state], ['failed', 'E_CANCELLED', 'running'])
        })

        it('notices that a machine has ended, rather than to wait until the time is up', async (): Promise<void> => {
            world.stuck.add('node3:reach')
            const [operation] = await supervisor.lifecycle.add({}, 1, 'agent', BY, {}, signal)
            await until((): boolean => world.calls.includes('node3:reach'))
            await (supervisor.lifecycle as unknown as { machines: { powerOff(name: string): Promise<void> } }).machines.powerOff('node3')
            assert.deepStrictEqual([(await settled(operation)).state, operation.error?.code], ['failed', 'E_MACHINE_ENDED'])
        })
    })

    describe('draining', (): void => {
        beforeEach(async (): Promise<void> => {
            await up()
            world.calls.length = 0
        })

        const fill = (...pods: KubeObject[]): void => void world.kubernetes.pods.push(...pods)

        const drain = async (name: string, changes: Partial<Confirmation> = {}): Promise<Operation> => {
            const plan: Plan = await supervisor.lifecycle.planDrain(name, signal)
            return supervisor.lifecycle.drainNode(name, {by: BY, plan: plan.hash, allow: plan.findings.flatMap(({allow}: Finding): string[] => allow ? [allow] : []), confirm: name, ...changes}, signal)
        }

        const marksOf = (name: string): unknown[] => [world.kubernetes.nodes.get(name)!.spec?.unschedulable ?? false, supervisor.registry.get(name).leaving]

        it('moves the pods of the only server away, which stays the server and takes no new ones', async (): Promise<void> => {
            fill(pod({name: 'web-1', node: 'node1', owner: 'ReplicaSet/web'}), pod({name: 'svclb', node: 'node1', owner: 'DaemonSet/svclb'}))
            assert.deepStrictEqual((await supervisor.lifecycle.planDrain('node1', signal)).findings.map(({code, level}: Finding): string => `${code} ${level}`), ['PODS_MOVE note', 'PODS_GO_ON note'])
            const operation: Operation = await settled(await drain('node1'))
            assert.deepStrictEqual([operation.state, operation.steps.map(({code}: OperationStep): string => code)], ['succeeded', ['cordon', 'drain']])
            assert.deepStrictEqual([world.kubernetes.podsOf('node1'), world.kubernetes.podsOf('node2')], [['svclb'], ['web-1-again']])
            assert.deepStrictEqual([marksOf('node1'), supervisor.registry.server?.name, world.calls], [[true, undefined], 'node1', []])
        })

        it('deletes a pod that nothing makes again only when a person has agreed', async (): Promise<void> => {
            fill(pod({name: 'lonely', node: 'node2'}))
            await assert.rejects(drain('node2', {allow: []}), {errno: 'E_NOT_CONFIRMED', message: /unmanaged/})
            assert.deepStrictEqual([world.kubernetes.podsOf('node2'), marksOf('node2')], [['lonely'], [false, undefined]])
            assert.strictEqual((await settled(await drain('node2'))).state, 'succeeded')
            assert.deepStrictEqual(world.kubernetes.podsOf('node2'), [])
        })

        for (const closed of [false, true]) it(`is taken back: the node ${closed ? 'was closed before, and stays so' : 'takes pods again'}`, async (): Promise<void> => {
            if (closed) world.kubernetes.nodes.get('node2')!.spec = {unschedulable: true}
            fill(pod({name: 'web-1', node: 'node2', owner: 'ReplicaSet/web', labels: {app: 'web'}}))
            world.kubernetes.budgets.push(budget('web', 'web', 0))
            const operation: Operation = await drain('node2')
            await until((): boolean => operation.state === 'waiting')
            assert.deepStrictEqual(marksOf('node2'), [true, undefined])
            await supervisor.operations.decide(operation.id, 'cancel')
            assert.strictEqual((await settled(operation)).state, 'cancelled')
            assert.deepStrictEqual([marksOf('node2'), world.kubernetes.podsOf('node2')], [[closed, undefined], ['web-1']])
        })

        it('is refused while the node does not answer', async (): Promise<void> => {
            world.kubernetes.down = true
            const plan: Plan = await supervisor.lifecycle.planDrain('node2', signal)
            assert.deepStrictEqual([plan.startable, plan.findings.map(({code}: Finding): string => code)], [false, ['API_SILENT']])
        })
    })

    describe('removing', (): void => {
        beforeEach(async (): Promise<void> => {
            await up()
            world.calls.length = 0
        })

        const fill = (...pods: KubeObject[]): void => void world.kubernetes.pods.push(...pods)

        it('moves the pods away first, and leaves nothing of the node', async (): Promise<void> => {
            fill(pod({name: 'web-1', node: 'node2', owner: 'ReplicaSet/web'}), pod({name: 'svclb', node: 'node2', owner: 'DaemonSet/svclb'}), pod({name: 'web-2', node: 'node1', owner: 'ReplicaSet/web'}))
            const operation: Operation = await settled(await supervisor.order('node2'))
            assert.strictEqual(operation.state, 'succeeded')
            assert.deepStrictEqual(world.kubernetes.podsOf('node1'), ['web-2', 'web-1-again'])
            assert.deepStrictEqual(world.kubernetes.calls.slice(0, 4), ['patch node2', 'evict web-1', 'delete node node2', 'delete secret node2.node-password.k3s'])
            //What Kubernetes has forgotten is on the disk of the server before anything is deleted
            assert.deepStrictEqual(world.calls, ['node2:off', 'node2:delete', 'node2:forget'])
            assert.deepStrictEqual([names(), world.disks.has('node2')], [['node1'], false])
            assert.deepStrictEqual(operation.steps[1].progress, {done: 1, total: 1, unit: 'pods'})
            //The number does not come back
            assert.strictEqual((await supervisor.lifecycle.add({}, 1, 'agent', BY, {}, signal))[0].node, 'node3')
        })

        it('does nothing without the losses, the name and the plan that was seen', async (): Promise<void> => {
            fill(pod({name: 'lonely', node: 'node2'}))
            world.kubernetes.volumes.push(localVolume('pvc-1', 'node2', 'data'))
            await assert.rejects(supervisor.order('node2', 'node.remove', {allow: ['unmanaged']}), {errno: 'E_NOT_CONFIRMED', message: /localVolumes/})
            await assert.rejects(supervisor.order('node2', 'node.remove', {confirm: ''}), {errno: 'E_NOT_CONFIRMED'})
            const plan: Plan = await supervisor.lifecycle.planRemoval('node2', 'node.remove', signal)
            world.kubernetes.volumes.push(localVolume('pvc-2', 'node2', 'more'))
            await assert.rejects(supervisor.order('node2', 'node.remove', {plan: plan.hash}), {errno: 'E_PLAN_CHANGED'})
            await assert.rejects(supervisor.order('node9'), {errno: 'E_NODE_UNKNOWN'})
            assert.deepStrictEqual([supervisor.operations.of('node2'), world.calls, world.kubernetes.calls], [undefined, [], []])
            assert.strictEqual((await settled(await supervisor.order('node2'))).state, 'succeeded')
        })

        it('deletes the claims an operator has copies of elsewhere, and the pods that wait for them, and leaves the others alone', async (): Promise<void> => {
            const waiting = (name: string, claim: string, owner?: string): KubeObject => {
                const made: KubeObject = pod({name: name, node: '', ...owner ? {owner: owner} : {}})
                return {...made, spec: {...made.spec, nodeName: undefined, volumes: [{persistentVolumeClaim: {claimName: claim}}]}}
            }
            const DB: [string, string, string] = ['postgresql.cnpg.io/v1', 'Cluster', 'db']
            fill(waiting('db-1', 'db-1', 'Cluster/db'), waiting('alone', 'db-1'), waiting('mysql-0', 'mysql', 'StatefulSet/mysql'))
            const [mine, copy, mysql] = [localVolume('pvc-1', 'node2', 'db-1'), localVolume('pvc-2', 'node1', 'db-2'), localVolume('pvc-3', 'node2', 'mysql')]
            world.kubernetes.volumes.push(mine, copy, mysql)
            world.kubernetes.claims.push(claimOf(mine, DB), claimOf(copy, DB), claimOf(mysql))
            world.kubernetes.held.set('shop/db-1', 2)
            const plan: Plan = await supervisor.lifecycle.planRemoval('node2', 'node.remove', signal)
            const told = (code: string): string[] | undefined => plan.findings.find((finding: Finding): boolean => finding.code === code)?.items?.map(({name}): string => name)
            assert.deepStrictEqual([told('VOLUMES_LOST'), told('CLAIMS_RENEWED'), told('CLAIMS_STAY')], [['db-1', 'mysql'], ['db-1'], ['mysql']])
            assert.strictEqual((await settled(await supervisor.order('node2'))).state, 'succeeded')
            assert.deepStrictEqual(world.kubernetes.calls.filter((call: string): boolean => /claim|volume|pod/.test(call)), ['delete claim db-1', 'delete volume pvc-1', 'delete pod db-1'])
            assert.deepStrictEqual(world.kubernetes.volumes.map(({metadata}: KubeObject): string => metadata.name), ['pvc-2', 'pvc-3'])
        })

        it('looks at who has ordered it once more, at the last moment', async (): Promise<void> => {
            let seen: Plan | undefined
            const vouch = (plan: Plan): void => {
                seen = plan
                throw new Error('the session has ended')
            }
            await assert.rejects(supervisor.order('node2', 'node.remove', {vouch: vouch}), /the session has ended/)
            await assert.rejects(supervisor.lifecycle.add({}, 2, 'agent', BY, {vouch: vouch}, signal), /the session has ended/)
            assert.strictEqual(seen?.kind, 'node.add')
            assert.deepStrictEqual([supervisor.operations.of('node2'), names(), world.calls, world.kubernetes.calls], [undefined, ['node1', 'node2'], [], []])
            //Not before the plan is there: what is refused for another reason is refused for that
            seen = undefined
            await assert.rejects(supervisor.order('node2', 'node.remove', {vouch: vouch, plan: 'old'}), {errno: 'E_PLAN_CHANGED'})
            assert.strictEqual(seen, undefined)
        })

        it('asks about what came after the plan', async (): Promise<void> => {
            fill(pod({name: 'web-1', node: 'node2', owner: 'ReplicaSet/web'}))
            const patch = world.kubernetes.patch.bind(world.kubernetes)
            world.kubernetes.patch = async (target: string, changes: object): Promise<void> => {
                await patch(target, changes)
                if (!world.kubernetes.podsOf('node2').includes('lonely')) fill(pod({name: 'lonely', node: 'node2'}))
            }
            const operation: Operation = await supervisor.order('node2')
            await until((): boolean => operation.state === 'waiting')
            assert.deepStrictEqual([operation.waitingFor?.code, operation.waitingFor?.params, operation.choices], ['WAIT_NEW_LOSSES', {losses: 'unmanaged:shop/lonely'}, ['force', 'cancel']])
            assert.deepStrictEqual(world.kubernetes.podsOf('node2').sort(), ['lonely', 'web-1'])
            await supervisor.operations.decide(operation.id, 'force')
            assert.strictEqual((await settled(operation)).state, 'succeeded')
        })

        it('waits for a budget, then asks, and goes on by itself when the budget allows it', async (): Promise<void> => {
            fill(pod({name: 'web-1', node: 'node2', owner: 'ReplicaSet/web', labels: {app: 'web'}}))
            world.kubernetes.budgets.push(budget('web', 'web', 0))
            const operation: Operation = await supervisor.order('node2')
            await until((): boolean => operation.state === 'waiting')
            assert.deepStrictEqual([operation.waitingFor?.code, operation.waitingFor?.params, operation.choices], ['WAIT_BUDGET', {pods: 'shop/web-1', count: 1}, ['continue', 'force', 'cancel']])
            assert.match(operation.waitingFor!.raw!, /disruption budget/)
            await supervisor.operations.decide(operation.id, 'continue')
            await until((): boolean => operation.state === 'running')
            await until((): boolean => operation.state === 'waiting')
            world.kubernetes.budgets[0].status!.disruptionsAllowed = 1
            assert.strictEqual((await settled(operation)).state, 'succeeded')
            assert.ok(world.kubernetes.calls.includes('evict web-1'))
        })

        it('ends the pods that nothing makes again last', async (): Promise<void> => {
            fill(pod({name: 'lonely', node: 'node2'}), pod({name: 'web-1', node: 'node2', owner: 'ReplicaSet/web', labels: {app: 'web'}}))
            world.kubernetes.budgets.push(budget('web', 'web', 0))
            const operation: Operation = await supervisor.order('node2')
            await until((): boolean => operation.state === 'waiting')
            assert.deepStrictEqual(world.kubernetes.podsOf('node2').sort(), ['lonely', 'web-1'])
            world.kubernetes.budgets[0].status!.disruptionsAllowed = 1
            assert.strictEqual((await settled(operation)).state, 'succeeded')
            assert.deepStrictEqual(world.kubernetes.calls.filter((call: string): boolean => call.startsWith('evict')), ['evict web-1', 'evict lonely'])
        })

        it('deletes the pods against their budget only when a person says so', async (): Promise<void> => {
            fill(pod({name: 'web-1', node: 'node2', owner: 'ReplicaSet/web', labels: {app: 'web'}}), pod({name: 'lonely', node: 'node2'}))
            world.kubernetes.budgets.push(budget('one', 'web', 1), budget('two', 'web', 1))
            const operation: Operation = await supervisor.order('node2')
            await until((): boolean => operation.state === 'waiting')
            assert.ok(!world.kubernetes.calls.includes('delete pod web-1'))
            await supervisor.operations.decide(operation.id, 'force')
            assert.strictEqual((await settled(operation)).state, 'succeeded')
            assert.ok(world.kubernetes.calls.includes('delete pod web-1'))
            assert.ok(!world.kubernetes.calls.includes('delete pod lonely') && world.kubernetes.calls.includes('evict lonely'))
            assert.match((await supervisor.operations.logOf(operation.id)).text, /shop\/web-1: misconfigured: [\s\S]*shop\/web-1: deleted, against its budget/)
        })

        it('leaves a pod behind that does not end only when a person says so', async (): Promise<void> => {
            fill(pod({name: 'web-1', node: 'node2', owner: 'ReplicaSet/web', stuck: true}))
            const operation: Operation = await supervisor.order('node2')
            await until((): boolean => operation.state === 'waiting')
            assert.strictEqual(operation.waitingFor?.code, 'WAIT_PODS')
            await supervisor.operations.decide(operation.id, 'force')
            assert.strictEqual((await settled(operation)).state, 'succeeded')
        })

        it('is taken back until the disk is deleted: the node is what it was', async (): Promise<void> => {
            const node: KubeObject = world.kubernetes.nodes.get('node2')!
            node.metadata.labels = {...node.metadata.labels, disk: 'ssd'}
            node.spec = {taints: [{key: 'dedicated', value: 'db', effect: 'NoSchedule'}, {key: 'node.kubernetes.io/unschedulable', effect: 'NoSchedule'}]}
            fill(pod({name: 'web-1', node: 'node2', owner: 'ReplicaSet/web'}))
            const cases: [string, () => boolean][] = [
                ['evict', (): boolean => world.kubernetes.waiting.has('evict')],
                ['delete node', (): boolean => world.kubernetes.waiting.has('delete node')],
                //The node has left the cluster already: it registers again, with nothing of what it had
                ['delete secret', (): boolean => world.kubernetes.waiting.has('delete secret')]
            ]
            for (const [call, reached] of cases) {
                world.kubernetes.stuck.add(call)
                const operation: Operation = await supervisor.order('node2')
                await until(reached)
                world.kubernetes.stuck.clear()
                await supervisor.operations.decide(operation.id, 'cancel')
                assert.strictEqual((await settled(operation)).state, 'cancelled')
                const after: KubeObject = world.kubernetes.nodes.get('node2')!
                assert.deepStrictEqual([after.spec, after.metadata.labels?.disk, after.metadata.annotations], [{taints: [{key: 'dedicated', value: 'db', effect: 'NoSchedule'}]}, 'ssd', {}], call)
                assert.deepStrictEqual([supervisor.view('node2').operation, supervisor.view('node2').machine?.state, world.disks.has('node2')], [null, 'running', true], call)
            }
        })

        it('starts the machine again when it was about to go off', async (): Promise<void> => {
            world.stuck.add('node2:off')
            const operation: Operation = await supervisor.order('node2')
            await until((): boolean => world.calls.includes('node2:off'))
            await supervisor.operations.decide(operation.id, 'cancel')
            await sleep(20)
            assert.strictEqual(operation.state, 'cancelling')
            world.release('node2:off')
            assert.strictEqual((await settled(operation)).state, 'cancelled')
            assert.strictEqual(supervisor.view('node2').machine?.state, 'running')
            assert.ok(world.calls.includes('node2:start'))
        })

        it('waits for a Kubernetes that does not answer, and can be taken back once it does', async (): Promise<void> => {
            world.stuck.add('node2:off')
            const operation: Operation = await supervisor.order('node2')
            await until((): boolean => world.calls.includes('node2:off'))
            await restart()
            world.kubernetes.down = true
            await supervisor.operations.decide(operation.id, 'continue')
            await until((): boolean => supervisor.operations.get(operation.id).waitingFor?.code === 'WAIT_API')
            assert.ok(world.disks.has('node2'))
            await supervisor.operations.decide(operation.id, 'cancel')
            await until((): boolean => supervisor.operations.get(operation.id).waitingFor?.code === 'WAIT_API')
            assert.strictEqual(supervisor.operations.get(operation.id).state, 'cancelling')
            world.kubernetes.down = false
            assert.strictEqual((await settled(operation)).state, 'cancelled')
            assert.strictEqual(supervisor.view('node2').machine?.state, 'running')
        })

        it('removes a node whose API does not answer only with that accepted, and forgets it once it does', async (): Promise<void> => {
            world.kubernetes.down = true
            await assert.rejects(supervisor.order('node2', 'node.remove', {allow: []}), {errno: 'E_NOT_CONFIRMED', message: /clusterDown/})
            const operation: Operation = await supervisor.order('node2')
            await until((): boolean => operation.waitingFor?.code === 'WAIT_API')
            assert.deepStrictEqual([states(operation), world.disks.has('node2'), world.calls], ['drpp', true, ['node2:off']])
            world.kubernetes.down = false
            assert.strictEqual((await settled(operation)).state, 'succeeded')
            assert.deepStrictEqual([names(), [...world.kubernetes.nodes.keys()]], [['node1'], ['node1']])
        })

        //The container ends in each step of a removal, and is started again
        const steps: [StepCode, () => void, () => boolean][] = [
            ['cordon', (): unknown => world.kubernetes.stuck.add('patch'), (): boolean => world.kubernetes.waiting.has('patch')],
            ['drain', (): void => {
                fill(pod({name: 'web-1', node: 'node2', owner: 'ReplicaSet/web', labels: {app: 'web'}}))
                world.kubernetes.stuck.add('evict')
            }, (): boolean => world.kubernetes.waiting.has('evict')],
            ['powerOff', (): unknown => world.stuck.add('node2:off'), (): boolean => world.calls.includes('node2:off')],
            ['leaveCluster', (): unknown => world.kubernetes.stuck.add('delete secret'), (): boolean => world.kubernetes.waiting.has('delete secret')]
        ]
        for (const [code, block, reached] of steps) it(`waits for a decision after an end in the step ${code}`, async (): Promise<void> => {
            block()
            const operation: Operation = await supervisor.order('node2')
            await until(reached)
            world.kubernetes.stuck.clear()
            await restart()
            const after: Operation = supervisor.operations.get(operation.id)
            assert.deepStrictEqual([after.state, after.choices], ['interrupted', ['continue', 'restore']])
            //One that was powered off stays off. The others run, and take no pods
            assert.strictEqual(supervisor.view('node2').machine?.state, ['powerOff', 'leaveCluster'].includes(code) ? 'stopped' : 'running')
            //Whatever Kubernetes still says of one that is off
            await until((): boolean => !!supervisor.view('node2').kubernetes)
            assert.strictEqual(supervisor.view('node2').kubernetes?.ready, !['powerOff', 'leaveCluster'].includes(code))
            assert.ok(world.disks.has('node2'))
            await assert.rejects(supervisor.order('node2', 'node.remove'), {errno: 'E_BUSY'})
            await supervisor.operations.decide(operation.id, 'restore')
            assert.strictEqual((await settled(operation)).state, 'cancelled')
            assert.deepStrictEqual([supervisor.view('node2').machine?.state, supervisor.view('node2').can.remove.allowed], ['running', true])
            await until((): boolean => supervisor.view('node2').kubernetes?.schedulable === true)
            assert.strictEqual((await settled(await supervisor.order('node2'))).state, 'succeeded')
        })

        it('does not keep the other nodes from being powered off when it hangs', async (): Promise<void> => {
            world.stopPatience = 300
            await restart()
            world.stuck.add('node2:delete')
            await supervisor.order('node2')
            await until((): boolean => world.calls.includes('node2:delete'))
            assert.strictEqual(supervisor.view('node1').machine?.state, 'running')
            assert.strictEqual(await supervisor.reconciler.end(), false, 'the stop is not clean')
            assert.strictEqual(supervisor.view('node1').machine?.state, 'stopped')
        })

        it('finishes by itself a deletion that had begun', async (): Promise<void> => {
            world.stuck.add('node2:delete')
            const operation: Operation = await supervisor.order('node2')
            await until((): boolean => world.calls.includes('node2:delete'))
            //The power goes: nothing is told to end
            supervisor.abandon()
            world.stuck.clear()
            world.calls.length = 0
            //The machine of the server lost its power too, and its database what it had confirmed last
            world.kubernetes.register('node2')
            await up()
            assert.strictEqual((await settled(operation)).state, 'succeeded')
            assert.deepStrictEqual([...world.kubernetes.nodes.keys()], ['node1'])
            assert.deepStrictEqual(world.calls.filter((call: string): boolean => call.startsWith('node2')), ['node2:delete', 'node2:forget'])
            assert.deepStrictEqual([names(), world.disks.has('node2')], [['node1'], false])
        })
    })

    describe('rebuilding', (): void => {
        beforeEach(async (): Promise<void> => {
            await up()
            world.calls.length = 0
            world.kubernetes.calls.length = 0
        })

        it('moves the pods away, and gives the new node what the former one had', async (): Promise<void> => {
            world.kubernetes.nodes.get('node2')!.metadata.labels!.disk = 'ssd'
            world.kubernetes.pods.push(pod({name: 'web-1', node: 'node2', owner: 'ReplicaSet/web'}))
            const operation: Operation = await settled(await supervisor.order('node2', 'node.rebuild'))
            assert.strictEqual(operation.state, 'succeeded')
            assert.ok(world.calls.indexOf('node2:off') < world.calls.indexOf('node2:delete') && world.calls.indexOf('node2:delete') < world.calls.indexOf('node2:disk'))
            assert.deepStrictEqual(world.kubernetes.podsOf('node1'), ['web-1-again'])
            const {metadata, spec} = world.kubernetes.nodes.get('node2')!
            assert.deepStrictEqual([metadata.labels?.disk, spec?.unschedulable], ['ssd', undefined])
            assert.strictEqual(supervisor.registry.vm('node2').vm.index, 2)
        })

        it('touches nothing when the files cannot be had', async (): Promise<void> => {
            world.broken.set('files', new Error('no route to host'))
            const operation: Operation = await settled(await supervisor.order('node2', 'node.rebuild'))
            assert.deepStrictEqual([operation.state, operation.error?.raw, operation.choices], ['failed', 'no route to host', ['retry', 'restore']])
            assert.deepStrictEqual([world.kubernetes.calls, world.disks.has('node2'), supervisor.view('node2').machine?.state], [[], true, 'running'])
            await supervisor.operations.decide(operation.id, 'restore')
            assert.strictEqual((await settled(operation)).state, 'cancelled')
            assert.strictEqual(supervisor.view('node2').installation, 'installed')
        })

        it('is a failed node like any other when it goes wrong after the disk', async (): Promise<void> => {
            world.broken.set('node2:copy', new StepException('E_COPY', 'no'))
            const operation: Operation = await settled(await supervisor.order('node2', 'node.rebuild'))
            assert.deepStrictEqual([operation.state, operation.choices], ['failed', undefined])
            assert.deepStrictEqual([supervisor.view('node2').installation, supervisor.view('node2').failure?.code], ['failed', 'E_COPY'])
            world.broken.clear()
            assert.strictEqual((await settled(await supervisor.order('node2'))).state, 'succeeded')
            assert.deepStrictEqual(names(), ['node1'])
        })

        it('goes on after an end between the disks, and not in the middle of the installation', async (): Promise<void> => {
            world.stuck.add('node2:disk')
            const operation: Operation = await supervisor.order('node2', 'node.rebuild')
            await until((): boolean => world.calls.includes('node2:disk'))
            //The power goes: nothing is told to end
            supervisor.abandon()
            world.stuck.clear()
            world.stuck.add('node2:copy')
            world.calls.length = 0
            await up('waiting')
            await until((): boolean => world.calls.includes('node2:copy'))
            await restart()
            assert.deepStrictEqual([supervisor.operations.get(operation.id).state, supervisor.view('node2').failure?.code], ['failed', 'E_INTERRUPTED'])
            assert.ok(!world.calls.includes('node2:start'))
        })
    })

    describe('a machine of somebody', (): void => {
        const NAME: string = 'lan-box'

        /**
         * In the cluster, or added by half, as its record and its key say
         */
        const join = async (complete: boolean = true): Promise<void> => {
            await supervisor.registry.addExternal({name: NAME, role: 'agent', architecture: 'aarch64', external: {host: '192.168.1.20', port: 22, machineId: 'bbbb', os: 'Ubuntu', tailnet: {address: '100.64.0.3', nodeKey: 'nodekey:x'}}}, BY)
            mkdirSync(`${storage}/nodes/${NAME}`, {recursive: true})
            writeFileSync(`${storage}/nodes/${NAME}/ssh_key`, 'a key')
            if (!complete) return
            world.kubernetes.register(NAME)
            await supervisor.registry.recordInstallation(NAME, 'complete')
        }

        it('is left alone by a restart: it has no machine to start and no disk to miss', async (): Promise<void> => {
            await up()
            await join()
            await restart()
            await until((): boolean => supervisor.view(NAME).kubernetes?.ready === true)
            const {installation, failure, machine, can} = supervisor.view(NAME)
            assert.deepStrictEqual([installation, failure, machine], ['installed', undefined, null])
            assert.deepStrictEqual([can.power.allowed, can.rebuild.allowed, can.remove.allowed, can.console.allowed], [false, false, true, true])
            assert.deepStrictEqual(world.calls.filter((call: string): boolean => call.startsWith(NAME)), [])
        })

        it('is never started nor rebuilt', async (): Promise<void> => {
            await up()
            await join()
            await assert.rejects(supervisor.lifecycle.start(NAME, BY), {errno: 'E_EXTERNAL'})
            await assert.rejects(supervisor.lifecycle.install(NAME, BY), {errno: 'E_EXTERNAL'})
            await assert.rejects(supervisor.order(NAME, 'node.rebuild'), {errno: 'E_EXTERNAL'})
            assert.strictEqual(supervisor.operations.of(NAME), undefined)
        })

        it('is removed by unregistering it, also when the supervisor ends in the middle', async (): Promise<void> => {
            await up()
            await join()
            world.stuck.add(`${NAME}:leaveTailnet`)
            const operation: Operation = await supervisor.order(NAME)
            await until((): boolean => world.calls.includes(`${NAME}:leaveTailnet`))
            assert.ok(!world.kubernetes.nodes.has(NAME))
            assert.strictEqual(supervisor.operations.get(operation.id).cancellable, false, 'no way back once it is unregistered')
            await restart()
            assert.strictEqual((await settled(operation)).state, 'succeeded', 'its record was read, and what had begun is finished')
            assert.ok(!names().includes(NAME))
            assert.ok(!existsSync(`${storage}/nodes/${NAME}`), 'its key is gone')
            assert.deepStrictEqual(world.calls.filter((call: string): boolean => call.startsWith(NAME)), [`${NAME}:leaveTailnet`], 'nothing is done on the machine')
        })

        it('is reported when adding it was cut off', async (): Promise<void> => {
            await up()
            await join(false)
            await restart()
            assert.deepStrictEqual([supervisor.view(NAME).installation, supervisor.view(NAME).failure?.code], ['failed', 'E_INTERRUPTED'])
            assert.strictEqual(supervisor.view(NAME).can.remove.allowed, true)
        })
    })

    describe('several servers', (): void => {
        beforeEach((): Promise<unknown> => up())

        const addServer = async (): Promise<void> => {
            const [operation] = await supervisor.lifecycle.add({}, 1, 'server', BY, {}, signal)
            assert.ok(operation.steps.some(({code}: OperationStep): boolean => code === 'waitServer'), 'it joins the one that is there')
            assert.strictEqual((await settled(operation)).state, 'succeeded')
        }

        it('lets the server move: another one is added, then the first one goes', async (): Promise<void> => {
            await assert.rejects(supervisor.order('node1'), {errno: 'E_ONLY_SERVER'})
            await addServer()
            assert.strictEqual(supervisor.registry.joinAddress('node3'), '10.89.0.11')
            assert.deepStrictEqual([supervisor.view('node1').can.remove.allowed, supervisor.view('node3').can.remove.allowed], [true, true])
            assert.strictEqual((await settled(await supervisor.order('node1'))).state, 'succeeded')
            assert.deepStrictEqual([names(), supervisor.registry.server?.name], [['node2', 'node3'], 'node3'])
            await until((): boolean => world.located === '10.89.0.13' && world.forwarded.at(-1) === '10.89.0.13')
            await assert.rejects(supervisor.order('node3'), {errno: 'E_ONLY_SERVER'}, 'now it is the only one')
            await restart()
            assert.deepStrictEqual([supervisor.failure, supervisor.view('node2').kubernetes?.ready], [undefined, true])
        })

        it('turns to another server when the one at hand does not answer, and stays there', async (): Promise<void> => {
            await addServer()
            assert.strictEqual(supervisor.registry.server?.name, 'node1')
            world.silent.add('10.89.0.11')
            await until((): boolean => world.located === '10.89.0.13' && world.forwarded.at(-1) === '10.89.0.13')
            assert.deepStrictEqual([supervisor.registry.server?.name, supervisor.registry.joinAddress('node2')], ['node3', '10.89.0.13'])
            //Back again, it is no reason to turn once more
            world.silent.clear()
            await sleep(80)
            assert.strictEqual(supervisor.registry.server?.name, 'node3')
            world.silent.add('10.89.0.13').add('10.89.0.11')
            await sleep(80)
            assert.strictEqual(supervisor.registry.server?.name, 'node3', 'none answers: there is nothing to turn to')
        })

        it('can be joined again once it was built anew', async (): Promise<void> => {
            await addServer()
            assert.strictEqual((await settled(await supervisor.order('node3', 'node.rebuild'))).state, 'succeeded')
            assert.strictEqual(supervisor.registry.joinAddress('node1'), '10.89.0.13')
        })

        it('goes on when the disk of one of two is gone', async (): Promise<void> => {
            await addServer()
            world.disks.delete('node1')
            await restart()
            assert.deepStrictEqual([supervisor.failure, supervisor.view('node1').failure?.code, supervisor.registry.server?.name], [undefined, 'E_DISK_GONE', 'node3'])
        })

        it('ends with the last node, and can begin anew', async (): Promise<void> => {
            assert.strictEqual((await settled(await supervisor.order('node2'))).state, 'succeeded')
            const plan: Plan = await supervisor.lifecycle.planRemoval('node1', 'node.remove', signal)
            assert.deepStrictEqual([plan.startable, plan.findings.find(({level}: Finding): boolean => level === 'loss')?.code, plan.confirm], [true, 'CLUSTER_LOST', 'typed'])
            assert.strictEqual((await settled(await supervisor.order('node1'))).state, 'succeeded')
            await until((): boolean => world.calls.includes('kubeconfig:forget') && world.forwarded.at(-1) === 'nowhere')
            const [operation] = await supervisor.lifecycle.add({}, 1, 'server', BY, {}, signal)
            assert.deepStrictEqual([(await settled(operation)).state, operation.node], ['succeeded', 'node3'])
        })

        it('has no favourite kind: the server may be a machine of somebody', async (): Promise<void> => {
            await supervisor.registry.addExternal({name: 'cloud', role: 'server', architecture: 'x86_64', external: {host: '203.0.113.20', port: 22, machineId: 'cccc', os: 'Debian', tailnet: {address: '100.64.0.9', nodeKey: 'nodekey:y'}}}, BY)
            world.kubernetes.register('cloud')
            await supervisor.registry.recordInstallation('cloud', 'complete')
            assert.strictEqual((await settled(await supervisor.order('node1'))).state, 'succeeded')
            assert.strictEqual(supervisor.registry.joinAddress('node9'), '100.64.0.9')
            await until((): boolean => world.located === '100.64.0.9' && world.forwarded.at(-1) === '100.64.0.9')
            await restart()
            assert.deepStrictEqual([supervisor.failure, supervisor.registry.server?.name], [undefined, 'cloud'])
        })
    })

    describe('the structure', (): void => {
        beforeEach((): Promise<unknown> => up())

        const apply = async (changes: StructureChange[], confirm?: string, allow: string[] = []): Promise<Operation[]> => {
            const {hash} = await supervisor.structure.plan(changes, signal)
            return supervisor.structure.apply(changes, {by: BY, plan: hash, allow: allow, ...confirm === undefined ? {} : {confirm: confirm}}, signal)
        }

        const roles = (): string[] => supervisor.registry.nodes.map(({name, role}: NodeRecord): string => `${name} ${role}`)

        const blockers = ({findings, parts}: StructurePlan): string[] => [...findings, ...parts.flatMap(({plan}): Finding[] => plan.findings)].filter(({level}: Finding): boolean => level === 'blocker').map(({code}: Finding): string => code)

        it('moves the server to another node, in one order', async (): Promise<void> => {
            //Sent the wrong way round: what takes the former server away comes last all the same
            const operations: Operation[] = await apply([{do: 'role', node: 'node1', role: 'agent'}, {do: 'role', node: 'node2', role: 'server'}])
            assert.deepStrictEqual(operations.map(({kind, node}: Operation): unknown[] => [kind, node]), [['node.role', 'node2'], ['node.role', 'node1']])
            for (const operation of operations) assert.strictEqual((await settled(operation)).state, 'succeeded', operation.error?.raw)
            assert.deepStrictEqual(roles(), ['node1 agent', 'node2 server'])
            const calls: string[] = world.calls.filter((call: string): boolean => /:(server|agent)$/.test(call))
            assert.deepStrictEqual(calls, ['node2:server', 'node1:agent'])
            //The new server forgets whom it joined: with that it would join again by itself once it was taken out of etcd
            assert.ok(world.calls.includes('node2:forget join'))
            assert.ok(world.kubernetes.calls.includes('etcd leaves node1'))
            //k3s would not take it out of etcd a second time with the name it had there
            const {labels, annotations} = world.kubernetes.nodes.get('node1')!.metadata
            assert.deepStrictEqual(Object.keys({...labels, ...annotations}).filter((key: string): boolean => /etcd|control-plane/.test(key)), [])
            await until((): boolean => world.located === '10.89.0.12' && world.forwarded.at(-1) === '10.89.0.12')
            //And back: it is a server like any other then
            for (const operation of await apply([{do: 'role', node: 'node1', role: 'server'}, {do: 'role', node: 'node2', role: 'agent'}])) assert.strictEqual((await settled(operation)).state, 'succeeded')
            assert.deepStrictEqual(roles(), ['node1 server', 'node2 agent'])
        })

        it('replaces the server by a new node, and waits for it before the former one goes', async (): Promise<void> => {
            world.broken.set('node3:ready', new StepException('E_NOT_READY', 'not ready'))
            const [added, removed] = await apply([{do: 'remove', node: 'node1'}, {do: 'add', role: 'server', count: 1}])
            assert.deepStrictEqual([added.kind, removed.kind], ['node.add', 'node.remove'])
            assert.strictEqual((await settled(added)).state, 'failed')
            //Nothing decides by itself to remove the only server that works
            await until((): boolean => removed.state === 'interrupted')
            assert.deepStrictEqual([removed.waitingFor?.code, removed.choices, removed.cancellable, world.disks.has('node1')], ['WAIT_BEFORE', ['continue'], true, true])
            await supervisor.operations.decide(removed.id, 'cancel')
            assert.strictEqual((await settled(removed)).state, 'cancelled')
            assert.deepStrictEqual([supervisor.registry.server?.name, supervisor.operations.of('node1')], ['node1', undefined])
            world.broken.clear()
            for (const operation of await apply([{do: 'remove', node: 'node3'}, {do: 'add', role: 'server', count: 1}, {do: 'remove', node: 'node1'}])) assert.strictEqual((await settled(operation)).state, 'succeeded')
            assert.deepStrictEqual(roles(), ['node2 agent', 'node4 server'])
        })

        it('lets go of a node whose new role does not come up: it is one that was not finished', async (): Promise<void> => {
            world.broken.set('node2:server', new StepException('E_INSTALL', 'the port is taken'))
            const [operation] = await apply([{do: 'role', node: 'node2', role: 'server'}])
            assert.deepStrictEqual([(await settled(operation)).state, operation.choices, supervisor.operations.of('node2')], ['failed', undefined, undefined])
            const {role, installation, failure} = supervisor.registry.get('node2')
            assert.deepStrictEqual([role, installation, failure?.code], ['server', 'pending', 'E_INSTALL'])
            assert.strictEqual(supervisor.registry.server?.name, 'node1', 'nobody joins it')
            world.broken.clear()
            assert.strictEqual((await settled(await supervisor.order('node2', 'node.rebuild'))).state, 'succeeded')
            assert.deepStrictEqual(roles(), ['node1 server', 'node2 server'])
        })

        it('never takes a server off while nobody can say whether it is out of etcd', async (): Promise<void> => {
            for (const operation of await apply([{do: 'role', node: 'node2', role: 'server'}])) await settled(operation)
            world.kubernetes.down = true
            for (const kind of ['node.remove', 'node.rebuild'] as const) {
                const plan: Plan = await supervisor.lifecycle.planRemoval('node1', kind, signal)
                assert.deepStrictEqual([plan.startable, plan.findings.map(({code}: Finding): string => code)], [false, ['SERVER_API_SILENT']], kind)
            }
        })

        it('starts again when the first server was given up and others still wait', async (): Promise<void> => {
            for (const operation of await apply([{do: 'remove', node: 'node1'}, {do: 'remove', node: 'node2'}], 'node1', ['node1/cluster'])) await settled(operation)
            world.stuck.add('files')
            const [server, agent] = await apply([{do: 'add', role: 'server', count: 1}, {do: 'add', role: 'agent', count: 1}])
            await until((): boolean => world.calls.filter((call: string): boolean => call === 'files').length > 1)
            await supervisor.operations.decide(server.id, 'cancel')
            await settled(server)
            world.stuck.clear()
            assert.deepStrictEqual(names(), [agent.node])
            await restart('empty')
            assert.deepStrictEqual([supervisor.failure, names()], [undefined, [agent.node]])
        })

        it('says what cannot be done, and changes nothing then', async (): Promise<void> => {
            const refused: [StructureChange[], string[]][] = [
                [[{do: 'remove', node: 'node1'}], ['NO_SERVER_LEFT', 'ONLY_SERVER']],
                [[{do: 'role', node: 'node1', role: 'agent'}], ['NO_SERVER_LEFT', 'ONLY_SERVER']],
                [[{do: 'role', node: 'node2', role: 'server'}, {do: 'remove', node: 'node2'}], ['NODE_TWICE']],
                [[{do: 'role', node: 'node2', role: 'agent'}], ['ROLE_SAME']],
                [[{do: 'resize', node: 'node2', cpus: 2, memory: 2048, disk: '10G'}], ['DISK_SHRINKS']],
                [[{do: 'resize', node: 'node2', cpus: 2, memory: 2048, disk: '20G'}], ['SIZE_SAME']]
            ]
            for (const [changes, codes] of refused) {
                const plan: StructurePlan = await supervisor.structure.plan(changes, signal)
                assert.deepStrictEqual([plan.startable, blockers(plan)], [false, codes], JSON.stringify(changes))
                await assert.rejects(supervisor.structure.apply(changes, {by: BY, plan: plan.hash, allow: []}, signal), {errno: 'E_REFUSED'})
            }
            assert.strictEqual(supervisor.operations.of('node1') ?? supervisor.operations.of('node2'), undefined)
            await assert.rejects(supervisor.structure.apply([{do: 'role', node: 'node2', role: 'server'}], {by: BY, plan: '0000000000000000', allow: []}, signal), {errno: 'E_PLAN_CHANGED'})
        })

        it('gives a node more, and loses nothing that runs on it', async (): Promise<void> => {
            await apply([{do: 'add', role: 'agent', count: 1}]).then(([added]): Promise<Operation> => settled(added))
            world.kubernetes.pods.push(pod({name: 'web', node: 'node2', owner: 'ReplicaSet/web'}), pod({name: 'alone', node: 'node2'}))
            const [operation] = await apply([{do: 'resize', node: 'node2', cpus: 4, memory: 4096, disk: '40G'}])
            assert.deepStrictEqual(operation.steps.map(({code}: OperationStep): StepCode => code), ['cordon', 'drain', 'powerOff', 'resize', 'start', 'reach', 'waitReady'])
            assert.strictEqual((await settled(operation)).state, 'succeeded', operation.error?.raw)
            const {cpus, memory, disk} = supervisor.registry.vm('node2').vm
            assert.deepStrictEqual([cpus, memory, disk], [4, 4096, '40G'])
            assert.ok(world.calls.includes('node2:grow 40G'))
            //What nothing makes again was left where it is
            assert.deepStrictEqual(world.kubernetes.podsOf('node2'), ['alone'])
            assert.deepStrictEqual([world.kubernetes.nodes.get('node2')!.spec!.unschedulable ?? false, supervisor.registry.get('node2').leaving], [false, undefined])
        })

        it('resizes the only server where it is, with nobody to take its pods', async (): Promise<void> => {
            world.kubernetes.pods.push(pod({name: 'web', node: 'node2', owner: 'ReplicaSet/web'}))
            world.kubernetes.nodes.get('node2')!.spec!.unschedulable = true
            const plan: StructurePlan = await supervisor.structure.plan([{do: 'resize', node: 'node1', cpus: 4, memory: 2048, disk: '20G'}], signal)
            assert.ok(plan.parts[0].plan.findings.some(({code}: Finding): boolean => code === 'API_PAUSES'))
            assert.deepStrictEqual(plan.parts[0].plan.steps, ['powerOff', 'resize', 'start', 'reach', 'waitReady'])
            const [operation] = await apply([{do: 'resize', node: 'node1', cpus: 4, memory: 2048, disk: '20G'}])
            assert.strictEqual((await settled(operation)).state, 'succeeded', operation.error?.raw)
            assert.deepStrictEqual([supervisor.registry.server?.name, supervisor.registry.vm('node1').vm.cpus, supervisor.registry.get('node1').leaving], ['node1', 4, undefined])
        })

        it('gives back the former size when the machine does not come up with the new one', async (): Promise<void> => {
            world.broken.set('node2:start', new Error('cannot allocate memory'))
            const [operation] = await apply([{do: 'resize', node: 'node2', cpus: 4, memory: 65536, disk: '40G'}])
            assert.strictEqual((await settled(operation)).state, 'failed')
            assert.deepStrictEqual([operation.choices, supervisor.registry.vm('node2').vm.memory], [['retry', 'restore'], 65536])
            world.broken.clear()
            await supervisor.operations.decide(operation.id, 'restore')
            assert.strictEqual((await settled(operation)).state, 'cancelled')
            const {cpus, memory, disk} = supervisor.registry.vm('node2').vm
            assert.deepStrictEqual([cpus, memory, disk, supervisor.view('node2').kubernetes?.ready, supervisor.registry.get('node2').leaving], [2, 2048, '40G', true, undefined])
        })

        it('makes a cluster of several servers and agents in one order, and takes it all away again', async (): Promise<void> => {
            const all: StructureChange[] = [{do: 'remove', node: 'node1'}, {do: 'remove', node: 'node2'}]
            const plan: StructurePlan = await supervisor.structure.plan(all, signal)
            assert.deepStrictEqual([plan.startable, plan.confirm, plan.parts.map(({nodes}): string[] => nodes)], [true, 'node1', [['node2'], ['node1']]])
            await assert.rejects(apply(all, 'node1'), {errno: 'E_NOT_CONFIRMED'}, 'the loss was not accepted')
            await assert.rejects(apply(all, 'node2', ['node1/cluster']), {errno: 'E_NOT_CONFIRMED'}, 'another name was typed')
            for (const operation of await apply(all, 'node1', ['node1/cluster'])) assert.strictEqual((await settled(operation)).state, 'succeeded')
            assert.deepStrictEqual([names(), world.disks.size], [[], 0])
            const several: StructurePlan = await supervisor.structure.plan([{do: 'add', role: 'agent', count: 2}, {do: 'add', role: 'server', count: 3}], signal)
            assert.deepStrictEqual(several.parts.map(({nodes}): string[] => nodes), [['node3', 'node4', 'node5'], ['node6', 'node7']], 'the names they get')
            const operations: Operation[] = await apply([{do: 'add', role: 'agent', count: 2}, {do: 'add', role: 'server', count: 3}])
            assert.deepStrictEqual(operations.map(({node}: Operation): string | undefined => node), ['node3', 'node4', 'node5', 'node6', 'node7'])
            for (const operation of operations) assert.strictEqual((await settled(operation)).state, 'succeeded', operation.error?.raw)
            assert.deepStrictEqual(roles(), ['node3 server', 'node4 server', 'node5 server', 'node6 agent', 'node7 agent'])
            //etcd takes one new member at a time
            const installed: string[] = world.calls.filter((call: string): boolean => /^node[345]:(install|sync)$/.test(call))
            assert.deepStrictEqual(installed, ['node3:install', 'node3:sync', 'node4:install', 'node4:sync', 'node5:install', 'node5:sync'])
        })

        it('gives a new machine its address in the local network from the beginning', async (): Promise<void> => {
            const add = (lan: string, count: number = 1): StructureChange => ({do: 'add', role: 'agent', count: count, lan: lan})
            await assert.rejects(supervisor.structure.plan([add('192.168.1.9')], signal), {errno: 'E_LAN_TAKEN'})
            await assert.rejects(supervisor.structure.plan([add('192.168.1.60', 2)], signal), {errno: 'E_LAN_TAKEN'}, 'one address for two machines')
            await assert.rejects(supervisor.structure.plan([add('192.168.1.60'), add('192.168.1.60')], signal), {errno: 'E_LAN_TAKEN'})
            assert.deepStrictEqual(names(), ['node1', 'node2'], 'nothing was made')
            const operations: Operation[] = await apply([add('192.168.1.60'), {do: 'add', role: 'agent', count: 1}])
            for (const operation of operations) assert.strictEqual((await settled(operation)).state, 'succeeded', operation.error?.raw)
            assert.deepStrictEqual(operations.map(({node}: Operation): string | undefined => supervisor.registry.vm(node!).lan), ['192.168.1.60', undefined])
        })

        it('keeps the rest of a set waiting in its order after an end of the supervisor', async (): Promise<void> => {
            world.stuck.add('node2:server')
            const [first, second] = await apply([{do: 'role', node: 'node2', role: 'server'}, {do: 'role', node: 'node1', role: 'agent'}])
            await until((): boolean => world.calls.includes('node2:server'))
            world.stuck.clear()
            await restart()
            const of = (id: string): Operation => supervisor.operations.get(id)
            assert.strictEqual((await settled(of(first.id))).state, 'succeeded', 'the role was being changed: it goes on')
            assert.strictEqual(of(second.id).state, 'interrupted')
            await supervisor.operations.decide(second.id, 'continue')
            assert.strictEqual((await settled(of(second.id))).state, 'succeeded')
            assert.deepStrictEqual(roles(), ['node1 agent', 'node2 server'])
        })
    })

    describe('the disks', (): void => {
        it('starts nothing when the disk of the server is gone', async (): Promise<void> => {
            await up()
            world.disks.delete('node1')
            await restart()
            assert.match(supervisor.failure!, /The disk of node1, the server, is gone/)
            assert.ok(!world.calls.includes('node1:disk'))
        })

        it('reports an agent whose disk is gone, and makes it again only when asked to', async (): Promise<void> => {
            await up()
            world.disks.delete('node2')
            await restart()
            assert.deepStrictEqual([supervisor.view('node2').installation, supervisor.view('node2').failure?.code], ['failed', 'E_DISK_GONE'])
            assert.ok(!world.calls.includes('node2:disk'))
            await restart()
            assert.ok(!world.calls.includes('node2:disk'))
            assert.strictEqual((await settled(await supervisor.order('node2', 'node.rebuild'))).state, 'succeeded')
        })
    })

    describe('A cluster that has lost its majority', (): void => {
        const addServer = async (): Promise<Operation> => {
            const [operation] = await supervisor.lifecycle.add({}, 1, 'server', BY, {}, signal)
            return settled(operation)
        }

        const recover = async (name: string, changes: Partial<Confirmation> = {}): Promise<Operation> => {
            const plan: Plan = await supervisor.recovery.plan(name, signal)
            return supervisor.recovery.recover(name, {by: BY, plan: plan.hash, allow: plan.findings.flatMap(({allow}: Finding): string[] => allow ? [allow] : []), confirm: name, ...changes}, signal)
        }

        const codesOf = ({findings}: Plan, level?: Finding['level']): string[] => findings.filter((finding: Finding): boolean => !level || finding.level === level).map(({code}: Finding): string => code)

        const started = (name: string): boolean => world.calls.includes(`${name}:start`)

        beforeEach(async (): Promise<void> => {
            await up()
        })

        it('is recovered on the server a person chose: the other one is off and left out, with its disk', async (): Promise<void> => {
            await addServer()
            world.kubernetes.down = true
            const plan: Plan = await supervisor.recovery.plan('node1', signal)
            assert.deepStrictEqual([plan.startable, plan.confirm, plan.steps], [true, 'typed', ['stopServers', 'resetEtcd', 'waitReady']])
            assert.deepStrictEqual([codesOf(plan), plan.findings[0].items], [['SERVERS_LEFT_OUT', 'ROLE_RESTARTS'], [{name: 'node3', detail: {code: 'SERVER_ON'}}]])
            await assert.rejects(recover('node1', {confirm: 'node3'}), {errno: 'E_NOT_CONFIRMED'})
            await assert.rejects(recover('node1', {allow: []}), {errno: 'E_NOT_CONFIRMED'})
            await assert.rejects(recover('node1', {plan: 'another'}), {errno: 'E_PLAN_CHANGED'})
            const operation: Operation = await settled(await recover('node1'))
            assert.deepStrictEqual([operation.state, operation.kind, operation.node], ['succeeded', 'cluster.recover', 'node1'])
            const {installation, failure} = supervisor.registry.get('node3')
            assert.deepStrictEqual([installation, failure?.code, failure?.params, world.disks.has('node3')], ['pending', 'E_LEFT_OUT', {node: 'node1'}, true])
            assert.deepStrictEqual([supervisor.registry.server?.name, supervisor.registry.joinAddress('node2'), supervisor.registry.joinAddress('node1')], ['node1', '10.89.0.11', undefined])
            //It is never switched on again as it is
            await restart()
            assert.deepStrictEqual([supervisor.failure, started('node1'), started('node3')], [undefined, true, false])
            //What becomes of it is for a person to say, as for any node that is not finished
            assert.strictEqual((await settled(await supervisor.order('node3', 'node.rebuild'))).state, 'succeeded')
            assert.deepStrictEqual([supervisor.registry.get('node3').installation, supervisor.registry.joinAddress('node1')], ['complete', '10.89.0.13'])
            assert.ok(world.kubernetes.calls.includes('etcd leaves node3'))
        })

        it('is recovered on either server, and the one left out can be removed', async (): Promise<void> => {
            await addServer()
            world.kubernetes.down = true
            assert.strictEqual((await settled(await recover('node3'))).state, 'succeeded')
            assert.strictEqual(supervisor.registry.server?.name, 'node3')
            assert.ok(!codesOf(await supervisor.lifecycle.planRemoval('node1', 'node.remove', signal)).includes('JOINED_LATER'))
            assert.strictEqual((await settled(await supervisor.order('node1'))).state, 'succeeded')
            assert.deepStrictEqual(names(), ['node2', 'node3'])
        })

        it('is recovered only where that helps', async (): Promise<void> => {
            const blocked = async (name: string): Promise<string[]> => codesOf(await supervisor.recovery.plan(name, signal), 'blocker')
            await addServer()
            assert.deepStrictEqual(await blocked('node1'), ['RECOVER_NOT_NEEDED'], 'the API answers')
            assert.strictEqual(supervisor.view('node1').can.recover.allowed, false)
            await assert.rejects(recover('node1'), {errno: 'E_REFUSED'})
            world.kubernetes.down = true
            await supervisor.lifecycle.planRemoval('node2', 'node.remove', signal)
            assert.deepStrictEqual(['node1', 'node2', 'node3'].map((name: string): boolean => supervisor.view(name).can.recover.allowed), [true, false, true])
            assert.deepStrictEqual(await blocked('node2'), ['RECOVER_NOT_SERVER'])
            world.etcd = {leader: true, learner: false}
            assert.deepStrictEqual(await blocked('node1'), ['RECOVER_NOT_NEEDED'], 'etcd has its majority')
            world.etcd = {leader: false, learner: true}
            assert.deepStrictEqual(await blocked('node1'), ['RECOVER_INCOMPLETE'])
            world.etcd = {}
            assert.deepStrictEqual(await blocked('node1'), [], 'etcd does not run: nothing says that it has a majority')
            world.silence = 1000
            assert.deepStrictEqual(await blocked('node1'), ['RECOVER_TOO_EARLY'], 'it may still be starting')
            world.silence = 60000
            world.broken.set('node1:etcd', new Error('no connection'))
            assert.deepStrictEqual(await blocked('node1'), ['NODE_NOT_ANSWERING'])
            assert.deepStrictEqual(world.calls.filter((call: string): boolean => /:(reset|off)$/.test(call)), [])
        })

        it('says what is behind it: servers that are only off, and writes that others may have had', async (): Promise<void> => {
            await addServer()
            await addServer()
            await supervisor.lifecycle.switchOff('node3', signal)
            world.kubernetes.down = true
            const plan: Plan = await supervisor.recovery.plan('node1', signal)
            assert.deepStrictEqual([codesOf(plan), codesOf(plan, 'loss')], [['RECOVER_START_INSTEAD', 'SERVERS_LEFT_OUT', 'RECOVER_LAST_WRITES', 'ROLE_RESTARTS'], ['SERVERS_LEFT_OUT', 'RECOVER_LAST_WRITES']])
            assert.deepStrictEqual(plan.findings[1].items?.map(({name, detail}): string => `${name} ${detail?.code}`), ['node3 SERVER_OFF', 'node4 SERVER_ON'])
            assert.strictEqual((await settled(await recover('node1'))).state, 'succeeded')
            assert.deepStrictEqual(supervisor.registry.servers.map(({installation}: NodeRecord): string => installation), ['complete', 'pending', 'pending'])
        })

        it('gives up what waits for the API, on the others and on the server itself', async (): Promise<void> => {
            await addServer()
            world.kubernetes.pods = [pod({name: 'web', node: 'node1', owner: 'ReplicaSet/web', labels: {app: 'web'}})]
            world.kubernetes.budgets = [budget('web', 'web', 0)]
            const leaving: Operation = await supervisor.order('node1')
            await until((): boolean => leaving.state === 'waiting')
            assert.ok(world.kubernetes.nodes.get('node1')!.spec!.unschedulable)
            world.kubernetes.down = true
            //The way back needs the API too
            await until((): boolean => leaving.waitingFor?.code === 'WAIT_API')
            await supervisor.operations.decide(leaving.id, 'cancel')
            const plan: Plan = await supervisor.recovery.plan('node1', signal)
            assert.deepStrictEqual(plan.findings.find(({code}: Finding): boolean => code === 'OPERATION_GIVEN_UP')?.params, {node: 'node1', kind: 'node.remove'})
            assert.strictEqual((await settled(await recover('node1'))).state, 'succeeded')
            assert.deepStrictEqual([leaving.state, leaving.error?.code], ['failed', 'E_GIVEN_UP'])
            assert.deepStrictEqual([supervisor.registry.server?.name, supervisor.registry.get('node1').leaving, world.kubernetes.nodes.get('node1')!.spec!.unschedulable], ['node1', undefined, undefined])
        })

        it('leaves out a node that was becoming a server, and not one that only waits for a place', async (): Promise<void> => {
            world.stuck.add('node2:ready')
            world.kubernetes.nodes.get('node2')!.metadata.annotations = {}
            const plan: StructurePlan = await supervisor.structure.plan([{do: 'role', node: 'node2', role: 'server'}], signal)
            world.kubernetes.registerServer = (): void => void (world.kubernetes.down = true)
            const [operation] = await supervisor.structure.apply([{do: 'role', node: 'node2', role: 'server'}], {by: BY, plan: plan.hash, allow: []}, signal)
            await until((): boolean => operation.waitingFor?.code === 'WAIT_API')
            const [waits] = await supervisor.lifecycle.enlist({}, 1, 'server', BY, {force: true}, signal)
            await until((): boolean => world.calls.includes('node3:copy') && waits.steps.find(({code}: OperationStep): boolean => code === 'waitServer')?.state === 'running')
            assert.deepStrictEqual((await supervisor.recovery.plan('node1', signal)).findings[0].items?.map(({name}): string => name), ['node2'])
            world.kubernetes.registerServer = FakeKubernetes.prototype.registerServer
            assert.strictEqual((await settled(await recover('node1'))).state, 'succeeded')
            const {role, installation, failure} = supervisor.registry.get('node2')
            assert.deepStrictEqual([role, installation, failure?.code], ['server', 'pending', 'E_LEFT_OUT'])
            assert.strictEqual((await settled(waits)).state, 'succeeded', 'it joins the server that was recovered')
        })

        it('goes on by itself once etcd is being reset, and waits for a person before', async (): Promise<void> => {
            await addServer()
            world.kubernetes.down = true
            world.stuck.add('node3:off')
            const {id} = await recover('node1')
            await until((): boolean => world.calls.includes('node3:off'))
            supervisor.abandon()
            world.releaseAll()
            await restart('waiting')
            assert.deepStrictEqual([started('node3'), supervisor.operations.get(id).state, supervisor.operations.get(id).choices], [true, 'interrupted', ['continue', 'restore']])
            await supervisor.operations.decide(id, 'restore')
            assert.deepStrictEqual([(await settled(supervisor.operations.get(id))).state, supervisor.registry.get('node3').installation], ['cancelled', 'complete'])
            world.stuck.add('node1:reset')
            const again: Operation = await recover('node1')
            await until((): boolean => world.calls.includes('node1:reset'))
            supervisor.abandon()
            world.releaseAll()
            await restart()
            assert.strictEqual((await settled(supervisor.operations.get(again.id))).state, 'succeeded')
            assert.deepStrictEqual([world.calls.includes('node1:reset'), supervisor.registry.get('node3').failure?.code], [true, 'E_LEFT_OUT'])
        })

        it('can be tried on the other server when the first one fails', async (): Promise<void> => {
            await addServer()
            world.kubernetes.down = true
            world.broken.set('node1:reset', new StepException('E_RESET', 'the database is damaged'))
            const failed: Operation = await settled(await recover('node1'))
            assert.deepStrictEqual([failed.state, failed.error?.code, failed.choices, supervisor.operations.of('node1')], ['failed', 'E_RESET', undefined, undefined], 'another attempt looks at everything again')
            assert.strictEqual(supervisor.registry.get('node3').installation, 'complete', 'it is left out only when that has worked')
            assert.strictEqual((await settled(await supervisor.lifecycle.start('node3', BY))).error?.code, 'E_NOT_READY')
            assert.strictEqual((await settled(await recover('node3'))).state, 'succeeded')
            assert.strictEqual(supervisor.registry.get('node1').failure?.code, 'E_LEFT_OUT')
        })

        it('starts the server again when its machine has ended on the way', async (): Promise<void> => {
            await addServer()
            world.kubernetes.down = true
            world.stuck.add('node1:reset')
            const operation: Operation = await recover('node1')
            await until((): boolean => world.calls.includes('node1:reset'))
            assert.deepStrictEqual([supervisor.view('node1').can.recover.reason?.code, codesOf(await supervisor.recovery.plan('node3', signal), 'blocker')], ['E_BUSY', ['NODE_BUSY']])
            world.calls.length = 0
            await supervisor.lifecycle.switchOff('node1', signal)
            world.release('node1:reset')
            assert.strictEqual((await settled(operation)).state, 'succeeded')
            assert.ok(started('node1'))
        })

        it('switches a server on again that was going off when it was cancelled', async (): Promise<void> => {
            await addServer()
            world.kubernetes.down = true
            world.stuck.add('node3:off')
            const operation: Operation = await recover('node1')
            await until((): boolean => world.calls.includes('node3:off'))
            await supervisor.operations.decide(operation.id, 'cancel')
            assert.strictEqual(started('node3') && world.calls.lastIndexOf('node3:start') > world.calls.lastIndexOf('node3:off'), false, 'it is still going off')
            world.release('node3:off')
            assert.strictEqual((await settled(operation)).state, 'cancelled')
            assert.deepStrictEqual([world.calls.lastIndexOf('node3:start') > world.calls.lastIndexOf('node3:off'), supervisor.view('node3').machine?.state], [true, 'running'])
        })

        it('does not go on after a restart when the others are back', async (): Promise<void> => {
            await addServer()
            world.kubernetes.down = true
            world.stuck.add('node1:reach')
            const {id} = await recover('node1')
            await until((): boolean => world.calls.filter((call: string): boolean => call === 'node1:reach').length > 1)
            supervisor.abandon()
            world.releaseAll()
            world.kubernetes.down = false
            await restart()
            assert.deepStrictEqual([(await settled(supervisor.operations.get(id))).error?.code, world.calls.includes('node1:reset'), supervisor.registry.get('node3').installation], ['E_RESET', false, 'complete'])
        })

        it('says that machines elsewhere may go on without it', async (): Promise<void> => {
            const join = async (name: string, address: string): Promise<void> => {
                await supervisor.registry.addExternal({name: name, role: 'server', architecture: 'x86_64', external: {host: '203.0.113.20', port: 22, machineId: name, os: 'Debian', tailnet: {address: address, nodeKey: `nodekey:${name}`}}}, BY)
                await supervisor.registry.recordInstallation(name, 'complete')
            }
            await join('east', '100.64.0.8')
            world.kubernetes.down = true
            const one: Plan = await supervisor.recovery.plan('node1', signal)
            assert.deepStrictEqual([codesOf(one, 'loss'), one.steps], [['SERVERS_LEFT_OUT'], ['resetEtcd', 'waitReady']], 'there is no machine to switch off')
            await join('west', '100.64.0.9')
            const two: Plan = await supervisor.recovery.plan('node1', signal)
            assert.deepStrictEqual([codesOf(two, 'loss'), two.findings.find(({code}: Finding): boolean => code === 'RECOVER_SPLITS')?.params], [['SERVERS_LEFT_OUT', 'RECOVER_LAST_WRITES', 'RECOVER_SPLITS'], {nodes: 'east, west'}])
            assert.strictEqual((await settled(await recover('node1'))).state, 'succeeded')
            assert.deepStrictEqual(['east', 'west'].map((name: string): string | undefined => supervisor.registry.get(name).failure?.code), ['E_LEFT_OUT', 'E_LEFT_OUT'])
            assert.ok(world.calls.includes('east:leaveTailnet') && world.calls.includes('west:leaveTailnet'))
        })

        it('gets its majority back at the start: a server that was not finished is switched on, and an agent is not', async (): Promise<void> => {
            world.broken.set('node3:ready', new Error('cut off')).set('node4:ready', new Error('cut off'))
            assert.strictEqual((await addServer()).state, 'failed')
            const [agent] = await supervisor.lifecycle.add({}, 1, 'agent', BY, {}, signal)
            assert.strictEqual((await settled(agent)).state, 'failed')
            await restart()
            assert.deepStrictEqual([started('node3'), started('node4')], [true, false])
            assert.deepStrictEqual([supervisor.registry.get('node3').installation, supervisor.view('node3').installation], ['pending', 'failed'], 'nothing is repaired')
            //One that is damaged keeps nobody from starting
            world.broken.set('node3:start', new Error('no bootable device'))
            await restart()
            assert.deepStrictEqual([supervisor.failure, started('node1'), started('node3')], [undefined, true, true])
        })

        it('switches nothing on for a cluster that was never made', async (): Promise<void> => {
            for (const name of ['node2', 'node1']) assert.strictEqual((await settled(await supervisor.order(name))).state, 'succeeded')
            world.broken.set('node3:ready', new Error('cut off'))
            assert.strictEqual((await addServer()).state, 'failed')
            await restart('installing')
            assert.strictEqual(started('node3'), false)
        })
    })

    it('shows the nodes of a cluster it did not make, and adds none to it', async (): Promise<void> => {
        world.outside = true
        world.kubernetes.registerServer('cloud-1')
        world.kubernetes.register('cloud-2')
        await up()
        await until((): boolean => supervisor.views.all.length === 2)
        assert.deepStrictEqual(supervisor.views.all.map(({name, role, machine, kubernetes, can}: NodeView): unknown[] => [name, role, machine, kubernetes?.ready, Object.values(can).some(({allowed}): boolean => allowed)]), [['cloud-1', 'server', null, true, false], ['cloud-2', 'agent', null, true, false]])
        assert.strictEqual(supervisor.view('cloud-2').role, 'agent')
        await assert.rejects(supervisor.lifecycle.add({}, 1, 'server', BY, {force: true}, signal), {errno: 'E_REFUSED'})
    })

    it('starts a machine that has ended', async (): Promise<void> => {
        await up()
        await assert.rejects(supervisor.lifecycle.start('node2', BY), /is running already/)
        await (supervisor.lifecycle as unknown as { machines: { powerOff(name: string): Promise<void> } }).machines.powerOff('node2')
        assert.strictEqual(supervisor.view('node2').can.power.allowed, true)
        assert.strictEqual(supervisor.view('node2').kubernetes?.ready, false)
        assert.strictEqual((await settled(await supervisor.lifecycle.start('node2', BY))).state, 'succeeded')
        assert.strictEqual(supervisor.view('node2').machine?.state, 'running')
    })

    it('tells what has changed to who listens', async (): Promise<void> => {
        await up()
        const seen: NodeView[][] = []
        supervisor.views.events.on('changed', (nodes: NodeView[]): unknown => seen.push(nodes))
        await settled(await supervisor.order('node2'))
        await until((): boolean => seen.at(-1)?.length === 1)
        assert.ok(seen.some((nodes: NodeView[]): boolean => !!nodes[1]?.operation && nodes[1].machine?.state === 'stopped'))
    })

    it('takes no choice for one that was not offered', async (): Promise<void> => {
        await up()
        world.stuck.add('node2:off')
        const operation: Operation = await supervisor.order('node2')
        for (const choice of ['force', 'retry', 'continue', 'restore'] as Choice[]) await assert.rejects(supervisor.operations.decide(operation.id, choice), {errno: 'E_CHOICE'})
    })
})
