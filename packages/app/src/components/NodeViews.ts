import {Component, DTO} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {EventEmitter} from 'node:events'
import type {InstallState, NodeView, Operation, OperationStep, Permitted, Reason, StepCode} from 'shared'
import {type ExternalNode, isLeftOut, isVm, type NodeRecord, type VmNode} from '../lib/nodes.js'
import type {ClusterNodes, MachineFacts} from './ClusterNodes.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {LanAddresses} from './LanAddresses.js'
import type {Machines} from './Machines.js'
import type {NodeRegistry} from './NodeRegistry.js'
import type {Operations} from './Operations.js'
import type {Provisioner} from './Provisioner.js'

/**
 * How far a node being installed is, by the step of its operation
 */
const PROGRESS: Partial<Record<StepCode, InstallState>> = {
    access: 'copying', copy: 'copying', waitServer: 'waitingForServer',
    tailnet: 'installing', install: 'installing', waitReady: 'installing', podTest: 'installing', sync: 'installing'
}

/**
 * The nodes as they are shown: what the list, the machines, the operations and Kubernetes know of them, together
 */
export class NodeViews extends Component {
    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('registry')
    protected readonly registry: NodeRegistry

    @Inject('lanAddresses')
    protected readonly lanAddresses: Pick<LanAddresses, 'isActive'>

    @Inject('machines')
    protected readonly machines: Machines

    @Inject('operations')
    protected readonly operations: Operations

    @Inject('provisioner')
    protected readonly provisioner: Provisioner

    @Inject('clusterNodes')
    protected readonly clusterNodes: ClusterNodes

    /**
     * How long changes are gathered before they are told, in milliseconds
     */
    @Configurable(DTO.Number().integer().min(0))
    protected readonly delay: number = 100

    /**
     * changed: the nodes are not what they were. All of them are given, so that nothing is lost with an event that is missed.
     * This is what the live channel sends
     */
    public readonly events: EventEmitter<{ changed: [NodeView[]] }> = new EventEmitter()

    #told: string = ''

    #timer: NodeJS.Timeout | undefined

