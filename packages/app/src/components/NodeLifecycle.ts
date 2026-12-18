import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {existsSync} from 'node:fs'
import {rm} from 'node:fs/promises'
import {setTimeout as sleep} from 'node:timers/promises'
import type {Finding, NodeRole, Operation, Plan, Reason, StepCode} from 'shared'
import type {KubeObject} from 'shared/health'
import {BusyException, CapacityException, ExternalMachineException, NoServerException, NotConfirmedException, NotNowException, OnlyServerException, PlanChangedException, RefusedException} from '../exceptions/RefusedException.js'
import {StepException} from '../exceptions/StepException.js'
import {claimsOf, controllerOf, isFinished, livesOn, sortPods} from '../lib/drain.js'
import {ClusterDownException, type Eviction, isReadySince, CLAIMS, type KubernetesAccess, LEASES, NODES, passwordOf, VOLUMES} from '../lib/kubernetes.js'
import {forgetJoin} from '../lib/k3s.js'
import {isVm, type MachineSize, type NodeRecord} from '../lib/nodes.js'
import {isPastLimit, type OperationRecord, type Procedure, type StepContext} from '../lib/operations.js'
import {type ChangeFacts, finish, installationSteps, planDrain, planRemoval, planResize, planRole} from '../lib/plan.js'
import {abortable} from '../lib/signals.js'
import {sortClaims} from '../lib/volumes.js'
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
 * What k3s says about its etcd on a Node, and what it is told there
 */
const ETCD = {
    label: 'node-role.kubernetes.io/etcd',
    name: 'etcd.k3s.cattle.io/node-name',
    address: 'etcd.k3s.cattle.io/node-address',
    remove: 'etcd.k3s.cattle.io/remove',
    removed: 'etcd.k3s.cattle.io/removed-node-name'
} as const

/**
 * What the same set of changes does beside something: whether it makes a server before, whether any node is left at the end, and
 * whether this is the last one that goes, and the cluster with it
 */
export interface Planned {
    server: boolean
    /**
     * How many virtual machines it adds before: they take the next names
     */
    machines: number
    others: boolean
    last?: boolean
}

/**
 * Says on a Node which operation has cordoned it
 */
export const OPERATION_ANNOTATION: string = 'k3nest.dev/operation'

/**
 * A claim that goes with the disk of its volume, by namespace and name. The uids tell them from others that come under their names
 */
