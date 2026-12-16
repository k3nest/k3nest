import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {mkdir, readFile} from 'node:fs/promises'
import {ClusterRightsException} from '../exceptions/KubeconfigException.js'
import {GatewayException} from '../exceptions/GatewayException.js'
import {RefusedException} from '../exceptions/RefusedException.js'
import {writeDurably} from '../lib/durableFile.js'
import {KubeClient, type KubeCluster} from '../lib/kube/client.js'
import {addressOf, type OutsideCluster, readOutsideKubeconfig} from '../lib/kube/kubeconfig.js'
import type {Front} from '../web/Front.js'
import type {ClusterApi} from './ClusterApi.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {NodeRegistry} from './NodeRegistry.js'

/**
 * The connection to a cluster that k3nest did not make (the user's decision, 2026-12-16): an empty k3nest is connected with a
 * kubeconfig instead of getting nodes, and everything about Kubernetes is then the same. It stays that way: a container is for one
 * cluster, and another one takes another container
 */
export class OutsideConnection extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('registry')
    protected readonly registry: NodeRegistry

    @Inject('clusterApi')
    protected readonly api: Pick<ClusterApi, 'use'>

    @Inject('front')
    protected readonly front: Pick<Front, 'outside'>

    /**
     * How long the cluster may take to answer when it is connected, in milliseconds
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly timeout: number = 15000

    /**
     * What opens the cluster: only root may read it
     */
    protected get file(): string {
        return `${this.spec.clusterDirectory}/connection.json`
    }

    /**
     * Connect again after a start, when there is a connection
     */
    public async load(): Promise<void> {
        const content: string | undefined = await readFile(this.file, 'utf8').catch((error: NodeJS.ErrnoException): undefined => {
            if (error.code !== 'ENOENT') throw error
            return undefined
        })
        if (content) this.take(JSON.parse(content) as OutsideCluster)
    }

    /**
     * Connect to a cluster: it has to answer, and to let k3nest do everything
     * @param kubeconfig
     * @param signal
     * @returns its address
     */
    public async connect(kubeconfig: string, signal: AbortSignal): Promise<string> {
        const checkFree = (): void => {
            if (this.registry.outside || this.registry.nodes.length) throw new RefusedException('This k3nest has a cluster already')
        }
        checkFree()
        const cluster: OutsideCluster = readOutsideKubeconfig(kubeconfig)
        await this.check(cluster, signal)
        checkFree()
        await mkdir(this.spec.clusterDirectory, {recursive: true, mode: 0o700})
        await writeDurably(this.file, JSON.stringify(cluster))
        this.take(cluster)
        return addressOf(cluster)
    }

    protected take(cluster: OutsideCluster): void {
        this.log.info('Connected to the cluster at %s, which k3nest did not make', addressOf(cluster))
        this.front.outside = addressOf(cluster)
        this.api.use(cluster)
        this.registry.connected()
    }

    protected async check(cluster: OutsideCluster, signal: AbortSignal): Promise<void> {
        const quiet = (): void => undefined
        const clients: KubeCluster = KubeClient.connect({...cluster, connectTimeout: this.timeout, answerTimeout: this.timeout}, cluster, {unreachable: quiet, unauthorized: quiet})
        try {
            const {status} = await clients.supervisor.json<{ status?: { allowed?: boolean } }>({
                method: 'POST',
                url: '/apis/authorization.k8s.io/v1/selfsubjectaccessreviews',
                body: {apiVersion: 'authorization.k8s.io/v1', kind: 'SelfSubjectAccessReview', spec: {resourceAttributes: {group: '*', resource: '*', verb: '*'}}},
                signal: signal
            }).catch((error: Error & { code?: number }): never => {
                if (error instanceof GatewayException) throw error
                throw new ClusterRightsException('The cluster does not take these credentials: {reason}', {reason: error.message})
            })
            if (!status?.allowed) throw new ClusterRightsException('These credentials are not those of an administrator of the cluster')
        } finally {
            clients.destroy()
        }
    }
}
