import {Application} from 'lakutata'
import {Controller} from 'lakutata/com/entrypoint'
import {ServiceAction} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import type {Host} from '../components/Host.js'
import type {Nodes, NodeStatus} from '../components/Nodes.js'
import type {K3sState, Provisioner} from '../components/Provisioner.js'
import type {Reconciler} from '../components/Reconciler.js'
import {RebuildDTO} from '../dtos/RebuildDTO.js'
import {RefusedException} from '../exceptions/RefusedException.js'
import {VERSION} from '../lib/version.js'
import type {SupervisorStatus} from './StatusController.js'

export interface ClusterStatus extends SupervisorStatus {
    /**
     * What the supervisor is doing
     */
    phase: string
    architecture: string
    accelerator: 'KVM' | 'TCG'
    nodes: (NodeStatus & { k3s: K3sState, error?: string })[]
}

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

    @Inject('nodes')
    protected readonly nodes: Nodes

    @Inject('provisioner')
    protected readonly provisioner: Provisioner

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
            nodes: this.nodes.status.map((node: NodeStatus): NodeStatus & { k3s: K3sState, error?: string } => ({
                ...node,
                k3s: this.provisioner.state(node.index),
                error: this.provisioner.failure(node.index)?.split('\n')[0]
            }))
        }
    }

    /**
     * Destroy a node and build it again
     * @param input
     */
    @ServiceAction({cmd: 'rebuild'}, RebuildDTO)
    public async rebuild(input: RebuildDTO): Promise<string> {
        const node: NodeStatus | undefined = this.nodes.status.find(({name}: NodeStatus): boolean => name === input.node)
        if (!node) throw new RefusedException('There is no {name}. The nodes: {nodes}', {name: input.node, nodes: this.nodes.status.map(({name}: NodeStatus): string => name).join(', ')})
        this.reconciler.rebuild(node.index, input.force)
        return `${node.name} is being rebuilt: see k3nest status`
    }
}
