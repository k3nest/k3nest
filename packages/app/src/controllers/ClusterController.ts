import {Application} from 'lakutata'
import {Controller} from 'lakutata/com/entrypoint'
import {ServiceAction} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import type {NodeView, Operation, Plan} from 'shared'
import type {Audit} from '../components/Audit.js'
import type {Host} from '../components/Host.js'
import type {NodeLifecycle} from '../components/NodeLifecycle.js'
import type {NodeViews} from '../components/NodeViews.js'
import type {Operations} from '../components/Operations.js'
import type {Phase, Reconciler} from '../components/Reconciler.js'
import {ConfirmedDTO, ForceAddNodesDTO, NewNodesDTO, NodeNameDTO, NodePlanDTO} from '../dtos/NodeDTOs.js'
import {DecideDTO, OperationIdDTO, OperationLogDTO} from '../dtos/OperationDTOs.js'
import {VERSION} from '../lib/version.js'
import type {SupervisorStatus} from './StatusController.js'

export interface ClusterStatus extends SupervisorStatus {
    /**
     * What the supervisor is doing
     */
    phase: Phase
    architecture: string
    accelerator: 'KVM' | 'TCG'
    nodes: NodeView[]
}

const COMMAND: Operation['by'] = {kind: 'command'}

/**
 * An order that was accepted is carried out, also when the command has ended
 */
const NEVER: AbortSignal = new AbortController().signal

/**
 * The actions of the control channel, called by the k3nest command, when the supervisor runs the cluster
 */
export class ClusterController extends Controller {
    @Inject(Application)
    protected readonly app: Application

    @Inject('reconciler')
    protected readonly reconciler: Reconciler

    @Inject('host')
    protected readonly host: Host

    @Inject('nodeViews')
    protected readonly views: NodeViews

    @Inject('lifecycle')
    protected readonly lifecycle: NodeLifecycle

    @Inject('operations')
    protected readonly operations: Operations

    @Inject('audit')
    protected readonly audit: Audit

    @ServiceAction({cmd: 'status'})
    public async status(): Promise<ClusterStatus> {
        const {architecture, kvm} = this.host.plan
        return {
            version: VERSION,
            mode: this.app.mode(),
            uptime: Math.round(process.uptime()),
            phase: this.reconciler.phase,
            architecture: architecture,
            accelerator: kvm ? 'KVM' : 'TCG',
            nodes: this.views.all
        }
    }

    @ServiceAction({cmd: 'node.list'})
    public async list(): Promise<NodeView[]> {
        return this.views.all
    }

    @ServiceAction({cmd: 'node.add.plan'}, NewNodesDTO)
    public async planAdd({count, role, kind: _kind, ...size}: NewNodesDTO): Promise<Plan> {
        return this.lifecycle.planAdd(size, count, role, NEVER)
    }

    @ServiceAction({cmd: 'node.add'}, ForceAddNodesDTO)
    public async add({count, plan, force, role, kind: _kind, ...size}: ForceAddNodesDTO): Promise<Operation[]> {
        const operations: Operation[] = await this.lifecycle.add(size, count, role, COMMAND, {force: force, ...(plan === undefined ? {} : {plan: plan})}, NEVER)
        return operations.map((operation: Operation): Operation => this.noted(operation))
    }

    @ServiceAction({cmd: 'node.plan'}, NodePlanDTO)
    public async plan(input: NodePlanDTO): Promise<Plan> {
        return this.lifecycle.planRemoval(input.name, `node.${input.for}`, NEVER)
    }

    @ServiceAction({cmd: 'node.remove'}, ConfirmedDTO)
    public async remove({name, ...confirmation}: ConfirmedDTO): Promise<Operation> {
        return this.noted(await this.lifecycle.remove(name, 'node.remove', {by: COMMAND, ...confirmation}, NEVER))
    }

    @ServiceAction({cmd: 'node.rebuild'}, ConfirmedDTO)
    public async rebuild({name, ...confirmation}: ConfirmedDTO): Promise<Operation> {
        return this.noted(await this.lifecycle.remove(name, 'node.rebuild', {by: COMMAND, ...confirmation}, NEVER))
    }

    @ServiceAction({cmd: 'node.start'}, NodeNameDTO)
    public async start({name}: NodeNameDTO): Promise<Operation> {
        return this.noted(await this.lifecycle.start(name, COMMAND))
    }

    @ServiceAction({cmd: 'operations'})
    public async listOperations(): Promise<Operation[]> {
        return this.operations.all
    }

    @ServiceAction({cmd: 'operation'}, OperationIdDTO)
    public async operation({id}: OperationIdDTO): Promise<Operation> {
        return this.operations.get(id)
    }

    @ServiceAction({cmd: 'operation.log'}, OperationLogDTO)
    public async log({id, after}: OperationLogDTO): Promise<{ text: string, size: number }> {
        return this.operations.logOf(id, after)
    }

    @ServiceAction({cmd: 'operation.decide'}, DecideDTO)
    public async decide({id, choice}: DecideDTO): Promise<Operation> {
        const operation: Operation = await this.operations.decide(id, choice)
        const {node, kind} = operation
        this.audit.record({action: 'operation.decide', result: 'done', by: 'command', target: node ?? kind, operation: id, params: {choice: choice, kind: kind}})
        return operation
    }

    /**
     * Write an order into the audit log, beside those given in the UI
     */
    protected noted(operation: Operation): Operation {
        const {kind, node, id} = operation
        this.audit.record({action: kind, result: 'done', by: 'command', target: node, operation: id})
        return operation
    }
}
