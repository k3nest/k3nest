import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {setTimeout as sleep} from 'node:timers/promises'
import {type Finding, LEFT_OUT, type Operation, type Plan} from 'shared'
import type {KubeObject} from 'shared/health'
import {RefusedException} from '../exceptions/RefusedException.js'
import {StepException} from '../exceptions/StepException.js'
import {ClusterDownException, isReadySince, type KubernetesAccess, LEASES, NODES} from '../lib/kubernetes.js'
import {isLeftOut, isVm, type NodeRecord} from '../lib/nodes.js'
import {isOpen, isPastLimit, type OperationRecord, type StepContext} from '../lib/operations.js'
import {mayBeMember, planRecovery} from '../lib/plan.js'
import {abortable} from '../lib/signals.js'
import type {ClusterApi} from './ClusterApi.js'
import type {ClusterNodes} from './ClusterNodes.js'
import type {ExternalMachines} from './ExternalMachines.js'
import type {Machines} from './Machines.js'
import {checkConfirmation, type Confirmation, type NodeLifecycle, OPERATION_ANNOTATION} from './NodeLifecycle.js'
import type {NodeRegistry} from './NodeRegistry.js'
import type {Operations} from './Operations.js'
import type {Provisioner} from './Provisioner.js'

/**
 * Lets the cluster go on with one of its servers when so many others are lost for good that etcd has no majority any more (the
 * user's decision, 2026-12-16). A person orders it, for a server of their choice. Nothing is destroyed: the other servers are
 * switched off and left out of the cluster, and stay in the list as nodes to be rebuilt or removed
 */
