import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {existsSync} from 'node:fs'
import {rm} from 'node:fs/promises'
import {setTimeout as sleep} from 'node:timers/promises'
import type {Finding, Operation, Plan, Reason, StepCode} from 'shared'
import type {KubeObject} from 'shared/health'
import {ExternalMachineException, BusyException, CapacityException, NotConfirmedException, NotNowException, OnlyServerException, PlanChangedException, RefusedException} from '../exceptions/RefusedException.js'
import {StepException} from '../exceptions/StepException.js'
import {sortPods} from '../lib/drain.js'
import {ClusterDownException, type Eviction, type KubernetesAccess, NODES, passwordOf} from '../lib/kubernetes.js'
import {isVm, type MachineSize, type NodeRecord} from '../lib/nodes.js'
import {isPastLimit, type OperationRecord, type Procedure, type StepContext} from '../lib/operations.js'
import {finish, installationSteps, planRemoval} from '../lib/plan.js'
import {abortable} from '../lib/signals.js'
import type {BaseImages} from './BaseImages.js'
import type {ClusterNodes} from './ClusterNodes.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {ExternalMachines} from './ExternalMachines.js'
import type {Dnsmasq} from './Dnsmasq.js'
import type {Host} from './Host.js'
import type {HostCapacity} from './HostCapacity.js'
import type {K3sRelease, K3sReleases} from './K3sReleases.js'
import type {Machines} from './Machines.js'
import type {NodeAccess} from './NodeAccess.js'
import type {NodeRegistry} from './NodeRegistry.js'
import type {OperationOrder, Operations} from './Operations.js'
import type {Provisioner} from './Provisioner.js'
import type {Seeds} from './Seeds.js'

const SUPERVISOR: Operation['by'] = {kind: 'supervisor'}

/**
 * Says on a Node which operation has cordoned it
 */
const OPERATION_ANNOTATION: string = 'k3nest.dev/operation'

/**
 * What a Node had before it was cordoned, to give it back
 */
interface Marks {
    labels: Record<string, string>
    taints: { key: string }[]
    unschedulable: boolean
}

/**
 * What a person agreed to, with the order
 */
export interface Confirmation {
    by: Operation['by']
    /**
     * The hash of the plan that was shown
     */
    plan: string
    /**
     * The keys of the losses that were accepted
     */
    allow: string[]
    /**
     * The name of the node, typed, when something is lost
     */
    confirm?: string
    /**
     * Throws when the one who ordered it may not, or not any more. Asked at the last moment, with the plan as it is now: making
     * it takes a while, in which a session may end
     */
    vouch?: (plan: Plan) => void
}

/**
 * What adding, removing, rebuilding and starting a node are made of. Nothing here decides to destroy something: that is
 * always ordered by a person, who was shown what would be lost
 */
