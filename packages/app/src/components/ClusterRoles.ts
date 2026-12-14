import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {setTimeout as sleep} from 'node:timers/promises'
import {isDeepStrictEqual} from 'node:util'
import type {PendingRight} from 'shared/live'
import {KubeException} from '../exceptions/KubeException.js'
import type {KubeClient} from '../lib/kube/client.js'
import {GATEWAY, isOpenToOperators, MANAGED, type Manifest, OPERATORS_BINDING, OPERATORS_LABEL, operatorsBinding, roleManifests} from '../lib/kube/roles.js'
import {follow, type KubeObject} from '../lib/kube/watch.js'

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

    #pending: Map<string, PendingRight> = new Map()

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
     * The namespaces in which the operators have other rights than an administrator wants, for now. Emits pending when they
     * are others
     */
    public get pending(): PendingRight[] {
        return [...this.#pending.values()]
    }

    /**
     * Let the operators work in the namespaces that an administrator opened for them, and in no others, for as long as the
     * signal lets it. What should be is compared with what is after each change, from time to time, and again and again while
     * something is not as it should be: a right that was taken away must not stay because the API failed at that moment
     * @param supervisor
     * @param signal
     */
    public async followNamespaces(supervisor: KubeClient, signal: AbortSignal): Promise<void> {
        //The namespaces that have the label, and whether they are open. Nothing is done before they are known
        let labelled: Map<string, boolean> | undefined
        let wake: AbortController = new AbortController()
        const look = (): void => wake.abort()
        const note = (namespace: KubeObject): void => {
            labelled!.set(namespace.metadata.name, isOpenToOperators(namespace))
            look()
        }
        signal.addEventListener('abort', look)
        const work: Promise<void> = (async (): Promise<void> => {
            let pause: number = this.settled
            while (!signal.aborted) {
                await sleep(pause, undefined, {signal: wake.signal}).catch((): void => undefined)
                //Made before anything is read: a change from now on is looked at once more
                wake = new AbortController()
                if (signal.aborted || !labelled) continue
                const done: boolean = await this.reconcile(supervisor, labelled, signal)
                pause = done ? this.settled : pause >= this.settled ? this.retry : Math.min(LONGEST_PAUSE, pause * 2)
            }
        })()
        await follow<KubeObject>(supervisor, '/api/v1/namespaces', {labelSelector: OPERATORS_LABEL}, {
            all: (namespaces: KubeObject[]): void => {
                labelled = new Map(namespaces.map((namespace: KubeObject): [string, boolean] => [namespace.metadata.name, isOpenToOperators(namespace)]))
                look()
            },
            changed: note,
            //The label is gone, or the namespace is
            removed: ({metadata}: KubeObject): void => {
                labelled!.delete(metadata.name)
                look()
            },
            failed: (error: Error): void => this.log[error instanceof KubeException ? 'warn' : 'debug']('The namespaces opened to operators cannot be followed: %s', error.message)
        }, signal)
        look()
        await work
    }

    /**
     * Bring the bindings of the operators to what the labels say. One that fails does not keep the others waiting, and what is
     * taken away comes first
     * @param supervisor
     * @param labelled
     * @param signal
     * @returns whether everything is as it should be
     */
    protected async reconcile(supervisor: KubeClient, labelled: ReadonlyMap<string, boolean>, signal: AbortSignal): Promise<boolean> {
        const failed: Map<string, PendingRight> = new Map()
        const attempt = async (namespace: string, wanted: PendingRight['wanted'], task: () => Promise<void>): Promise<boolean> => {
            try {
                await task()
                return true
            } catch (error) {
                if (!signal.aborted) failed.set(namespace, {namespace: namespace, wanted: wanted, since: this.sinceOf(namespace, wanted), raw: (error as Error).message})
                return false
            }
        }
        const opened: string[] = [...labelled].filter(([, open]: [string, boolean]): boolean => open).map(([name]: [string, boolean]): string => name)
        //All of them, also those in namespaces that lost their label while nobody looked. Where they cannot be listed, at least
        //those are taken away that were given here
        await attempt('*', 'closed', async (): Promise<void> => {
            const selector: string = Object.entries(MANAGED).map(([name, value]: [string, string]): string => `${name}=${value}`).join(',')
            const {items} = await supervisor.list<KubeObject>('/apis/rbac.authorization.k8s.io/v1/rolebindings', {labelSelector: selector}, signal)
            this.#given = new Set(items.filter(({metadata}: KubeObject): boolean => metadata.name === OPERATORS_BINDING).map(({metadata}: KubeObject): string => metadata.namespace!))
        })
        for (const namespace of [...this.#given].filter((name: string): boolean => !opened.includes(name))) {
            if (!await attempt(namespace, 'closed', (): Promise<void> => this.remove(supervisor, operatorsBinding(namespace).path, signal))) continue
            this.#given.delete(namespace)
            this.log.info('Operators may not work in the namespace %s any more', namespace)
        }
        for (const namespace of opened) {
            const known: boolean = this.#given.has(namespace)
            const given: boolean = await attempt(namespace, 'open', (): Promise<void> => this.applyOne(supervisor, operatorsBinding(namespace), signal).catch((error: Error): void => {
                //The namespace is on its way out
                if (!(error instanceof KubeException) || error.code !== 404) throw error
            }))
            if (!given || known) continue
            this.#given.add(namespace)
            this.log.info('Operators may work in the namespace %s', namespace)
        }
        if (!signal.aborted) this.tellPending(failed)
        return !failed.size
    }

    protected sinceOf(namespace: string, wanted: PendingRight['wanted']): string {
        const former: PendingRight | undefined = this.#pending.get(namespace)
        return former?.wanted === wanted ? former.since : new Date().toISOString()
    }

    /**
     * @param pending what is not as it should be. What was before is as it should be now
     */
    protected tellPending(pending: Map<string, PendingRight>): void {
        const before: Map<string, PendingRight> = this.#pending
        this.#pending = pending
        for (const [namespace, {wanted, raw}] of pending) {
            if (before.get(namespace)?.wanted === wanted) continue
            if (wanted === 'open') this.log.warn('Operators cannot work in the namespace %s yet, which was opened for them: %s. It is tried again', namespace, raw)
            else if (namespace === '*') this.log.error('It is not known where operators may work: %s. It is tried again', raw)
            else this.log.error('Operators can still work in the namespace %s, which was closed for them: %s. It is tried again', namespace, raw)
        }
        if (!isDeepStrictEqual([...before], [...pending])) this.emit('pending')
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