interface DroppedClaim {
    claim: string
    uid: string
    volume: string
    volumeUid: string
}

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
            leaveEtcd: (context: StepContext): Promise<void> => this.leaveEtcd(context),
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
                //What is half deleted can only be deleted
                if (operation.steps.find(({code}): boolean => code === 'deleteDisk')!.state !== 'done') return 'ask'
                await this.reportFailure(node, reason)
                return 'end'
            },
            onRestart: async ({operation}: OperationRecord): Promise<'go on' | 'ask' | 'end'> => {
                if (!isPastLimit(operation)) return 'ask'
                const deleted: boolean = operation.steps.find(({code}): boolean => code === 'deleteDisk')!.state === 'done'
                if (!deleted || !this.machines.hasDisk(operation.node!)) return 'go on'
                await this.reportFailure(operation.node!, {code: 'E_INTERRUPTED', raw: 'its installation was interrupted'})
                return 'end'
            }
        })
        this.operations.define('node.role', {
            steps: {
                leaveEtcd: leave.leaveEtcd,
                switchRole: (context: StepContext): Promise<void> => this.switchRole(context),
                waitReady: (context: StepContext): Promise<void> => this.waitForRole(context)
            },
            undo: (context: StepContext): Promise<void> => this.registry.recordLeaving(context.node, false),
            //Once its former role is taken away, it is a node that was not finished, in the new one: to be rebuilt or removed
            onFailure: async ({node, input, operation}: StepContext, reason: Reason): Promise<'ask' | 'end'> => {
                if (operation.steps.find(({code}): boolean => code === 'switchRole')!.state === 'pending') return 'ask'
                await this.registry.recordRole(node, input.role as NodeRole)
                await this.reportFailure(node, reason)
                return 'end'
            },
            onRestart: async ({operation}: OperationRecord): Promise<'go on' | 'ask'> => isPastLimit(operation) ? 'go on' : 'ask'
        })
        this.operations.define('node.resize', {
            steps: {
                cordon: leave.cordon,
                drain: leave.drain,
                powerOff: leave.powerOff,
                resize: (context: StepContext): Promise<void> => this.resize(context),
                start: install.start,
                reach: install.reach,
                waitReady: (context: StepContext): Promise<void> => this.whileRunning(context, async (signal: AbortSignal): Promise<void> => {
                    await this.waitForReturn(context, signal)
                    await this.restoreMarks(context, true)
                    await this.registry.recordLeaving(context.node, false)
                })
            },
            undo: (context: StepContext): Promise<void> => this.resizeBack(context),
            onFailure: async (): Promise<'ask'> => 'ask',
            onRestart: async (): Promise<'ask'> => 'ask'
        })
        this.operations.define('node.drain', {
            steps: {
                //The node is not leaving: it stays what it is to k3nest, the only server too
                cordon: async (context: StepContext): Promise<void> => {
                    const node: KubeObject | undefined = await this.ask(context, (signal: AbortSignal): Promise<KubeObject | undefined> => this.kubernetes.get(`${NODES}/${context.node}`, signal))
                    if (context.memory.closed === undefined) await context.remember({closed: !!node?.spec?.unschedulable})
                    await this.setSchedulable(context, false)
                },
                drain: leave.drain
            },
            undo: async (context: StepContext): Promise<void> => {
                if (context.memory.closed === false) await this.setSchedulable(context, true)
            },
            onFailure: async (): Promise<'ask'> => 'ask',
            onRestart: async (): Promise<'ask'> => 'ask'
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
     * @param role of each
     * @param signal
     * @param planned what the same set of changes does before
     */
    public async planAdd(size: Partial<MachineSize>, count: number, role: NodeRole, signal: AbortSignal, planned: Pick<Planned, 'server' | 'machines'> = {server: false, machines: 0}): Promise<Plan> {
        this.checkOpen()
        const whole: MachineSize = this.sizeOf(size)
        const {architecture} = this.host.plan
        const {server} = this.registry
        const findings: Finding[] = [
            {code: 'NAMES', level: 'ok', group: 'name', params: {names: this.registry.nextNames(planned.machines + count, await this.knownNames(signal)).slice(planned.machines).join(', '), count: count, cpus: whole.cpus, memory: whole.memory, disk: whole.disk}}
        ]
        if (!server && planned.server) findings.push({code: 'SERVER_PLANNED', level: 'ok', group: 'cluster'})
        else if (!server) findings.push(role === 'server' ? {code: 'FIRST_SERVER', level: 'ok', group: 'cluster'} : {code: 'NO_SERVER', level: 'blocker', group: 'cluster'})
        else if (server.failure) findings.push({code: 'SERVER_FAILED', level: 'blocker', group: 'cluster', params: {node: server.name}})
        else if (server.installation !== 'complete' || this.clusterNodes.failure) findings.push({code: 'SERVER_NOT_READY', level: 'warning', group: 'cluster', params: {node: server.name}})
        else findings.push({code: 'SERVER_READY', level: 'ok', group: 'cluster', params: {node: server.name}})
        const version: string = await this.releases.version()
        const cached: boolean = existsSync(this.baseImages.file) && this.releases.has(version, architecture)
        findings.push({code: cached ? 'FILES_CACHED' : 'FILES_TO_DOWNLOAD', level: cached ? 'ok' : 'note', group: 'host', params: {version: version}})
        findings.push(...await this.capacity.assess(whole, count))
        return finish('node.add', JSON.stringify([whole, count, role]), findings, installationSteps(!server && role === 'server' && !planned.server))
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
    public async add(size: Partial<MachineSize>, count: number, role: NodeRole, by: Operation['by'], options: { plan?: string, force?: boolean, vouch?: (plan: Plan) => void }, signal: AbortSignal): Promise<Operation[]> {
        const plan: Plan = await this.planAdd(size, count, role, signal)
        if (options.plan !== undefined && options.plan !== plan.hash) throw new PlanChangedException('The situation has changed since the plan was made: look at it again')
        const blockers: Finding[] = plan.findings.filter(({level, group}: Finding): boolean => level === 'blocker' && !(options.force && group === 'host'))
        if (blockers.some(({code}: Finding): boolean => code === 'SERVER_FAILED')) throw new RefusedException('The server of the cluster is not installed: rebuild it first')
        if (blockers.some(({code}: Finding): boolean => code === 'NO_SERVER')) throw new NoServerException('There is no cluster yet: add a server first')
        if (blockers.length) throw new CapacityException('This host has no room for it: {problems}', {problems: blockers.map(({code}: Finding): string => code).join(', ')})
        options.vouch?.(plan)
        return this.enlist(size, count, role, by, {force: !!options.force}, signal)
    }

    /**
     * Put new nodes in the list and order their installation. Servers come one after the other: etcd takes one new member at a
     * time
     * @param size
     * @param count
     * @param role
     * @param by
     * @param options force: although the host has no room; after: what has to be done before; lan: the address of the one machine in the
     * local network
     * @param signal
     */
    public async enlist(size: Partial<MachineSize>, count: number, role: NodeRole, by: Operation['by'], {force, after = [], lan}: { force: boolean, after?: string[], lan?: string }, signal: AbortSignal): Promise<Operation[]> {
        const operations: Operation[] = []
        for (let added: number = 0; added < count; added++) {
            const node: NodeRecord = await this.registry.add(this.sizeOf(size), role, this.host.plan.architecture, by, await this.knownNames(signal), lan)
            await this.dnsmasq.update()
            const former: Operation | undefined = role === 'server' ? operations.at(-1) : undefined
            operations.push(await this.install(node.name, by, {force: force}, former ? [former.id] : after))
        }
        return operations
    }

    /**
     * Install a node that is in the list and has no disk yet
     * @param name
     * @param by
     * @param input
     * @param after what has to be done before
     */
    public async install(name: string, by: Operation['by'] = SUPERVISOR, input: { force: boolean } = {force: true}, after: string[] = []): Promise<Operation> {
        const node: NodeRecord = this.registry.vm(name)
        return this.operations.start({
            kind: 'node.add',
            node: name,
            by: by,
            steps: installationSteps(this.registry.founds(name)),
            input: input,
            after: after,
            //The others wait for the one that makes the cluster: it never waits for them
            ...(this.registry.founds(name) ? {} : {lane: 'install'})
        })
    }

    /**
     * What removing or rebuilding a node would do
     * @param name
     * @param kind
     * @param signal
     * @param planned what the same set of changes does before
     */
    public async planRemoval(name: string, kind: 'node.remove' | 'node.rebuild', signal: AbortSignal, planned?: Planned): Promise<Plan> {
        this.checkOpen()
        return this.planNow(this.registry.get(name), kind, signal, this.busy(name), planned)
    }

    protected busy(name: string): Finding | undefined {
        const other: Operation | undefined = this.operations.of(name)
        return other && {code: 'NODE_BUSY', level: 'blocker', group: 'cluster', params: {node: name, operation: other.id, kind: other.kind}}
    }

    /**
     * What another role would do to a node
     * @param name
     * @param role
     * @param signal
     * @param planned what the same set of changes does before
     */
    public async planRole(name: string, role: NodeRole, signal: AbortSignal, planned?: Planned): Promise<Plan> {
        return planRole(await this.changeFacts(name, signal), role, !!planned?.server)
    }

    /**
     * What another size would do to a virtual machine
     * @param name
     * @param size
     * @param signal
     */
    public async planResize(name: string, size: MachineSize, signal: AbortSignal): Promise<Plan> {
        const facts: ChangeFacts = await this.changeFacts(name, signal)
        return planResize(facts, size, isVm(facts.node) ? await this.capacity.assessResize(name, facts.node.vm, size) : [])
    }

    /**
     * What draining a node would do
     * @param name
     * @param signal
     */
    public async planDrain(name: string, signal: AbortSignal): Promise<Plan> {
        const facts: ChangeFacts = await this.changeFacts(name, signal)
        if (facts.kubernetes) facts.kubernetes.volumes = await this.kubernetes.list(VOLUMES, signal)
        return planDrain(facts)
    }

    /**
     * Drain a node, as a person ordered it after having seen the plan. It takes no new pods until somebody lets them
     * @param name
     * @param confirmation
     * @param signal
     */
    public async drainNode(name: string, confirmation: Confirmation, signal: AbortSignal): Promise<Operation> {
        const plan: Plan = await this.planDrain(name, signal)
        const blocker: Finding | undefined = plan.findings.find(({level}: Finding): boolean => level === 'blocker')
        if (blocker?.code === 'NODE_BUSY') throw new BusyException('{node} has an operation that is not over: {kind} ({operation})', {...blocker.params})
        if (blocker) throw new RefusedException('{node} cannot be drained: {code}', {node: name, code: blocker.code})
        checkConfirmation(plan, name, confirmation)
        this.log.warn('%s is being drained, as ordered', name)
        return this.operations.start({kind: plan.kind, node: name, by: confirmation.by, steps: plan.steps, input: {accepted: lossesOf(plan)}, lane: 'room'})
    }

    protected async changeFacts(name: string, signal: AbortSignal): Promise<ChangeFacts> {
        this.checkOpen()
        const node: NodeRecord = this.registry.get(name)
        const busy: Finding | undefined = this.busy(name)
        const list = (path: string): Promise<KubeObject[]> => this.kubernetes.list(path, signal)
        const read: KubeObject[][] | undefined = this.registry.server?.installation === 'complete' ? await Promise.all([
            list(NODES),
            list('/api/v1/pods'),
            list('/apis/policy/v1/poddisruptionbudgets')
        ]).catch((error: Error): undefined => {
            if (error instanceof ClusterDownException) return undefined
            throw error
        }) : undefined
        await this.clusterNodes.refresh(signal)
        return {
            node: node,
            ...(busy ? {busy: busy} : {}),
            ...(read ? {kubernetes: {nodes: read[0], pods: read[1], volumes: [], budgets: read[2]}} : {}),
            alive: (!isVm(node) || this.machines.isRunning(name)) && !!this.clusterNodes.of(name)?.ready,
            servers: this.registry.servers.filter(({installation}: NodeRecord): boolean => installation === 'complete').length
        }
    }

    /**
     * Order what a plan of a role or a size says
     * @param plan
     * @param node
     * @param input
     * @param by
     * @param after what has to be done before
     */
    public async change({kind, steps}: Plan, node: string, input: { role: NodeRole } | { size: MachineSize }, by: Operation['by'], after: string[]): Promise<Operation> {
        this.log.warn('%s: %s, as ordered', node, 'role' in input ? `it becomes ${input.role}` : `it gets ${input.size.cpus} CPU, ${input.size.memory} MiB and ${input.size.disk}`)
        return this.operations.start({kind: kind, node: node, by: by, steps: steps, input: {...input}, lane: 'room', after: after})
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
        checkConfirmation(plan, name, confirmation)
        return this.takeOut(plan, name, confirmation.by)
    }

    /**
     * Order what a plan to remove or rebuild a node says
     * @param plan that was confirmed
     * @param name
     * @param by
     * @param after what has to be done before
     */
    public async takeOut(plan: Plan, name: string, by: Operation['by'], after: string[] = []): Promise<Operation> {
        const {kind} = plan
        this.log.warn('%s is being %s, as ordered', name, kind === 'node.remove' ? 'removed' : 'rebuilt')
        const inCluster: boolean = plan.steps.includes('leaveCluster')
        const lane: OperationOrder['lane'] | undefined = inCluster ? 'room' : kind === 'node.rebuild' && !this.registry.founds(name) ? 'install' : undefined
        return this.operations.start({
            kind: kind,
            node: name,
            by: by,
            steps: plan.steps,
            input: {accepted: lossesOf(plan), force: true},
            after: after,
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

    public checkOpen(): void {
        if (!this.#open) throw new NotNowException('The supervisor is starting: try again in a moment')
    }

    /**
     * The size of a new virtual machine: what is left out is as the options of the container say
     */
    public sizeOf({cpus, memory, disk}: Partial<MachineSize>): MachineSize {
        const {nodeSize} = this.spec
        return {cpus: cpus ?? nodeSize.cpus, memory: memory ?? nodeSize.memory, disk: disk ?? nodeSize.disk}
    }

    /**
     * The names that Kubernetes knows. While it does not answer, none: the numbers never come back, so this is only for a
     * Node that somebody else has made
     */
    protected async knownNames(signal: AbortSignal): Promise<Set<string>> {
        if (this.registry.server?.installation === 'complete') await this.clusterNodes.refresh(signal)
        return this.clusterNodes.names ?? new Set()
    }

    protected async planNow(node: NodeRecord, kind: 'node.remove' | 'node.rebuild', signal: AbortSignal, busy?: Finding, planned?: Planned): Promise<Plan> {
        const cluster: boolean = this.registry.server?.installation === 'complete'
        const list = (path: string): Promise<KubeObject[]> => this.kubernetes.list(path, signal)
        const down = (error: Error): undefined => {
            if (error instanceof ClusterDownException) return undefined
            throw error
        }
        const lastServer: boolean = node.role === 'server' && (planned?.last || !planned?.server && !this.registry.joinAddress(node.name))
        //With the last server goes everything: there is nothing to look at
        const nodes: KubeObject[] | undefined = cluster && !lastServer ? await list(NODES).catch(down) : undefined
        const known: boolean = !!nodes?.some(({metadata}: KubeObject): boolean => metadata.name === node.name)
        const content = known ? await Promise.all([
            list('/api/v1/pods'),
            list(VOLUMES),
            list('/apis/policy/v1/poddisruptionbudgets'),
            list(CLAIMS)
        ]).catch(down) : [[], [], [], []]
        await this.clusterNodes.refresh(signal)
        return planRemoval({
            kind: kind,
            node: node,
            cluster: cluster,
            lastServer: lastServer,
            others: planned?.others ?? this.registry.nodes.length > 1,
            ...(busy ? {busy: busy} : {}),
            ...(nodes && content ? {kubernetes: {nodes: nodes, pods: content[0], volumes: content[1], budgets: content[2], claims: content[3]}} : {}),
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
            //The one that was to make the cluster was given up
            if (this.registry.founds(context.node)) return context.waiting()
            if (this.registry.joinAddress(context.node) && await this.kubernetes.isReady(signal)) return context.waiting()
            //It waits all the same: the server can be rebuilt
            if (server?.failure) context.waiting({code: 'WAIT_SERVER', params: {node: server.name}, raw: `${server.name}, the server, is not installed`})
            else context.waiting()
        }
    }

    /**
     * Stop installing a node. One without a disk is taken off the list, the others stay as they are: to be rebuilt or removed
     */
    protected async cancelInstallation({node: name}: StepContext): Promise<void> {
        const node: NodeRecord | undefined = this.registry.find(name)
        if (!node) return
        if (this.machines.hasDisk(name)) return this.reportFailure(name, {code: 'E_CANCELLED', raw: 'its installation was cancelled'})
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
        //From now on k3nest turns to another server, and nodes join that one
        await this.registry.recordLeaving(context.node, true)
        const path: string = `${NODES}/${context.node}`
        const node: KubeObject | undefined = await this.ask(context, (signal: AbortSignal): Promise<KubeObject | undefined> => this.kubernetes.get(path, signal))
        if (!node) return
        await this.rememberMarks(context, node)
        await this.ask(context, (signal: AbortSignal): Promise<void> => this.kubernetes.patch(path, {
            metadata: {annotations: {[OPERATION_ANNOTATION]: context.operation.id}},
            spec: {unschedulable: true}
        }, signal))
    }

    protected async setSchedulable(context: StepContext, schedulable: boolean): Promise<void> {
        await this.ask(context, (signal: AbortSignal): Promise<void> => this.kubernetes.patch(`${NODES}/${context.node}`, {spec: {unschedulable: schedulable ? null : true}}, signal))
    }

    /**
     * Move the pods of the node away, with the rules of "kubectl drain". A budget that does not allow it is waited for, and
     * after a while the person is asked
     */
    protected async drain(context: StepContext): Promise<void> {
        const {node: name, signal} = context
        //The node comes back with all it has: what nothing makes again stays there
        const comesBack: boolean = context.operation.kind === 'node.resize'
        const accepted: Set<string> = new Set(context.memory.accepted as string[] | undefined ?? (context.input.accepted ?? []) as string[])
        const accept = async (losses: string[]): Promise<void> => {
            const unknown: string[] = losses.filter((loss: string): boolean => !accepted.has(loss))
            if (!unknown.length) return
            await context.ask({code: 'WAIT_NEW_LOSSES', params: {losses: unknown.join(', ')}, raw: `this would be lost too, and was not in the plan: ${unknown.join(', ')}`}, ['force', 'cancel'])
            for (const loss of unknown) accepted.add(loss)
            await context.remember({accepted: [...accepted]})
        }
        //From here on no pod comes: what has come since the plan was made is seen now
        const node: NodeRecord = this.registry.get(name)
        if (!comesBack) await accept(lossesOf(await this.ask(context, async (): Promise<Plan> => {
            const {kind} = context.operation
            const plan: Plan = kind === 'node.drain' ? await this.planDrain(name, signal) : await this.planNow(node, kind as 'node.remove' | 'node.rebuild', signal)
            if (plan.findings.some(({code}: Finding): boolean => ['API_DOWN', 'SERVER_API_SILENT', 'API_SILENT'].includes(code))) throw new ClusterDownException('The Kubernetes API does not answer')
            return plan
        })))
        let most: number = 0
        let fewest: number = Infinity
        let since: number = Date.now()
        let force: boolean = false
        const told: Set<string> = new Set()
        for (; ; await sleep(this.interval, undefined, {signal: signal})) {
            const pods: KubeObject[] = await this.ask(context, (): Promise<KubeObject[]> => this.kubernetes.list(`/api/v1/pods?fieldSelector=spec.nodeName%3D${name}`, signal))
            const {move, unmanaged: alone} = sortPods(pods)
            const unmanaged: KubeObject[] = comesBack ? [] : alone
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

    /**
     * Press the power button of a machine and wait until it is off
     * @param name
     * @param signal
     */
    public async switchOff(name: string, signal: AbortSignal): Promise<void> {
        this.#inspections.get(name)?.abort()
        this.nodeAccess.disconnect(name)
        await abortable(this.machines.powerOff(name), signal)
    }

    protected async powerOff({node, operation, signal}: StepContext): Promise<void> {
        this.#inspections.get(node)?.abort()
        this.nodeAccess.disconnect(node)
        //k3nest turns to another server meanwhile, where there is one
        if (operation.kind === 'node.resize') await this.registry.recordLeaving(node, true)
        //One that never joined holds nothing: it may not even have booted far enough to power off
        if (operation.steps.some(({code}): boolean => code === 'leaveCluster' || code === 'resize')) await this.switchOff(node, signal)
        else await this.machines.kill(node)
    }

    /**
     * Make Kubernetes forget the node. Its machine is off: a kubelet that runs would come back by itself
     */
    /**
     * Take a server out of etcd while it runs, by the annotation k3s has for it: its Node stays, with its pods. It does
     * not join again when k3s is started there: see forgetJoin()
     */
    protected async leaveEtcd(context: StepContext): Promise<void> {
        const {node: name, signal} = context
        if (!this.registry.joinAddress(name)) throw new StepException('E_ONLY_SERVER', '{node} is the only server: without it there is no cluster', {node: name})
        await this.registry.recordLeaving(name, true)
        const path: string = `${NODES}/${name}`
        for (const deadline: number = Date.now() + this.patience; ; await sleep(Math.min(this.interval, 1000), undefined, {signal: signal})) {
            const node: KubeObject | undefined = await this.ask(context, (stop: AbortSignal): Promise<KubeObject | undefined> => this.kubernetes.get(path, stop))
            const {annotations = {}, labels = {}} = node?.metadata ?? {}
            if (!node || labels[ETCD.label] === undefined || annotations[ETCD.removed] && !annotations[ETCD.name]) return
            //k3s takes it away when etcd has refused: it is asked again
            if (annotations[ETCD.remove] !== 'true') await this.ask(context, (stop: AbortSignal): Promise<void> => this.kubernetes.patch(path, {metadata: {annotations: {[ETCD.remove]: 'true'}}}, stop))
            //Its machine must not go off yet: the others might be left without a majority
            if (Date.now() > deadline) throw new StepException('E_ETCD_STAYS', '{node} did not leave etcd within {minutes} minutes', {node: name, minutes: Math.round(this.patience / 60000)})
        }
    }

    protected async leaveCluster(context: StepContext): Promise<void> {
        const path: string = `${NODES}/${context.node}`
        const node: KubeObject | undefined = await this.ask(context, (signal: AbortSignal): Promise<KubeObject | undefined> => this.kubernetes.get(path, signal))
        if (node) await this.rememberMarks(context, node)
        await this.deleteNode(context)
    }

    protected async deleteNode(context: StepContext): Promise<void> {
        for (const former of [`${NODES}/${context.node}`, passwordOf(context.node)]) await this.ask(context, (signal: AbortSignal): Promise<boolean> => this.kubernetes.delete(former, signal))
    }

    /**
     * From here on there is no way back
     */
    protected async deleteDisk(context: StepContext): Promise<void> {
        const {node, operation} = context
        //First the list: whatever remains after a power cut is known to be unfinished
        if (operation.kind === 'node.rebuild') await this.registry.recordInstallation(node, 'pending')
        await this.machines.deleteDisk(node)
        await this.seeds.remove(node)
        //One that never joined has none, and after the only server nobody would answer
        if (operation.steps.some(({code}): boolean => code === 'leaveCluster')) await this.dropVolumes(context)
    }

    /**
     * Delete the claims for volumes that were on the disk, where an operator has the same data elsewhere. Such a claim stays bound to its
     * volume for ever: its pod waits for a node that does not come back, or, when the node is built again under its name, is sent there and
     * finds nothing. Without it the operator makes the instance again (both seen with CloudNativePG, 2026-12-18). What is to be deleted is
     * written down first, as a second run would find nothing to go by
     */
    protected async dropVolumes(context: StepContext): Promise<void> {
        const {node: name, signal} = context
        const ask = <T>(question: () => Promise<T>): Promise<T> => this.ask(context, question)
        if (!context.memory.dropped) {
            const [volumes, all] = await ask((): Promise<KubeObject[][]> => Promise.all([this.kubernetes.list(VOLUMES, signal), this.kubernetes.list(CLAIMS, signal)]))
            const lost: KubeObject[] = volumes.filter((volume: KubeObject): boolean => livesOn(volume, name))
            await context.remember({dropped: sortClaims(all, lost).renewed.map(({metadata, spec}: KubeObject): DroppedClaim => ({
                claim: `${metadata.namespace}/${metadata.name}`, uid: metadata.uid!, volume: spec!.volumeName, volumeUid: lost.find((volume: KubeObject): boolean => volume.metadata.name === spec!.volumeName)!.metadata.uid!
            }))})
        }
        const dropped = context.memory.dropped as DroppedClaim[]
        const pathOf = (claim: string): string => `/api/v1/namespaces/${claim.replace('/', '/persistentvolumeclaims/')}`
        for (const {claim, uid} of dropped) await ask((): Promise<boolean> => this.kubernetes.delete(pathOf(claim), signal, uid))
        //A claim stays for as long as a pod that had a node is there: those of this node go within a minute or two
        let left: DroppedClaim[] = dropped
        for (const deadline: number = Date.now() + this.patience; left.length && Date.now() < deadline; left.length && await sleep(Math.min(this.interval, 3000), undefined, {signal: signal})) {
            const found: (KubeObject | undefined)[] = await ask((): Promise<(KubeObject | undefined)[]> => Promise.all(left.map(({claim}: DroppedClaim): Promise<KubeObject | undefined> => this.kubernetes.get(pathOf(claim), signal))))
            left = left.filter(({uid}: DroppedClaim, i: number): boolean => found[i]?.metadata.uid === uid)
        }
        if (left.length) context.log(`deleted, but something still holds them: ${left.map(({claim}: DroppedClaim): string => claim).join(', ')}`)
        const gone: DroppedClaim[] = dropped.filter((one: DroppedClaim): boolean => !left.includes(one))
        for (const {volume, volumeUid} of gone) await ask((): Promise<boolean> => this.kubernetes.delete(`${VOLUMES}/${volume}`, signal, volumeUid))
        if (!gone.length) return
        //Who made these pods makes them again, with a new claim
        const names: ReadonlySet<string> = new Set(gone.map(({claim}: DroppedClaim): string => claim))
        const waiting: KubeObject[] = (await ask((): Promise<KubeObject[]> => this.kubernetes.list('/api/v1/pods', signal)))
            .filter((pod: KubeObject): boolean => !pod.spec?.nodeName && !isFinished(pod) && !!controllerOf(pod) && claimsOf(pod).some((claim: string): boolean => names.has(claim)))
        for (const {metadata} of waiting) await ask((): Promise<boolean> => this.kubernetes.delete(`/api/v1/namespaces/${metadata.namespace}/pods/${metadata.name}`, signal, metadata.uid))
        context.log(`deleted with the disk: ${[...names].join(', ')}`)
        this.log.warn('%s is gone, and with it the claims for volumes on its disk that others have copies of: %s', name, [...names].join(', '))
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

    // -------------------------------------------------------------------------------------------------- changing

    /**
     * Give a node the other role, where it is
     */
    protected async switchRole(context: StepContext): Promise<void> {
        const {node: name, input, signal} = context
        await context.remember({switched: new Date().toISOString()})
        if (isVm(this.registry.get(name))) await this.provisioner.switchRole(name, input.role as NodeRole, signal)
        else await this.externalMachines.switchRole(name, input.role as NodeRole, signal)
    }

    /**
     * Wait until a node is there in its new role: its kubelet has renewed its lease since, and a server is a member of etcd
     */
    protected async waitForRole(context: StepContext): Promise<void> {
        const {node: name, input, memory, signal} = context
        const role = input.role as NodeRole
        const path: string = `${NODES}/${name}`
        for (const deadline: number = Date.now() + this.returnTimeout; ; await sleep(Math.min(this.interval, 3000), undefined, {signal: signal})) {
            if (Date.now() > deadline) throw new StepException('E_NOT_READY', '{node} was not ready after {minutes} minutes', {node: name, minutes: Math.round(this.returnTimeout / 60000)})
            const [node, lease] = await this.ask(context, (stop: AbortSignal): Promise<(KubeObject | undefined)[]> => Promise.all([this.kubernetes.get(path, stop), this.kubernetes.get(`${LEASES}/${name}`, stop)]))
            if (!node || !lease || !isReadySince(node, [lease], new Date(memory.switched as string))) continue
            if (role === 'agent' || node.metadata.annotations?.[ETCD.address]) break
        }
        //k3s leaves these on one that is no server any more. With the name it had in etcd still there, it would not be taken out
        //of etcd when it is removed as a server later
        if (role === 'agent') await this.ask(context, (stop: AbortSignal): Promise<void> => this.kubernetes.patch(path, {metadata: {
            labels: {[ETCD.label]: null, 'node-role.kubernetes.io/control-plane': null},
            annotations: {[ETCD.remove]: null, [ETCD.removed]: null, [ETCD.name]: null, [ETCD.address]: null}
        }}, stop))
        if (role === 'server') await this.nodeAccess.runAsRoot(name, forgetJoin(), {signal: signal, timeout: 60000})
        await this.nodeAccess.run(name, 'sync', {signal: signal, timeout: 120000})
        await this.externalMachines.dropToken(name, signal)
        await this.registry.recordRole(name, role)
        await this.clusterNodes.refresh(signal)
        this.log.info('%s is %s now', name, role === 'server' ? 'a server' : 'an agent')
    }

    /**
     * Give a virtual machine that is off its new size
     */
    protected async resize(context: StepContext): Promise<void> {
        const size = context.input.size as MachineSize
        //After an end of the supervisor it may run again
        if (this.machines.isRunning(context.node)) await this.powerOff(context)
        await context.remember({former: context.memory.former ?? this.registry.vm(context.node).vm})
        await this.machines.growDisk(context.node, size.disk)
        await this.registry.recordSize(context.node, size)
    }

    /**
     * Give a virtual machine back the processors and the memory it had: it may not even start with the new ones. Its disk stays
     * as large as it has become
     */
    protected async resizeBack(context: StepContext): Promise<void> {
        const former = context.memory.former as MachineSize | undefined
        if (former) {
            if (this.machines.isRunning(context.node)) await this.powerOff(context)
            await this.registry.recordSize(context.node, {...former, disk: this.registry.vm(context.node).vm.disk})
        }
        await this.takeBack(context)
    }

    /**
     * The way back from a removal, as long as the disk is there: the node runs and takes pods again, with what it had. The
     * pods that were moved away stay where they are
     */
    protected async takeBack(context: StepContext): Promise<void> {
        const {node: name} = context
        if (this.registry.get(name).installation === 'pending') return
        await this.registry.recordLeaving(name, false)
        //A machine of somebody was never powered off
        if (!isVm(this.registry.get(name))) {
            await this.restoreMarks(context, true)
                return void await this.clusterNodes.refresh(context.signal)
        }
        //The power button was pressed: the guest goes off all the same
        if (this.machines.isStopping(name)) await abortable(this.machines.ended(name), context.signal)
        const wasOff: boolean = !this.machines.isRunning(name)
        await this.startMachine(name)
        if (wasOff) await this.provisioner.reach(name, context.signal)
        await this.restoreMarks(context, true)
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
 * See that a person has agreed to the plan as it is now. Nothing is waited for from here until the order is taken
 * @param plan made a moment ago
 * @param name of the node it is about
 * @param confirmation
 */
export function checkConfirmation(plan: Plan, name: string, confirmation: Confirmation): void {
    if (confirmation.plan !== plan.hash) throw new PlanChangedException('The situation has changed since the plan was made: look at it again')
    const missing: string[] = plan.findings.map(({allow}: Finding): string | undefined => allow).filter((key): key is string => !!key && !confirmation.allow.includes(key))
    if (missing.length) throw new NotConfirmedException('What would be lost was not accepted: {losses}', {losses: missing.join(', ')})
    if (plan.confirm === 'typed' && confirmation.confirm !== name) throw new NotConfirmedException('Something would be lost: the name of the node has to be given')
    confirmation.vouch?.(plan)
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
