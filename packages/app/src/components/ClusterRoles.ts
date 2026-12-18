import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {setTimeout as sleep} from 'node:timers/promises'
import {levelOf} from 'shared/security'
import {KubeException} from '../exceptions/KubeException.js'
import type {KubeClient} from '../lib/kube/client.js'
import {limitPods} from '../lib/kube/limit.js'
import {GATEWAY, MANAGED, type Manifest, OPERATOR, OPERATORS_BINDING, operatorsBinding, roleManifests} from '../lib/kube/roles.js'
import {follow, type KubeObject} from '../lib/kube/watch.js'
import type {Rights} from './Rights.js'

/**
 * How long a token of the gateway holds, in seconds
 */
const TOKEN_LASTS: number = 24 * 3600

/**
 * The longest pause between two tries, in milliseconds
 */
const LONGEST_PAUSE: number = 60000

export interface GatewayToken {
    token: string
    /**
     * When it stops to hold, in milliseconds since 1970
     */
    expires: number
}

/**
 * The account of the gateway and the rights of the three roles in the cluster. ClusterApi calls it each time the API comes
 * up: what was changed by hand in the objects called k3nest: does not last
 */
export class ClusterRoles extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('rights')
    protected readonly rights: Rights

    /**
     * How long to wait before the bindings of the operators are tried again after a failure, in milliseconds: twice as long
     * after each one
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly retry: number = 1000

    /**
     * How often they are looked at while nothing happens: somebody may have changed one by hand
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly settled: number = 600000

    /**
     * The namespaces that have a binding of the operators, as far as it is known
     */
    #given: Set<string> = new Set()

    /**
     * Make the account, the roles and their bindings, or bring them back to what they have to be
     * @param supervisor
     * @param signal
     */
    public async apply(supervisor: KubeClient, signal: AbortSignal): Promise<void> {
        for (const manifest of roleManifests()) await this.applyOne(supervisor, manifest, signal)
        this.log.debug('The roles of k3nest are in the cluster')
    }

    /**
     * Get a token for the account of the gateway. It is held in memory only: it is worth as much as the kubeconfig
     * @param supervisor
     * @param signal
     */
    public async token(supervisor: KubeClient, signal: AbortSignal): Promise<GatewayToken> {
        const {status} = await supervisor.json<{ status: { token: string, expirationTimestamp: string } }>({
            method: 'POST',
            url: `/api/v1/namespaces/${GATEWAY.namespace}/serviceaccounts/${GATEWAY.name}/token`,
            body: {apiVersion: 'authentication.k8s.io/v1', kind: 'TokenRequest', spec: {expirationSeconds: TOKEN_LASTS}},
            signal: signal
        })
        return {token: status.token, expires: Date.parse(status.expirationTimestamp)}
    }

    /**
     * Let the operators work in the namespaces that some of them were given, and in no others, for as long as the signal lets it. What
     * should be is compared with what is after each change, from time to time, and again and again while something is not as it
     * should be. A binding that cannot be taken away yet lets nobody in: the group it names is only on those who have the right
     * @param supervisor
     * @param signal
     */
    public async followRights(supervisor: KubeClient, signal: AbortSignal): Promise<void> {
        let wake: AbortController = new AbortController()
        const look = (): void => wake.abort()
        signal.addEventListener('abort', look)
        this.rights.addListener('changed', look)
        //A namespace may be made again, or only after it was given
        const followed: Promise<void> = follow<KubeObject>(supervisor, '/api/v1/namespaces', {}, {
            all: look,
            changed: (namespace: KubeObject): void => {
                const {name} = namespace.metadata
                //Or somebody has taken its limit away: without one, whoever works there has the whole cluster
                if (this.rights.namespaces.includes(name) && (!this.#given.has(name) || !levelOf(namespace))) look()
            },
            removed: ({metadata}: KubeObject): void => void this.#given.delete(metadata.name),
            failed: (error: Error): void => this.log[error instanceof KubeException ? 'warn' : 'debug']('The namespaces cannot be followed: %s', error.message)
        }, signal)
        let pause: number = this.settled
        while (!signal.aborted) {
            await sleep(pause, undefined, {signal: wake.signal}).catch((): void => undefined)
            //Made before anything is read: a change from now on is looked at once more
            wake = new AbortController()
            if (signal.aborted) break
            const done: boolean = await this.reconcile(supervisor, signal)
            pause = done ? this.settled : pause >= this.settled ? this.retry : Math.min(LONGEST_PAUSE, pause * 2)
        }
        this.rights.removeListener('changed', look)
        await followed
    }

    /**
     * Bring the bindings to what the rights say. One that fails does not keep the others waiting
     * @param supervisor
     * @param signal
     * @returns whether everything is as it should be
     */
    protected async reconcile(supervisor: KubeClient, signal: AbortSignal): Promise<boolean> {
        let done: boolean = true
        const attempt = async (what: string, task: () => Promise<void>): Promise<boolean> => {
            try {
                await task()
                return true
            } catch (error) {
                done = false
                if (!signal.aborted) this.log.warn('%s: %s. It is tried again', what, (error as Error).message)
                return false
            }
        }
        const wanted: readonly string[] = this.rights.namespaces
        const open: Set<string> = new Set()
        //All of them, also those that were given while nobody looked. Where they cannot be listed, at least those that were made here
        await attempt('It is not known where operators may work', async (): Promise<void> => {
            const selector: string = Object.entries(MANAGED).map(([name, value]: [string, string]): string => `${name}=${value}`).join(',')
            const {items} = await supervisor.list<KubeObject>('/apis/rbac.authorization.k8s.io/v1/rolebindings', {labelSelector: selector}, signal)
            this.#given = new Set(items.filter(({metadata}: KubeObject): boolean => metadata.name === OPERATORS_BINDING).map(({metadata}: KubeObject): string => metadata.namespace!))
            //A credential for one namespace lets somebody in as well
            for (const {metadata, roleRef} of items as (KubeObject & { roleRef?: { name: string } })[]) if (roleRef?.name === OPERATOR) open.add(metadata.namespace!)
        })
        for (const namespace of [...this.#given].filter((name: string): boolean => !wanted.includes(name))) {
            if (await attempt(`The binding of the operators in the namespace ${namespace} cannot be removed`, (): Promise<void> => this.remove(supervisor, operatorsBinding(namespace).path, signal))) this.#given.delete(namespace)
        }
        for (const namespace of wanted) {
            const known: boolean = this.#given.has(namespace)
            await attempt(`Operators cannot work in the namespace ${namespace} yet`, async (): Promise<void> => {
                try {
                    await this.limit(supervisor, namespace, signal)
                    await this.applyOne(supervisor, operatorsBinding(namespace), signal)
                    this.#given.add(namespace)
                    if (!known) this.log.info('Operators may work in the namespace %s', namespace)
                } catch (error) {
                    //There is no such namespace now. Once there is, followRights() hears of it
                    if (!(error instanceof KubeException) || error.code !== 404) throw error
                }
            })
        }
        for (const namespace of open) {
            if (!wanted.includes(namespace)) await attempt(`The pods of the namespace ${namespace} cannot be limited`, (): Promise<void> => this.limit(supervisor, namespace, signal))
        }
        return done
    }

    /**
     * Who is let into a namespace shall not get the whole cluster with a pod that has the disk of its node
     */
    protected async limit(supervisor: KubeClient, namespace: string, signal: AbortSignal): Promise<void> {
        if (await limitPods(supervisor, namespace, signal)) this.log.info('The pods of the namespace %s are limited from now on, as somebody may work there who is no administrator', namespace)
    }

    protected async applyOne(supervisor: KubeClient, {path, object}: Manifest, signal: AbortSignal): Promise<void> {
        try {
            await supervisor.apply(path, object, {force: true, signal: signal})
        } catch (error) {
            //The role of a binding cannot be changed: it is made again. Only bindings of k3nest get here
            if (!(error instanceof KubeException) || error.code !== 422 || !('roleRef' in object)) throw error
            await this.remove(supervisor, path, signal)
            await supervisor.apply(path, object, {force: true, signal: signal})
        }
    }

    protected async remove(supervisor: KubeClient, path: string, signal: AbortSignal): Promise<void> {
        await supervisor.json({method: 'DELETE', url: path, signal: signal}).catch((error: Error): void => {
            if (!(error instanceof KubeException) || error.code !== 404) throw error
        })
    }
}