export class ClusterRecovery extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('registry')
    protected readonly registry: NodeRegistry

    @Inject('machines')
    protected readonly machines: Machines

    @Inject('operations')
    protected readonly operations: Operations

    @Inject('provisioner')
    protected readonly provisioner: Provisioner

    @Inject('kubernetes')
    protected readonly kubernetes: KubernetesAccess

    @Inject('clusterApi')
    protected readonly clusterApi: Pick<ClusterApi, 'answers' | 'silentSince'>

    @Inject('clusterNodes')
    protected readonly clusterNodes: ClusterNodes

    @Inject('externalMachines')
    protected readonly externalMachines: ExternalMachines

    @Inject('lifecycle')
    protected readonly lifecycle: NodeLifecycle

    /**
     * How long the API has to have been silent, in milliseconds: a cluster that starts is silent too, and comes by itself
     */
    @Configurable(DTO.Number().integer().min(0))
    protected readonly patience: number = 5 * 60000

    /**
     * How long the server may take to be ready again, in milliseconds
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly returnTimeout: number = 15 * 60000

    @Configurable(DTO.Number().integer().min(1))
    protected readonly interval: number = 3000

    protected async init(): Promise<void> {
        this.operations.define('cluster.recover', {
            steps: {
                stopServers: (context: StepContext): Promise<void> => this.stopOthers(context),
                resetEtcd: (context: StepContext): Promise<void> => this.reset(context),
                waitReady: (context: StepContext): Promise<void> => this.waitForReturn(context)
            },
            undo: (context: StepContext): Promise<void> => this.startOthers(context),
            //Never tried again as it is: the others may have come back meanwhile. Another attempt begins with a plan, and all it looks at
            onFailure: async ({operation}: StepContext): Promise<'ask' | 'end'> => isPastLimit(operation) ? 'end' : 'ask',
            onRestart: async ({operation}: OperationRecord): Promise<'go on' | 'ask'> => isPastLimit(operation) ? 'go on' : 'ask'
        })
    }

    /**
     * What it would do to go on with one server alone
     * @param name of the server
     * @param signal
     */
    public async plan(name: string, signal: AbortSignal): Promise<Plan> {
        this.lifecycle.checkOpen()
        const node: NodeRecord = this.registry.get(name)
        const member: boolean = node.role === 'server' && node.installation === 'complete' && mayBeMember(node, this.operations.of(name))
        const others: NodeRecord[] = this.membersBeside(name)
        const entered: boolean = member && (!isVm(node) || this.machines.isRunning(name))
        const [answers, etcd] = await Promise.all([
            this.answers([node, ...others], signal),
            entered ? this.provisioner.etcdOf(name, signal).catch((): undefined => signal.throwIfAborted() as undefined) : undefined
        ])
        const {silentSince} = this.clusterApi
        const recovering: Operation | undefined = this.operations.all.find((operation: Operation): boolean => operation.kind === 'cluster.recover' && isOpen(operation))
        return planRecovery({
            node: node,
            member: member,
            others: others.map((other: NodeRecord): { node: NodeRecord, running?: boolean } => ({node: other, ...isVm(other) ? {running: this.machines.isRunning(other.name)} : {}})),
            operations: [node, ...others].map(({name: one}: NodeRecord): Operation | undefined => this.operations.of(one)).filter((operation): operation is Operation => !!operation),
            ...recovering ? {recovering: recovering} : {},
            answers: answers,
            patience: Math.round(this.patience / 60000),
            silent: !!silentSince && Date.now() - silentSince.getTime() >= this.patience,
            ...etcd ? {etcd: etcd} : {}
        })
    }

    /**
     * Go on with one server alone, as a person ordered it after having seen the plan
     * @param name
     * @param confirmation
     * @param signal
     */
    public async recover(name: string, confirmation: Confirmation, signal: AbortSignal): Promise<Operation> {
        const plan: Plan = await this.plan(name, signal)
        //First whether it is still the plan that was seen: what stands in the way now is in the new one
        checkConfirmation(plan, name, confirmation)
        const blocker: Finding | undefined = plan.findings.find(({level}: Finding): boolean => level === 'blocker')
        if (blocker) throw new RefusedException('The cluster cannot be recovered on {node}: {reason}', {node: name, reason: blocker.code})
        const others: string[] = this.membersBeside(name).map((other: NodeRecord): string => other.name)
        this.log.warn('The cluster is recovered on %s, as ordered%s', name, others.length ? `. Left out: ${others.join(', ')}` : '')
        //What waits for the API would stand in the way of what brings it back
        for (const one of [...others, name]) await this.operations.giveUp(one, {code: 'E_GIVEN_UP', params: {node: name}, raw: `given up: the cluster is recovered on ${name}`})
        return this.operations.start({kind: 'cluster.recover', node: name, by: confirmation.by, steps: plan.steps, input: {others: others}})
    }

    /**
     * The other nodes that etcd may count
     */
    protected membersBeside(name: string): NodeRecord[] {
        return this.registry.nodes.filter((node: NodeRecord): boolean => node.name !== name && mayBeMember(node, this.operations.of(node.name)))
    }

    protected async answers(nodes: NodeRecord[], signal: AbortSignal): Promise<boolean> {
        const addresses: string[] = nodes.map((node: NodeRecord): string | undefined => this.registry.addressOf(node)).filter((address): address is string => !!address)
        return (await Promise.all(addresses.map((address: string): Promise<boolean> => this.clusterApi.answers(address, signal)))).some(Boolean)
    }

    /**
     * The servers that are left out, as they were ordered: one may be gone from the list meanwhile
     */
    protected othersOf({input}: StepContext): NodeRecord[] {
        return (input.others as string[]).map((name: string): NodeRecord | undefined => this.registry.find(name)).filter((node): node is NodeRecord => !!node)
    }

    /**
     * Switch the other servers off: two of them that came back together would be a second cluster. A machine that is not ours
     * loses its place in the network instead, once there is no way back
     */
    protected async stopOthers(context: StepContext): Promise<void> {
        await Promise.all(this.othersOf(context).filter(isVm).map(({name}): Promise<void> => this.lifecycle.switchOff(name, context.signal)))
    }

    protected async startOthers(context: StepContext): Promise<void> {
        for (const node of this.othersOf(context)) {
            const {name} = node
            if (!isVm(node) || isLeftOut(node) || !this.machines.hasDisk(name)) continue
            //The power button was pressed: the guest goes off all the same
            if (this.machines.isStopping(name)) await abortable(this.machines.ended(name), context.signal)
            await this.lifecycle.startMachine(name)
        }
    }

    /**
     * Let the server forget the others. It can be done again
     */
    protected async reset(context: StepContext): Promise<void> {
        const {node: name, memory, signal} = context
        //The supervisor may have ended just before, and the others may be back
        if (!memory.since && await this.answers(this.othersOf(context), signal)) throw new StepException('E_RESET', 'the cluster answers again: there is nothing to recover')
        //After an end of the supervisor they run again
        await this.stopOthers(context)
        await this.start(name)
        await this.provisioner.reach(name, signal)
        await context.remember({since: new Date().toISOString()})
        await this.provisioner.resetEtcd(name, signal)
        for (const other of this.othersOf(context)) await this.leaveOut(other, context)
        await this.turnTo(name)
    }

    /**
     * The server is no part of the cluster any more. It stays in the list, with its disk, for a person to rebuild or remove
     */
    protected async leaveOut(other: NodeRecord, context: StepContext): Promise<void> {
        if (!isVm(other)) await this.externalMachines.leaveTailnet({...context, node: other.name})
        await this.registry.recordInstallation(other.name, 'pending', {code: LEFT_OUT, params: {node: context.node}, raw: `the cluster was recovered on ${context.node}, without this server`})
        this.log.warn('%s is not part of the cluster any more: rebuild or remove it', other.name)
    }

    /**
     * Its machine may have ended meanwhile
     */
    protected async start(name: string): Promise<void> {
        if (isVm(this.registry.get(name))) await this.lifecycle.startMachine(name)
    }

    /**
     * It is the server k3nest asks from now on, also when it was about to leave
     */
    protected async turnTo(name: string): Promise<void> {
        await this.registry.recordLeaving(name, false)
        this.registry.turnTo(name)
    }

    /**
     * Wait until the API answers again and the server is ready: its kubelet has renewed its lease since
     */
    protected async waitForReturn(context: StepContext): Promise<void> {
        const {node: name, memory, signal} = context
        await this.turnTo(name)
        await this.start(name)
        const path: string = `${NODES}/${name}`
        for (const deadline: number = Date.now() + this.returnTimeout; ; await sleep(this.interval, undefined, {signal: signal})) {
            if (Date.now() > deadline) throw new StepException('E_NOT_READY', '{node} was not ready after {minutes} minutes', {node: name, minutes: Math.round(this.returnTimeout / 60000)})
            try {
                const [node, lease]: (KubeObject | undefined)[] = await Promise.all([this.kubernetes.get(path, signal), this.kubernetes.get(`${LEASES}/${name}`, signal)])
                if (!node || !lease || !isReadySince(node, [lease], new Date(memory.since as string))) continue
                //What was given up had let no new pod onto it
                if (node.metadata.annotations?.[OPERATION_ANNOTATION]) await this.kubernetes.patch(path, {metadata: {annotations: {[OPERATION_ANNOTATION]: null}}, spec: {unschedulable: null}}, signal)
                break
            } catch (error) {
                if (!(error instanceof ClusterDownException)) throw error
            }
        }
        await this.clusterNodes.refresh(signal)
        this.log.info('The cluster goes on with %s', name)
    }
}
