import {Application} from 'lakutata'
import {Controller} from 'lakutata/com/entrypoint'
import {ServiceAction} from 'lakutata/decorator/ctrl'
import {Inject} from 'lakutata/decorator/di'
import type {Host} from '../components/Host.js'
import type {Nodes, NodeStatus} from '../components/Nodes.js'
import type {Reconciler} from '../components/Reconciler.js'
import {VERSION} from '../lib/version.js'
import type {SupervisorStatus} from './StatusController.js'

export interface ClusterStatus extends SupervisorStatus {
    /**
     * What the supervisor is doing
     */
    phase: string
    architecture: string
    accelerator: 'KVM' | 'TCG'
    nodes: NodeStatus[]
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
            nodes: this.nodes.status
        }
    }
}
