import {rm} from 'node:fs/promises'
import {Component, type ILogger} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import {setTimeout as sleep} from 'node:timers/promises'
import {writeDurably} from '../lib/durableFile.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {NodeAccess} from './NodeAccess.js'
import type {NodeRegistry} from './NodeRegistry.js'

const ATTEMPTS: number = 400

const INTERVAL: number = 3000

/**
 * The kubeconfig of the administrator, copied from node 1 to the storage. Its server is https://127.0.0.1:6443, where
 * the port is published on this machine only, as in development: others get theirs on the page Credentials. It opens the whole cluster: it is never logged
 */
export class Kubeconfig extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('registry')
    protected readonly registry: NodeRegistry

    @Inject('nodeAccess')
    protected readonly nodeAccess: NodeAccess

    public get file(): string {
        return `${this.spec.clusterDirectory}/kubeconfig`
    }

    /**
     * The cluster is gone
     */
    public async forget(): Promise<void> {
        await rm(this.file, {force: true})
    }

    /**
     * Wait until the Kubernetes API is ready, 20 minutes at most, and copy its kubeconfig
     * @param signal
     */
    public async export(signal: AbortSignal): Promise<boolean> {
        let failure: string = ''
        for (let attempt: number = 0; attempt < ATTEMPTS; attempt++) {
            signal.throwIfAborted()
            try {
                const content: string = await this.nodeAccess.run(this.registry.main.name, 'sudo k3s kubectl get --raw=/readyz >/dev/null 2>&1 && sudo cat /etc/rancher/k3s/k3s.yaml', {signal: signal, timeout: 60000})
                if (content.trim()) {
                    await writeDurably(this.file, content)
                    this.log.info('The Kubernetes API is ready, kubeconfig of the administrator: %s', this.file)
                    return true
                }
            } catch (error) {
                signal.throwIfAborted()
                failure = (error as Error).message
            }
            await sleep(INTERVAL, undefined, {signal: signal})
        }
        this.log.warn('The Kubernetes API was not ready in time, the kubeconfig is not exported: %s', failure)
        return false
    }
}
