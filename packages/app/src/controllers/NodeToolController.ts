import {MCPTool} from '@lakutata/mcp'
import {Controller} from 'lakutata/com/entrypoint'
import {Inject} from 'lakutata/decorator/di'
import type {NodeView, Operation, OperationStep} from 'shared'
import type {Audit} from '../components/Audit.js'
import type {NodeLifecycle} from '../components/NodeLifecycle.js'
import type {NodeViews} from '../components/NodeViews.js'
import type {Operations} from '../components/Operations.js'
import {NodeToolDTO, OperationToolDTO} from '../dtos/ToolDTOs.js'
import {clipped, yamlOf} from '../lib/kube/readable.js'
import {requires} from '../web/access.js'
import {CurrentSession} from '../web/CurrentSession.js'
import type {Session} from '../web/types.js'
import {explained} from './ClusterToolController.js'

const NEWEST: number = 20

const aboutOperation = ({id, kind, node, claim, by, state, steps, waitingFor, choices, error, createdAt, endedAt}: Operation): object => ({
    id: id, kind: kind, ...node ? {node: node} : {}, ...claim ? {claim: `${claim.namespace}/${claim.name}`, to: claim.to} : {}, by: by.kind === 'user' ? by.name : by.kind, state: state,
    step: steps.find(({state: of}: OperationStep): boolean => of === 'running' || of === 'failed')?.code, ...waitingFor ? {waitsFor: explained(waitingFor)} : {}, ...choices?.length ? {choices: choices} : {}, ...error ? {error: explained(error)} : {}, createdAt: createdAt, ...endedAt ? {endedAt: endedAt} : {}
})

/**
 * The tools for the machines of k3nest. They answer also while Kubernetes does not. What takes the password of a person is not here: see
 * the pages
 */
export class NodeToolController extends Controller {
    @Inject('nodeViews')
    protected readonly views: NodeViews

    @Inject('operations')
    protected readonly operations: Operations

    @Inject('lifecycle')
    protected readonly lifecycle: NodeLifecycle

    @Inject('audit')
    protected readonly audit: Audit

    @Inject(CurrentSession)
    protected readonly current: CurrentSession

    @MCPTool('list_nodes', {description: 'The nodes of the cluster as K3Nest knows them: their machines, whether these run, whether k3s is installed and Kubernetes finds them ready. Answers also while Kubernetes does not', readOnly: true, ...requires('cluster.view')})
    public async nodes(): Promise<string> {
        return yamlOf(this.views.all.map(({name, kind, role, architecture, address, installation, failure, machine, external, lan, kubernetes, operation}: NodeView): object => ({
            name: name, role: role === 'server' ? 'control plane (k3s server)' : 'worker (k3s agent)', machine: kind === 'vm' ? {kind: 'virtual machine of K3Nest', ...machine} : {kind: 'external machine', ...external}, architecture: architecture, address: address,
            ...lan ? {addressInTheLocalNetwork: lan.address} : {}, installation: installation, ...failure ? {failure: explained(failure)} : {}, kubernetes: kubernetes ?? 'does not answer', ...operation ? {operation: operation} : {}
        })))
    }

    @MCPTool('list_operations', {description: 'What K3Nest does with nodes and volumes, and has done: the newest 20, with what each waits for or why it failed', readOnly: true, ...requires('cluster.view')})
    public async list(): Promise<string> {
        const all: Operation[] = this.operations.all.slice(0, NEWEST)
        return all.length ? yamlOf(all.map(aboutOperation)) : 'There are no operations.'
    }

    @MCPTool('operation_log', OperationToolDTO, {description: 'One operation of K3Nest with its steps and its log', readOnly: true, ...requires('cluster.view')})
    public async log({id}: OperationToolDTO): Promise<string> {
        const operation: Operation = this.operations.get(id)
        const {text} = await this.operations.logOf(id)
        return `${yamlOf({...aboutOperation(operation), steps: operation.steps.map(({code, state, startedAt, endedAt}: OperationStep): string => [code, state, startedAt, endedAt].filter(Boolean).join(' '))})}---\n${clipped(text, 'the rest is in the pages of K3Nest', true)}`
    }

    @MCPTool('start_node', NodeToolDTO, {description: 'Switch on a virtual machine that is off', idempotent: true, ...requires('nodes.power')})
    public async start({name}: NodeToolDTO): Promise<string> {
        const session: Session = this.current.session
        const {id} = await this.lifecycle.start(name, {kind: 'user', name: session.identity.name})
        this.audit.record({action: 'node.start', result: 'done', session: session, target: name, operation: id, params: {program: 'mcp'}})
        return `${name} is being started. operation_log ${id} says how far it is.`
    }
}
