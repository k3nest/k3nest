import {afterEach, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {Component, Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {EventEmitter} from 'node:events'
import {existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import type {Finding, NodeView, Operation, OperationStep, Plan, StepCode} from 'shared'
import type {KubeObject} from 'shared/health'
import {ClusterNodes} from '../components/ClusterNodes.js'
import {ClusterSpec} from '../components/ClusterSpec.js'
import {type Confirmation, NodeLifecycle} from '../components/NodeLifecycle.js'
import {NodeRegistry} from '../components/NodeRegistry.js'
import {NodeViews} from '../components/NodeViews.js'
import {Operations} from '../components/Operations.js'
import {Reconciler} from '../components/Reconciler.js'
import {StepException} from '../exceptions/StepException.js'
import type {MachinePlan} from '../lib/machine.js'
import type {NodeRecord} from '../lib/nodes.js'
import type {Choice, StepContext} from '../lib/operations.js'
import {budget, FakeKubernetes, localVolume, pod} from './fixtures/FakeKubernetes.js'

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
                world.kubernetes.register(name)
            }

            public waitUntilReady(name: string, stop: AbortSignal): Promise<void> {
                return world.at(`${name}:ready`, stop)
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
        }
        class Quiet extends Component {
            public readonly file: string = '/'

            public ensure = async (): Promise<void> => undefined

            public checkDisks = async (): Promise<void> => undefined

            public setup = async (): Promise<void> => undefined

            public start = async (): Promise<void> => undefined

            public update = async (): Promise<void> => undefined

            public resume = (): void => undefined

            public write = async (): Promise<void> => undefined

            public remove = async (): Promise<void> => undefined

            public disconnect = (): void => undefined

            public run = async (name: string, command: string): Promise<void> => world.at(`${name}:${command}`)

            public leaveTailnet = ({node, signal: stop}: StepContext): Promise<void> => world.at(`${node}:leaveTailnet`, stop)

            public export = async (): Promise<boolean> => true

            public redact = (text: string): string => text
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
        for (const name of ['secrets', 'baseImages', 'seeds', 'dnsmasq', 'nodeAccess', 'network', 'kubeconfig', 'tailnet', 'tailnetRouter', 'externalMachines']) await container.registerNamed(name, Quiet)
        await container.registerNamed('shutdown', Shutdown)
        await container.registerNamed('clusterApi', class extends Component {
        })
        await container.registerNamed('clusterNodes', ClusterNodes, {interval: 20})
        await container.registerNamed('operations', Operations, {progressInterval: 1})
        await container.registerNamed('lifecycle', NodeLifecycle, {interval: 5, patience: 60, returnTimeout: 500})
        await container.registerNamed('nodeViews', NodeViews, {delay: 0})
        this.registry = await container.get<NodeRegistry>('registry')
        this.operations = await container.get<Operations>('operations')
        this.lifecycle = await container.get<NodeLifecycle>('lifecycle')
        this.views = await container.get<NodeViews>('nodeViews')
        this.reconciler = await container.set(TestReconciler, {stopPatience: this.world.stopPatience}) as unknown as Supervisor['reconciler']
        return this
    }

    /**
     * Start, as the container does
     */
    public async up(phase: string = 'running'): Promise<this> {
        await this.build()
        await this.reconciler.begin()
        await until((): boolean => !!this.failure || (this.reconciler as unknown as Reconciler).phase === phase)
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
                ['cluster.create', undefined, 'succeeded'], ['node.add', 'node1', 'succeeded'], ['node.add', 'node2', 'succeeded']
            ])
            assert.deepStrictEqual(operations[2].steps.map(({code}: OperationStep): StepCode => code), ['prepare', 'start', 'reach', 'copy', 'waitServer', 'install', 'waitReady', 'sync'])
            assert.strictEqual(world.calls[0], 'files')
            assert.ok(world.calls.indexOf('node1:sync') < world.calls.indexOf('node2:install'))
            const {installation, machine, kubernetes, operation, can} = supervisor.view('node2')
            assert.deepStrictEqual([installation, machine?.state, kubernetes, operation], ['installed', 'running', {ready: true, schedulable: true, version: 'v1.37.3+k3s1'}, null])
            assert.deepStrictEqual([can.remove.allowed, can.rebuild.allowed, can.power.reason?.code], [true, true, 'E_RUNNING'])
            assert.deepStrictEqual([supervisor.view('node1').can.remove, supervisor.view('node1').can.rebuild], Array(2).fill({allowed: false, reason: {code: 'E_ONLY_SERVER'}}))
        })

        it('makes nothing when the files cannot be had', async (): Promise<void> => {
            world.broken.set('files', new Error('no route to host'))
            await up()
            assert.match(supervisor.failure!, /no route to host/)
            assert.deepStrictEqual([supervisor.registry.exists, world.disks.size], [false, 0])
            world.broken.clear()
            await restart()
            assert.deepStrictEqual([supervisor.failure, names()], [undefined, ['node1', 'node2']])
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
            await supervisor.lifecycle.add({}, 1, BY, {}, signal)
            await until((): boolean => supervisor.operations.of('node3')?.steps[0].state === 'running')
            await restart('running')
            assert.strictEqual((await settled(supervisor.operations.all.find(({node}: Operation): boolean => node === 'node3')!)).state, 'succeeded')
            assert.strictEqual(supervisor.view('node3').installation, 'installed')
        })

        it('lets the agents wait for a server that has failed, until it is rebuilt', async (): Promise<void> => {
            world.broken.set('node1:install', new StepException('E_INSTALL', 'no'))
            await up('installing')
            await until((): boolean => supervisor.operations.of('node2')?.waitingFor?.code === 'WAIT_SERVER')
            const add: Plan = await supervisor.lifecycle.planAdd({}, 1, signal)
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
            const operations: Operation[] = await supervisor.lifecycle.add({memory: 4096}, 2, BY, {}, signal)
            assert.deepStrictEqual(operations.map(({node}: Operation): unknown => node), ['node3', 'node4'])
            for (const operation of operations) assert.strictEqual((await settled(operation)).state, 'succeeded')
            assert.deepStrictEqual([supervisor.view('node4').machine?.memory, supervisor.view('node4').machine?.disk], [4096, '20G'])
            assert.deepStrictEqual(supervisor.registry.get('node3').added.by, BY)
        })

        it('refuses what the host has no room for, unless it is forced', async (): Promise<void> => {
            world.findings = [{code: 'MEMORY_SHORT', level: 'blocker', group: 'host'}]
            assert.strictEqual((await supervisor.lifecycle.planAdd({}, 1, signal)).startable, false)
            await assert.rejects(supervisor.lifecycle.add({}, 1, BY, {}, signal), {errno: 'E_CAPACITY', statusCode: 422})
            assert.deepStrictEqual(names(), ['node1', 'node2'])
            const [forced] = await supervisor.lifecycle.add({}, 1, BY, {force: true}, signal)
            assert.strictEqual((await settled(forced)).state, 'succeeded')
        })

        it('looks again before the disk is made, and can be given up then', async (): Promise<void> => {
            world.stuck.add('node3:reach')
            world.stuck.add('node4:reach')
            const operations: Operation[] = await supervisor.lifecycle.add({}, 3, BY, {}, signal)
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
            const [operation] = await supervisor.lifecycle.add({}, 1, BY, {}, signal)
            await until((): boolean => world.calls.includes('node3:reach'))
            await (supervisor.lifecycle as unknown as { machines: { powerOff(name: string): Promise<void> } }).machines.powerOff('node3')
            assert.deepStrictEqual([(await settled(operation)).state, operation.error?.code], ['failed', 'E_MACHINE_ENDED'])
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
            assert.deepStrictEqual(world.calls, ['node2:off', 'node1:sync', 'node2:delete', 'node2:forget'])
            assert.deepStrictEqual([names(), world.disks.has('node2')], [['node1'], false])
            assert.deepStrictEqual(operation.steps[1].progress, {done: 1, total: 1, unit: 'pods'})
            //The number does not come back
            assert.strictEqual((await supervisor.lifecycle.add({}, 1, BY, {}, signal))[0].node, 'node3')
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

        it('looks at who has ordered it once more, at the last moment', async (): Promise<void> => {
            let seen: Plan | undefined
            const vouch = (plan: Plan): void => {
                seen = plan
                throw new Error('the session has ended')
            }
            await assert.rejects(supervisor.order('node2', 'node.remove', {vouch: vouch}), /the session has ended/)
            await assert.rejects(supervisor.lifecycle.add({}, 2, BY, {vouch: vouch}, signal), /the session has ended/)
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
            await supervisor.registry.addExternal({name: NAME, architecture: 'aarch64', external: {host: '192.168.1.20', port: 22, machineId: 'bbbb', os: 'Ubuntu', tailnet: {address: '100.64.0.3', nodeKey: 'nodekey:x'}}}, BY)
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
