import {Component} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import type {KubeObject} from 'shared/health'
import {GatewayException} from '../exceptions/GatewayException.js'
import {KubeException} from '../exceptions/KubeException.js'
import type {KubeClient} from '../lib/kube/client.js'
import {ClusterDownException, type Eviction, type KubernetesAccess, KubernetesException} from '../lib/kubernetes.js'
import type {ClusterApi} from './ClusterApi.js'

/**
 * The answers of an API server that starts, stops or has too much to do: it can be asked again
 */
const BUSY: readonly number[] = [429, 503, 504]

/**
 * The Kubernetes API for what the supervisor does with the nodes, with the rights of the administrator of the cluster
 */
export class ApiAccess extends Component implements KubernetesAccess {
    @Inject('clusterApi')
    protected readonly api: ClusterApi

    public async isReady(): Promise<boolean> {
        return this.api.state.state === 'ready'
    }

    public async list(path: string, signal: AbortSignal): Promise<KubeObject[]> {
        const [plain, query = ''] = path.split('?')
        return this.ask(signal, async (client: KubeClient): Promise<KubeObject[]> => (await client.list<KubeObject>(plain, Object.fromEntries(new URLSearchParams(query)), signal)).items)
    }

    public async get(path: string, signal: AbortSignal): Promise<KubeObject | undefined> {
        return this.unlessMissing(undefined, (): Promise<KubeObject> => this.ask(signal, (client: KubeClient): Promise<KubeObject> => client.json<KubeObject>({url: path, signal: signal})))
    }

    public async create(path: string, object: object, signal: AbortSignal): Promise<KubeObject> {
        return this.ask(signal, (client: KubeClient): Promise<KubeObject> => client.json<KubeObject>({method: 'POST', url: `${path}?fieldManager=k3nest`, body: object, signal: signal}))
    }

    public async patch(path: string, changes: object, signal: AbortSignal): Promise<void> {
        await this.ask(signal, (client: KubeClient): Promise<unknown> => client.json({method: 'PATCH', url: `${path}?fieldManager=k3nest`, body: changes, type: 'application/merge-patch+json', signal: signal}))
    }

    public async delete(path: string, signal: AbortSignal, uid?: string): Promise<boolean> {
        const options: object = {apiVersion: 'v1', kind: 'DeleteOptions', preconditions: {uid: uid}}
        return this.unlessMissing(false, async (): Promise<boolean> => {
            await this.ask(signal, (client: KubeClient): Promise<unknown> => client.json({method: 'DELETE', url: path, ...uid ? {body: options} : {}, signal: signal})).catch((error: KubernetesException): void => {
                //Another one has its name by now
                if (!uid || error.errno !== 'K8S_Conflict') throw error
            })
            return true
        })
    }

    public async evict(namespace: string, pod: string, signal: AbortSignal): Promise<Eviction> {
        return this.ask(signal, (client: KubeClient): Promise<Eviction> => client.evict({namespace: namespace, name: pod}, {signal: signal}))
    }

    /**
     * The client is asked for each time: the API may have gone and come back since the last call
     */
    protected async ask<T>(signal: AbortSignal, request: (client: KubeClient) => Promise<T>): Promise<T> {
        try {
            return await request(this.api.asSupervisor())
        } catch (error) {
            signal.throwIfAborted()
            if (error instanceof KubeException && !BUSY.includes(error.code)) throw new KubernetesException(error.status.reason || String(error.code), error.message)
            //What it did answer, but cannot be used, does not get better by waiting
            if (error instanceof GatewayException && error.errno === 'E_CLUSTER_ANSWER') throw error
            //A connection that breaks in the middle of an answer has a code of the system
            if (error instanceof KubeException || error instanceof GatewayException || typeof (error as { code?: unknown }).code === 'string') {
                throw new ClusterDownException('The Kubernetes API does not answer: {reason}', {reason: (error as Error).message})
            }
            throw error
        }
    }

    protected async unlessMissing<T>(value: T, request: () => Promise<T>): Promise<T> {
        return request().catch((error: KubernetesException): T => {
            if (error.errno === 'K8S_NotFound') return value
            throw error
        })
    }
}