export class NodeLifecycle extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('host')
    protected readonly host: Host

    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('registry')
    protected readonly registry: NodeRegistry

    @Inject('machines')
    protected readonly machines: Machines

    @Inject('baseImages')
    protected readonly baseImages: BaseImages

    @Inject('k3sReleases')
    protected readonly releases: K3sReleases

    @Inject('seeds')
    protected readonly seeds: Seeds

    @Inject('dnsmasq')
    protected readonly dnsmasq: Dnsmasq

    @Inject('nodeAccess')
    protected readonly nodeAccess: NodeAccess

    @Inject('provisioner')
    protected readonly provisioner: Provisioner

    @Inject('kubernetes')
    protected readonly kubernetes: KubernetesAccess

    @Inject('clusterNodes')
    protected readonly clusterNodes: ClusterNodes

    @Inject('capacity')
    protected readonly capacity: HostCapacity

    @Inject('operations')
    protected readonly operations: Operations

    @Inject('externalMachines')
    protected readonly externalMachines: ExternalMachines

    /**
     * How long no pod may leave a node that is being drained before the person is asked, in milliseconds
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly patience: number = 5 * 60000

    /**
     * How long to wait before asking Kubernetes again, in milliseconds
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly interval: number = 5000

    /**
     * How long a node that is started again may take to come back into the cluster, in milliseconds
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly returnTimeout: number = 15 * 60000

    /**
     * Ends the waiting for each node that is installed and does not answer
     */
    readonly #inspections: Map<string, AbortController> = new Map()

    /**
     * Whether nodes can be ordered: the network is there
     */
    #open: boolean = false

    protected async init(): Promise<void> {
        const install: Procedure['steps'] = {
            prepare: (context: StepContext): Promise<void> => this.prepare(context),
            start: (context: StepContext): Promise<void> => this.startMachine(context.node),
            reach: (context: StepContext): Promise<void> => this.whileRunning(context, (signal: AbortSignal): Promise<void> => this.provisioner.reach(context.node, signal)),
            copy: (context: StepContext): Promise<void> => this.whileRunning(context, async (signal: AbortSignal): Promise<void> => {
                const release: K3sRelease = await this.releases.current(this.registry.get(context.node).architecture, signal)
                await this.provisioner.copy(context.node, release, signal, (done: number, total: number): void => context.progress(done, total))
            }),
            waitServer: (context: StepContext): Promise<void> => this.whileRunning(context, (signal: AbortSignal): Promise<void> => this.waitForServer(context, signal)),
            install: (context: StepContext): Promise<void> => this.whileRunning(context, (signal: AbortSignal): Promise<void> => this.provisioner.install(context.node, signal)),
            waitReady: (context: StepContext): Promise<void> => this.whileRunning(context, async (signal: AbortSignal): Promise<void> => {
                await this.provisioner.waitUntilReady(context.node, signal)
                await this.restoreMarks(context, false)
            }),
            sync: (context: StepContext): Promise<void> => this.whileRunning(context, async (signal: AbortSignal): Promise<void> => {
                await this.provisioner.complete(context.node, signal)
                await this.clusterNodes.refresh(signal)
            })
        }
        const leave: Procedure['steps'] = {
            cordon: (context: StepContext): Promise<void> => this.cordon(context),
            drain: (context: StepContext): Promise<void> => this.drain(context),
            powerOff: (context: StepContext): Promise<void> => this.powerOff(context),
            leaveCluster: (context: StepContext): Promise<void> => this.leaveCluster(context),
            deleteDisk: (context: StepContext): Promise<void> => this.deleteDisk(context),
            forget: (context: StepContext): Promise<void> => this.forget(context),
            //An external machine
            leaveTailnet: (context: StepContext): Promise<void> => this.externalMachines.leaveTailnet(context)
        }
        this.operations.define('node.add', {
            steps: install,
            undo: (context: StepContext): Promise<void> => this.cancelInstallation(context),
            onFailure: async ({node}: StepContext, reason: Reason): Promise<'ask' | 'end'> => {
                //Nothing was made yet: what stood in the way may go away
                if (!this.machines.hasDisk(node)) return 'ask'
                await this.reportFailure(node, reason)
                return 'end'
            },
            onRestart: async ({operation}: OperationRecord): Promise<'again' | 'end'> => {
                if (!this.machines.hasDisk(operation.node!)) return 'again'
                await this.reportFailure(operation.node!, this.registry.get(operation.node!).failure ?? {code: 'E_INTERRUPTED', raw: 'its installation was interrupted'})
                return 'end'
            }
        })
        this.operations.define('node.remove', {
            steps: leave,
            undo: (context: StepContext): Promise<void> => this.takeBack(context),
            onFailure: async (): Promise<'ask'> => 'ask',
            onRestart: async ({operation}: OperationRecord): Promise<'go on' | 'ask'> => isPastLimit(operation) ? 'go on' : 'ask'
        })
        this.operations.define('node.rebuild', {
            steps: {
                ...leave,
                ...install,
                //First the files of k3s: when they cannot be had, nothing is touched
                cordon: async (context: StepContext): Promise<void> => {
                    await this.getFiles(context)
                    await this.cordon(context)
                },
                powerOff: async (context: StepContext): Promise<void> => {
                    if (!isPastLimit(context.operation) && !context.operation.steps.some(({code}): boolean => code === 'cordon')) await this.getFiles(context)
                    await this.powerOff(context)
                }
            },
            undo: (context: StepContext): Promise<void> => this.takeBack(context),
            onFailure: async ({node, operation}: StepContext, reason: Reason): Promise<'ask' | 'end'> => {
                if (!isPastLimit(operation)) return 'ask'
                await this.reportFailure(node, reason)
                return 'end'
            },
            onRestart: async ({operation}: OperationRecord): Promise<'go on' | 'ask' | 'end'> => {
                if (!isPastLimit(operation)) return 'ask'
                const deleted: boolean = operation.steps.find(({limit}): boolean => !!limit)!.state === 'done'
                if (!deleted || !this.machines.hasDisk(operation.node!)) return 'go on'
                await this.reportFailure(operation.node!, {code: 'E_INTERRUPTED', raw: 'its installation was interrupted'})
                return 'end'
            }
        })
        this.operations.define('node.start', {
            steps: {
                start: install.start,
                reach: install.reach,
                waitReady: (context: StepContext): Promise<void> => this.whileRunning(context, (signal: AbortSignal): Promise<void> => this.waitForReturn(context, signal))
            },
            onFailure: async (): Promise<'end'> => 'end',
            //A start of the container starts the node too: what is left is to see it come back
            onRestart: async (): Promise<'again'> => 'again'
        })
    }

    /**
     * Accept orders from now on: the network is there
     */
    public open(): void {
        this.operations.installations = this.host.plan.kvm ? 2 : 1
        this.#open = true
    }

    /**
     * What adding nodes would do
     * @param size of each; what is left out is as the cluster was made with
     * @param count
     * @param signal
     */
    public async planAdd(size: Partial<MachineSize>, count: number, signal: AbortSignal): Promise<Plan> {
        this.checkOpen()
        const whole: MachineSize = this.sizeOf(size)
        const {architecture} = this.host.plan
        const {server} = this.registry
        const findings: Finding[] = [
            {code: 'NAMES', level: 'ok', group: 'name', params: {names: this.registry.nextNames(count, await this.knownNames(signal)).join(', '), count: count, cpus: whole.cpus, memory: whole.memory, disk: whole.disk}}
        ]
        if (server.failure) findings.push({code: 'SERVER_FAILED', level: 'blocker', group: 'cluster', params: {node: server.name}})
        else if (this.clusterNodes.failure) findings.push({code: 'SERVER_NOT_READY', level: 'warning', group: 'cluster', params: {node: server.name}})
        else findings.push({code: 'SERVER_READY', level: 'ok', group: 'cluster', params: {node: server.name}})
        const version: string = await this.releases.version()
        const cached: boolean = existsSync(this.baseImages.file) && this.releases.has(version, architecture)
        findings.push({code: cached ? 'FILES_CACHED' : 'FILES_TO_DOWNLOAD', level: cached ? 'ok' : 'note', group: 'host', params: {version: version}})
        findings.push(...await this.capacity.assess(whole, count))
        return finish('node.add', JSON.stringify([whole, count]), findings, installationSteps({role: 'agent'}))
    }

    /**
     * Add nodes: each is an operation
     * @param size
     * @param count
     * @param by
     * @param options plan: the hash of the plan that was shown, when there was one; force: although the host has no room;
     * vouch: see Confirmation
     * @param signal
     */
    public async add(size: Partial<MachineSize>, count: number, by: Operation['by'], options: { plan?: string, force?: boolean, vouch?: (plan: Plan) => void }, signal: AbortSignal): Promise<Operation[]> {
        const plan: Plan = await this.planAdd(size, count, signal)
        if (options.plan !== undefined && options.plan !== plan.hash) throw new PlanChangedException('The situation has changed since the plan was made: look at it again')
        const blockers: Finding[] = plan.findings.filter(({level, group}: Finding): boolean => level === 'blocker' && !(options.force && group === 'host'))
        if (blockers.some(({code}: Finding): boolean => code === 'SERVER_FAILED')) throw new RefusedException('The server of the cluster is not installed: rebuild it first')
        if (blockers.length) throw new CapacityException('This host has no room for it: {problems}', {problems: blockers.map(({code}: Finding): string => code).join(', ')})
        options.vouch?.(plan)
        const operations: Operation[] = []
        for (let added: number = 0; added < count; added++) {
            const node: NodeRecord = await this.registry.add(this.sizeOf(size), this.host.plan.architecture, by, await this.knownNames(signal))
            await this.dnsmasq.update()
            operations.push(await this.install(node.name, by, {force: !!options.force}))
        }
        return operations
    }

    /**
     * Install a node that is in the list and has no disk yet
     * @param name
     * @param by
     * @param input
     */
    public async install(name: string, by: Operation['by'] = SUPERVISOR, input: { force: boolean } = {force: true}): Promise<Operation> {
        const node: NodeRecord = this.registry.vm(name)
        return this.operations.start({
            kind: 'node.add',
            node: name,
            by: by,
            steps: installationSteps(node),
            input: input,
            //The others wait for the server: it never waits for them
            ...(node.role === 'agent' ? {lane: 'install'} : {})
        })
    }

    /**
     * What removing or rebuilding a node would do
     * @param name
     * @param kind
     * @param signal
     */
    public async planRemoval(name: string, kind: 'node.remove' | 'node.rebuild', signal: AbortSignal): Promise<Plan> {
        this.checkOpen()
        const node: NodeRecord = this.registry.get(name)
        const other: Operation | undefined = this.operations.of(name)
        return this.planNow(node, kind, signal, other && {code: 'NODE_BUSY', level: 'blocker', group: 'cluster', params: {node: name, operation: other.id, kind: other.kind}})
    }

    /**
     * Remove a node or build it again, as a person ordered it after having seen the plan
     * @param name
     * @param kind
     * @param confirmation
     * @param signal
     */
    public async remove(name: string, kind: 'node.remove' | 'node.rebuild', confirmation: Confirmation, signal: AbortSignal): Promise<Operation> {
        const plan: Plan = await this.planRemoval(name, kind, signal)
        const blocker: Finding | undefined = plan.findings.find(({level}: Finding): boolean => level === 'blocker')
        if (blocker?.code === 'ONLY_SERVER') throw new OnlyServerException('{node} is the only server: without it there is no cluster', {node: name})
        if (blocker?.code === 'EXTERNAL_NO_REBUILD') throw new ExternalMachineException('{node} is a machine of somebody: remove it, then add it again', {node: name})
        if (blocker) throw new BusyException('{node} has an operation that is not over: {kind} ({operation})', {...blocker.params})
        if (confirmation.plan !== plan.hash) throw new PlanChangedException('The situation has changed since the plan was made: look at it again')
        const missing: string[] = plan.findings.map(({allow}: Finding): string | undefined => allow).filter((key): key is string => !!key && !confirmation.allow.includes(key))
        if (missing.length) throw new NotConfirmedException('What would be lost was not accepted: {losses}', {losses: missing.join(', ')})
        if (plan.confirm === 'typed' && confirmation.confirm !== name) throw new NotConfirmedException('Something would be lost: the name of the node has to be given')
        //Nothing is waited for from here until the order is taken
        confirmation.vouch?.(plan)
        this.log.warn('%s is being %s, as ordered', name, kind === 'node.remove' ? 'removed' : 'rebuilt')
        const inCluster: boolean = plan.steps.includes('leaveCluster')
        const lane: OperationOrder['lane'] | undefined = inCluster ? 'room' : kind === 'node.rebuild' && this.registry.get(name).role === 'agent' ? 'install' : undefined
        return this.operations.start({
            kind: kind,
            node: name,
            by: confirmation.by,
            steps: plan.steps,
            input: {accepted: lossesOf(plan), force: true},
            ...(lane ? {lane: lane} : {})
        })
    }

    /**
     * Start the machine of an installed node that has ended
     * @param name
     * @param by
     */
    public async start(name: string, by: Operation['by']): Promise<Operation> {
        this.checkOpen()
        const node: NodeRecord = this.registry.vm(name)
        this.operations.checkFree(name)
        if (node.installation === 'pending') throw new RefusedException('{node} is not installed: it can only be rebuilt or removed', {node: name})
        if (this.machines.isRunning(name)) throw new RefusedException('{node} is running already', {node: name})
        return this.operations.start({kind: 'node.start', node: name, by: by, steps: ['start', 'reach', 'waitReady']})
    }

    /**
     * Start the machine of a node, unless it runs
     * @param name
     */
    public async startMachine(name: string): Promise<void> {
        if (this.machines.isRunning(name)) return
        //One to the machine that has ended may still be held
        this.nodeAccess.disconnect(name)
        await this.seeds.write(name)
        await this.machines.start(name)
    }

    /**
     * Wait in the background for a node that is installed to answer
     * @param name
     * @param signal
     */
    public async inspect(name: string, signal: AbortSignal): Promise<void> {
        const abort: AbortController = new AbortController()
        this.#inspections.set(name, abort)
        await this.provisioner.inspect(name, AbortSignal.any([signal, abort.signal])).catch((error: Error): void => {
            if (!abort.signal.aborted || signal.aborted) throw error
        })
    }

    /**
     * Record that the installation of a node has failed. It is left alone from then on
     * @param name
     * @param reason
     */
    public async reportFailure(name: string, reason: Reason): Promise<void> {
        await this.registry.recordInstallation(name, 'pending', reason)
        if (!isVm(this.registry.get(name))) return void this.log.error('%s is not installed: %s\nTo give it up: k3nest node remove %s', name, reason.raw ?? reason.code, name)
        this.log.error('%s is not installed: %s\nTo build it again, with a new disk: k3nest node rebuild %s. To give it up: k3nest node remove %s', name, reason.raw ?? reason.code, name, name)
    }

    protected checkOpen(): void {
        if (!this.#open) throw new NotNowException('The supervisor is starting: try again in a moment')
    }

    protected sizeOf({cpus, memory, disk}: Partial<MachineSize>): MachineSize {
        const {created} = this.registry
        return {cpus: cpus ?? created.cpus, memory: memory ?? created.memory, disk: disk ?? created.disk}
    }

    /**
     * The names that Kubernetes knows. While it does not answer, none: the numbers never come back, so this is only for a
     * Node that somebody else has made
     */
    protected async knownNames(signal: AbortSignal): Promise<Set<string>> {
        if (this.registry.server.installation === 'complete') await this.clusterNodes.refresh(signal)
        return this.clusterNodes.names ?? new Set()
    }

    protected async planNow(node: NodeRecord, kind: 'node.remove' | 'node.rebuild', signal: AbortSignal, busy?: Finding): Promise<Plan> {
        const cluster: boolean = this.registry.server.installation === 'complete'
        const list = (path: string): Promise<KubeObject[]> => this.kubernetes.list(path, signal)
        const down = (error: Error): undefined => {
            if (error instanceof ClusterDownException) return undefined
            throw error
        }
        //The server is never removed: there is nothing to look at
        const nodes: KubeObject[] | undefined = cluster && node.role === 'agent' ? await list(NODES).catch(down) : undefined
        const known: boolean = !!nodes?.some(({metadata}: KubeObject): boolean => metadata.name === node.name)
        const content = known ? await Promise.all([
            list('/api/v1/pods'),
            list('/api/v1/persistentvolumes'),
            list('/apis/policy/v1/poddisruptionbudgets')
        ]).catch(down) : [[], [], []]
        await this.clusterNodes.refresh(signal)
        return planRemoval({
            kind: kind,
            node: node,
            cluster: cluster,
            lastAgent: this.registry.nodes.filter(({role}: NodeRecord): boolean => role === 'agent').length === 1,
            ...(busy ? {busy: busy} : {}),
            ...(nodes && content ? {kubernetes: {nodes: nodes, pods: content[0], volumes: content[1], budgets: content[2]}} : {}),
            alive: (!isVm(node) || this.machines.isRunning(node.name)) && !!this.clusterNodes.of(node.name)?.ready
        })
    }

    // ------------------------------------------------------------------------------------------------ installing

    /**
     * Make what a new node needs, up to its disk
     */
    protected async prepare(context: StepContext): Promise<void> {
        const {node: name, input, signal} = context
        const {vm} = this.registry.vm(name)
        if (!input.force) {
            const problems: Finding[] = (await this.capacity.assess(vm, 1, name)).filter(({level}: Finding): boolean => level === 'blocker')
            if (problems.length) throw new StepException('E_CAPACITY', 'this host has no room for it any more: {problems}', {problems: problems.map(({code}: Finding): string => code).join(', ')})
        }
        await this.getFiles(context)
        signal.throwIfAborted()
        await this.dnsmasq.update()
        await this.machines.createDisk(name)
    }

    /**
     * Make sure of the base image and of the files of k3s. What goes wrong with a download is never the failure of a node
     */
    protected async getFiles({node, signal, progress}: StepContext): Promise<void> {
        const report = (done: number, total?: number): void => progress(done, total)
        await this.baseImages.ensure(signal, report)
        await this.releases.current(this.registry.get(node).architecture, signal, report)
    }

    /**
     * Wait until an agent can join
     */
    protected async waitForServer(context: StepContext, signal: AbortSignal): Promise<void> {
        for (; ; await sleep(Math.min(this.interval, 3000), undefined, {signal: signal})) {
            const {server} = this.registry
            if (server.installation === 'complete' && await this.kubernetes.isReady(signal)) return context.waiting()
            //It waits all the same: the server can be rebuilt
            if (server.failure) context.waiting({code: 'WAIT_SERVER', params: {node: server.name}, raw: `${server.name}, the server, is not installed`})
            else context.waiting()
        }
    }

    /**
     * Stop installing a node. One without a disk is taken off the list, the others stay as they are: to be rebuilt or removed
     */
    protected async cancelInstallation({node: name}: StepContext): Promise<void> {
        const node: NodeRecord | undefined = this.registry.find(name)
        if (!node) return
        if (this.machines.hasDisk(name) || node.role === 'server') return this.reportFailure(name, {code: 'E_CANCELLED', raw: 'its installation was cancelled'})
        await this.seeds.remove(name)
        await this.registry.forget(name)
        await this.dnsmasq.update()
    }

    /**
     * Wait until a node that was started again is ready
     */
    protected async waitForReturn({node}: StepContext, signal: AbortSignal): Promise<void> {
        for (const deadline: number = Date.now() + this.returnTimeout; Date.now() < deadline; await sleep(this.interval, undefined, {signal: signal})) {
            await this.clusterNodes.refresh(signal)
            if (this.clusterNodes.of(node)?.ready) return
        }
        throw new StepException('E_NOT_READY', '{node} was not ready after {minutes} minutes', {node: node, minutes: Math.round(this.returnTimeout / 60000)})
    }

    /**
     * Do something with a node as long as its machine runs: without this, a machine that ends is waited for until the time is
     * up
     */
    protected async whileRunning(context: StepContext, work: (signal: AbortSignal) => Promise<void>): Promise<void> {
        const {node} = context
        const ended: AbortController = new AbortController()
        const check = (): void => {
            if (!this.machines.isRunning(node)) ended.abort(new StepException('E_MACHINE_ENDED', 'the machine of {node} has ended', {node: node}))
        }
        this.machines.events.on('changed', check)
        try {
            check()
            await work(AbortSignal.any([context.signal, ended.signal]))
        } catch (error) {
            context.signal.throwIfAborted()
            ended.signal.throwIfAborted()
            throw error
        } finally {
            this.machines.events.off('changed', check)
        }
    }

    // -------------------------------------------------------------------------------------------------- leaving

    /**
     * Ask Kubernetes, and wait as long as it does not answer
     */
    protected async ask<T>(context: StepContext, question: (signal: AbortSignal) => Promise<T>): Promise<T> {
        for (let waited: boolean = false; ; await sleep(this.interval, undefined, {signal: context.signal})) {
            try {
                const answer: T = await question(context.signal)
                if (waited) context.waiting()
                return answer
            } catch (error) {
                if (!(error instanceof ClusterDownException)) throw error
                waited = true
                context.waiting({code: 'WAIT_API', raw: error.message})
            }
        }
    }

    /**
     * Let no new pod onto the node, and remember what it was like
     */
    protected async cordon(context: StepContext): Promise<void> {
        const path: string = `${NODES}/${context.node}`
        const node: KubeObject | undefined = await this.ask(context, (signal: AbortSignal): Promise<KubeObject | undefined> => this.kubernetes.get(path, signal))
        if (!node) return
        await this.rememberMarks(context, node)
        await this.ask(context, (signal: AbortSignal): Promise<void> => this.kubernetes.patch(path, {
            metadata: {annotations: {[OPERATION_ANNOTATION]: context.operation.id}},
            spec: {unschedulable: true}
        }, signal))
    }

    /**
     * Move the pods of the node away, with the rules of "kubectl drain". A budget that does not allow it is waited for, and
     * after a while the person is asked
     */
    protected async drain(context: StepContext): Promise<void> {
        const {node: name, signal} = context
        const accepted: Set<string> = new Set(context.memory.accepted as string[] | undefined ?? context.input.accepted as string[])
        const accept = async (losses: string[]): Promise<void> => {
            const unknown: string[] = losses.filter((loss: string): boolean => !accepted.has(loss))
            if (!unknown.length) return
            await context.ask({code: 'WAIT_NEW_LOSSES', params: {losses: unknown.join(', ')}, raw: `this would be lost too, and was not in the plan: ${unknown.join(', ')}`}, ['force', 'cancel'])
            for (const loss of unknown) accepted.add(loss)
            await context.remember({accepted: [...accepted]})
        }
        //From here on no pod comes: what has come since the plan was made is seen now
        const node: NodeRecord = this.registry.get(name)
        await accept(lossesOf(await this.ask(context, async (): Promise<Plan> => {
            const plan: Plan = await this.planNow(node, context.operation.kind as 'node.remove' | 'node.rebuild', signal)
            if (plan.findings.some(({code}: Finding): boolean => code === 'API_DOWN')) throw new ClusterDownException('The Kubernetes API does not answer')
            return plan
        })))
        let most: number = 0
        let fewest: number = Infinity
        let since: number = Date.now()
        let force: boolean = false
        const told: Set<string> = new Set()
        for (; ; await sleep(this.interval, undefined, {signal: signal})) {
            const pods: KubeObject[] = await this.ask(context, (): Promise<KubeObject[]> => this.kubernetes.list(`/api/v1/pods?fieldSelector=spec.nodeName%3D${name}`, signal))
            const {move, unmanaged} = sortPods(pods)
            await accept(unmanaged.map((pod: KubeObject): string => lossOf('unmanaged', pod.metadata)))
            const left: KubeObject[] = [...move, ...unmanaged]
            most = Math.max(most, left.length)
            context.progress(most - left.length, most, 'pods')
            if (!left.length) return context.waiting()
            if (left.length < fewest) {
                fewest = left.length
                since = Date.now()
                context.waiting()
            }
            const refused: Map<string, string> = new Map()
            //Nothing that goes by itself stands in the way
            let hopeless: boolean = false
            //Those that nothing makes again come last: as long as the others are waited for, taking it back loses none of them
            const next: KubeObject[] = move.length ? move : unmanaged
            for (const {metadata: {name: pod, namespace, deletionTimestamp}} of next) {
                if (deletionTimestamp) continue
                const key: string = `${namespace}/${pod}`
                const eviction: Eviction = await this.ask(context, (): Promise<Eviction> => this.kubernetes.evict(namespace!, pod, signal))
                const line: string = `${key}: ${eviction.result}${eviction.message ? `: ${eviction.message}` : ''}`
                if (!told.has(line)) context.log(line)
                told.add(line)
                if (eviction.result !== 'refused' && eviction.result !== 'misconfigured') continue
                if (force) {
                    context.log(`${key}: deleted, against its budget`)
                    await this.ask(context, (): Promise<boolean> => this.kubernetes.delete(`/api/v1/namespaces/${namespace}/pods/${pod}`, signal))
                    continue
                }
                refused.set(key, eviction.message ?? '')
                if (eviction.result === 'misconfigured') hopeless = true
            }
            const choice = context.choice()
            if (choice === 'continue') {
                since = Date.now()
                context.waiting()
            } else if (choice === 'force') {
                //What is ending already is left behind: it goes with the machine
                if (!refused.size) return context.waiting()
                force = true
                since = Date.now()
                context.waiting()
            } else if (Date.now() - since >= this.patience || hopeless && refused.size === next.length) {
                const names: string = (refused.size ? [...refused.keys()] : left.map(({metadata}: KubeObject): string => `${metadata.namespace}/${metadata.name}`)).join(', ')
                context.waiting({
                    code: refused.size ? 'WAIT_BUDGET' : 'WAIT_PODS',
                    params: {pods: names, count: refused.size || left.length},
                    raw: refused.size ? `${names}: ${[...new Set(refused.values())].join('; ')}` : `${names}: still ending`
                }, ['continue', 'force', 'cancel'])
            }
        }
    }

    protected async powerOff({node, operation, signal}: StepContext): Promise<void> {
        this.#inspections.get(node)?.abort()
        this.nodeAccess.disconnect(node)
        //One that never joined holds nothing: it may not even have booted far enough to power off
        if (operation.steps.some(({code}): boolean => code === 'leaveCluster')) await abortable(this.machines.powerOff(node), signal)
        else await this.machines.kill(node)
    }

    /**
     * Make Kubernetes forget the node. Its machine is off: a kubelet that runs would come back by itself
     */
    protected async leaveCluster(context: StepContext): Promise<void> {
        const path: string = `${NODES}/${context.node}`
        const node: KubeObject | undefined = await this.ask(context, (signal: AbortSignal): Promise<KubeObject | undefined> => this.kubernetes.get(path, signal))
        if (node) await this.rememberMarks(context, node)
        await this.deleteNode(context)
        await this.writeServer(context.signal)
    }

    protected async deleteNode(context: StepContext): Promise<void> {
        for (const former of [`${NODES}/${context.node}`, passwordOf(context.node)]) await this.ask(context, (signal: AbortSignal): Promise<boolean> => this.kubernetes.delete(former, signal))
    }

    /**
     * Make the server write its disk. What Kubernetes has confirmed may still be in the memory of its machine only: when the
     * power goes then, it is as if it had never been asked for (seen: a node that was removed, back in the cluster)
     */
    protected async writeServer(signal: AbortSignal): Promise<void> {
        await this.nodeAccess.run(this.registry.server.name, 'sync', {signal: signal, timeout: 120000})
    }

    /**
     * From here on there is no way back
     */
    protected async deleteDisk({node, operation}: StepContext): Promise<void> {
        //First the list: whatever remains after a power cut is known to be unfinished
        if (operation.kind === 'node.rebuild') await this.registry.recordInstallation(node, 'pending')
        await this.machines.deleteDisk(node)
        await this.seeds.remove(node)
    }

    protected async forget(context: StepContext): Promise<void> {
        const {node: name, operation} = context
        //Once more: after this nobody would look for it. The database of the server may have lost what it had confirmed
        if (operation.steps.some(({code}): boolean => code === 'leaveCluster')) await this.deleteNode(context)
        const node: NodeRecord | undefined = this.registry.find(name)
        if (node && isVm(node)) await this.machines.forget(node)
        //Its key and the host key it showed: nothing enters it any more
        if (node && !isVm(node)) await rm(this.spec.nodeDirectory(name), {recursive: true, force: true})
        if (node) await this.registry.forget(name)
        await this.dnsmasq.update()
    }

    /**
     * The way back from a removal, as long as the disk is there: the node runs and takes pods again, with what it had. The
     * pods that were moved away stay where they are
     */
    protected async takeBack(context: StepContext): Promise<void> {
        const {node: name} = context
        if (this.registry.get(name).installation === 'pending') return
        //A machine of somebody was never powered off
        if (!isVm(this.registry.get(name))) {
            await this.restoreMarks(context, true)
            await this.writeServer(context.signal)
            return void await this.clusterNodes.refresh(context.signal)
        }
        //The power button was pressed: the guest goes off all the same
        if (this.machines.isStopping(name)) await abortable(this.machines.ended(name), context.signal)
        const wasOff: boolean = !this.machines.isRunning(name)
        await this.startMachine(name)
        if (wasOff) await this.provisioner.reach(name, context.signal)
        await this.restoreMarks(context, true)
        await this.writeServer(context.signal)
        if (wasOff) await this.waitForReturn(context, context.signal)
        else await this.clusterNodes.refresh(context.signal)
    }

    /**
     * Remember what a Node is like, the first time
     */
    protected async rememberMarks({memory, remember}: StepContext, {metadata, spec}: KubeObject): Promise<void> {
        if (memory.marks) return
        const marks: Marks = {
            labels: metadata.labels ?? {},
            //These are put there by Kubernetes, according to the state of the node
            taints: ((spec?.taints ?? []) as Marks['taints']).filter(({key}): boolean => !key.startsWith('node.kubernetes.io/')),
            unschedulable: !!spec?.unschedulable
        }
        await remember({marks: marks})
    }

    /**
     * Give a Node what it had. It may have to register again first
     * @param context
     * @param cordon whether it stays cordoned when it was before, too: not for a new machine
     */
    protected async restoreMarks(context: StepContext, cordon: boolean): Promise<void> {
        const marks = context.memory.marks as Marks | undefined
        if (!marks) return
        const path: string = `${NODES}/${context.node}`
        for (const deadline: number = Date.now() + this.returnTimeout; !await this.ask(context, (signal: AbortSignal): Promise<KubeObject | undefined> => this.kubernetes.get(path, signal));) {
            if (Date.now() > deadline) throw new StepException('E_NOT_READY', '{node} has not come back into the cluster after {minutes} minutes', {node: context.node, minutes: Math.round(this.returnTimeout / 60000)})
            await sleep(this.interval, undefined, {signal: context.signal})
        }
        await this.ask(context, (signal: AbortSignal): Promise<void> => this.kubernetes.patch(path, {
            metadata: {labels: marks.labels, annotations: {[OPERATION_ANNOTATION]: null}},
            spec: {taints: marks.taints.length ? marks.taints : null, unschedulable: cordon && marks.unschedulable ? true : null}
        }, signal))
    }
}

/**
 * The name of something that would be lost, as it is kept with the operation
 */
function lossOf(allow: string, {name, namespace}: { name: string, namespace?: string }): string {
    return `${allow}:${namespace ? `${namespace}/` : ''}${name}`
}

/**
 * All that a plan says would be lost
 */
function lossesOf({findings}: Plan): string[] {
    return findings.filter(({level}: Finding): boolean => level === 'loss').flatMap(({allow, items}: Finding): string[] =>
        items ? items.map((item): string => lossOf(allow!, item)) : [allow!])
}