    readonly #onChange = (): void => {
        this.#timer ??= setTimeout((): void => {
            this.#timer = undefined
            const views: NodeView[] = this.all
            const now: string = JSON.stringify(views)
            if (now === this.#told) return
            this.#told = now
            this.events.emit('changed', views)
        }, this.delay)
    }

    protected async init(): Promise<void> {
        //Every open live channel listens
        this.events.setMaxListeners(0)
        for (const {events} of [this.registry, this.machines, this.operations, this.clusterNodes]) (events as EventEmitter).on('changed', this.#onChange)
    }

    protected async destroy(): Promise<void> {
        clearTimeout(this.#timer)
        for (const {events} of [this.registry, this.machines, this.operations, this.clusterNodes]) (events as EventEmitter).off('changed', this.#onChange)
    }

    public get all(): NodeView[] {
        if (this.registry.outside) return [...this.clusterNodes.machinesSeen].map(([name, facts]: [string, MachineFacts]): NodeView => this.outsideView(name, facts))
        return this.registry.nodes.map((node: NodeRecord): NodeView => this.view(node))
    }

    /**
     * A node of a cluster that k3nest did not make: it is only looked at
     */
    protected outsideView(name: string, {role, architecture, address}: MachineFacts): NodeView {
        const refused: Permitted = {allowed: false, reason: {code: 'E_OUTSIDE'}}
        return {
            name: name,
            kind: 'external',
            role: role,
            architecture: architecture,
            address: address,
            installation: 'installed',
            machine: null,
            kubernetes: this.clusterNodes.of(name) ?? null,
            operation: null,
            can: {console: refused, power: refused, rebuild: refused, remove: refused, role: refused, resize: refused, drain: refused, recover: refused}
        }
    }

    public get(name: string): NodeView {
        const facts: MachineFacts | undefined = this.registry.outside ? this.clusterNodes.machinesSeen.get(name) : undefined
        if (facts) return this.outsideView(name, facts)
        return this.view(this.registry.get(name))
    }

    protected view(node: NodeRecord): NodeView {
        return isVm(node) ? this.vmView(node) : this.externalView(node)
    }

    /**
     * A machine of somebody: k3nest neither powers nor rebuilds it, and enters it over SSH
     */
    protected externalView(node: ExternalNode): NodeView {
        const {name, kind, role, architecture, installation, external} = node
        const operation: Operation | undefined = this.operations.of(name)
        const state: InstallState = installation === 'complete' ? 'installed' : this.progressOf(node, operation)
        const failure: Reason | undefined = state === 'installed' ? this.provisioner.silence(name) : state === 'failed' ? node.failure ?? operation?.error : undefined
        const kubernetes: NodeView['kubernetes'] | undefined = this.clusterNodes.of(name)
        const busy: Reason | undefined = operation && {code: 'E_BUSY', params: {operation: operation.id, kind: operation.kind}}
        const permitted = (refused: Reason | undefined): Permitted => refused ? {allowed: false, reason: refused} : {allowed: true}
        return {
            name: name,
            kind: kind,
            role: role,
            architecture: architecture,
            address: external.tailnet?.address ?? external.host,
            installation: state,
            ...(failure ? {failure: failure} : {}),
            machine: null,
            external: {host: external.host, port: external.port, os: external.os, ...external.tailnet ? {tailnet: external.tailnet.address} : {}},
            kubernetes: kubernetes === undefined ? {ready: false, schedulable: false, version: '', duties: []} : kubernetes,
            operation: operation?.id ?? null,
            can: {
                console: permitted(installation === 'complete' ? undefined : this.notInstalled(node)),
                power: permitted({code: 'E_EXTERNAL'}),
                rebuild: permitted({code: 'E_EXTERNAL'}),
                //Whether the only server may go is for the whole set of changes to say
                remove: permitted(busy),
                role: permitted(installation === 'complete' ? busy : this.notInstalled(node)),
                resize: permitted({code: 'E_EXTERNAL'}),
                drain: permitted(this.noDrain(node, busy)),
                recover: permitted(this.noRecovery(node, operation))
            }
        }
    }

    protected vmView(node: VmNode): NodeView {
        const {name, kind, role, architecture, installation, vm, lan} = node
        const operation: Operation | undefined = this.operations.of(name)
        const running: boolean = this.machines.isRunning(name)
        const state: InstallState = installation === 'complete' ? 'installed' : this.progressOf(node, operation)
        const failure: Reason | undefined = state === 'installed' ? this.provisioner.silence(name) : state === 'failed' ? node.failure ?? operation?.error : undefined
        const kubernetes: NodeView['kubernetes'] | undefined = this.clusterNodes.of(name)
        const busy: Reason | undefined = operation && {code: 'E_BUSY', params: {operation: operation.id, kind: operation.kind}}
        const permitted = (refused: Reason | undefined): Permitted => refused ? {allowed: false, reason: refused} : {allowed: true}
        const onlyServer: Reason | undefined = this.onlyServer(node)
        return {
            name: name,
            kind: kind,
            role: role,
            architecture: architecture,
            address: this.spec.nodeAddress(vm.slot),
            installation: state,
            ...(failure ? {failure: failure} : {}),
            machine: {state: running ? 'running' : 'stopped', cpus: vm.cpus, memory: vm.memory, disk: vm.disk},
            ...(lan ? {lan: {address: lan, active: this.lanAddresses.isActive(lan)}} : {}),
            //One that Kubernetes does not know is not ready, and takes no pods
            kubernetes: kubernetes === undefined ? {ready: false, schedulable: false, version: '', duties: []} : kubernetes,
            operation: operation?.id ?? null,
            can: {
                console: permitted(running ? undefined : {code: 'E_STOPPED'}),
                power: permitted(busy ?? (state !== 'installed' ? this.notInstalled(node) : running ? {code: 'E_RUNNING'} : undefined)),
                rebuild: permitted((state === 'installed' ? onlyServer : undefined) ?? busy),
                //Whether the only server may go is for the whole set of changes to say
                remove: permitted(busy),
                role: permitted(installation === 'complete' ? busy : this.notInstalled(node)),
                resize: permitted(installation === 'complete' ? busy : this.notInstalled(node)),
                drain: permitted(this.noDrain(node, busy)),
                recover: permitted(this.noRecovery(node, operation) ?? (running ? undefined : {code: 'E_STOPPED'}))
            }
        }
    }

    /**
     * Why a node does nothing: it was never finished, or is not part of the cluster any more
     */
    protected notInstalled(node: NodeRecord): Reason {
        return isLeftOut(node) ? node.failure! : {code: 'E_NOT_INSTALLED'}
    }

    /**
     * Why the pods of a node cannot be moved away now
     */
    protected noDrain(node: NodeRecord, busy: Reason | undefined): Reason | undefined {
        if (node.installation !== 'complete') return this.notInstalled(node)
        return busy ?? (this.clusterNodes.of(node.name)?.ready ? undefined : {code: 'NODE_NOT_ANSWERING', params: {node: node.name}})
    }

    /**
     * Why the cluster cannot be recovered on a node. What is being done to it is no reason, unless it is that: it waits for the API,
     * and is given up
     */
    protected noRecovery({role, installation}: NodeRecord, operation: Operation | undefined): Reason | undefined {
        if (operation?.kind === 'cluster.recover') return {code: 'E_BUSY', params: {operation: operation.id, kind: operation.kind}}
        return role === 'server' && installation === 'complete' && this.clusterNodes.failure ? undefined : {code: 'E_REFUSED'}
    }

    /**
     * Without it the other nodes are nothing
     */
    protected onlyServer({name, role}: NodeRecord): Reason | undefined {
        return role === 'server' && !this.registry.joinAddress(name) && this.registry.nodes.length > 1 ? {code: 'E_ONLY_SERVER'} : undefined
    }

    protected progressOf({failure}: NodeRecord, operation: Operation | undefined): InstallState {
        //With a failure on record: it waits to be rebuilt, or is being removed
        if (failure || !operation || operation.state === 'failed') return 'failed'
        const current: OperationStep | undefined = operation.steps.find(({state}: OperationStep): boolean => ['running', 'pending'].includes(state))
        return (current && PROGRESS[current.code]) ?? 'waiting'
    }
}
