import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import type {IncomingMessage} from 'node:http'
import {readFile} from 'node:fs/promises'
import {setTimeout as sleep} from 'node:timers/promises'
import {isDeepStrictEqual} from 'node:util'
import type {ApiState, PendingRight} from 'shared/live'
import {GatewayException} from '../exceptions/GatewayException.js'
import {KubeException} from '../exceptions/KubeException.js'
import {KubeClient, type KubeCluster, type KubeEndpoint, readAnswer, readStatus} from '../lib/kube/client.js'
import {impersonation, type Person} from '../lib/kube/headers.js'
import type {ClusterTrust} from '../lib/kube/credentials.js'
import {addressOf, type KubeCredentials, type OutsideCluster, readKubeconfig} from '../lib/kube/kubeconfig.js'
import {type KubeNode, kubeNode} from '../lib/kube/nodes.js'
import {follow, type KubeObject} from '../lib/kube/watch.js'
import type {ClusterRoles, GatewayToken} from './ClusterRoles.js'
import type {Shutdown} from './Shutdown.js'

/**
 * The part of ClusterApi that serves persons: the web layer knows this one only, so nothing it does can have the rights of
 * the supervisor
 */
export interface PersonalApi {
    readonly state: ApiState

    /**
     * Where the rights of the operators are not yet what an administrator wants
     */
    readonly pendingRights: PendingRight[]

    as(person: Person): KubeClient

    /**
     * What a 401 means that came as the answer to a person
     */
    refusal(): Promise<GatewayException>

    on(event: 'state' | 'rights', listener: () => void): unknown

    off(event: 'state' | 'rights', listener: () => void): unknown
}

/**
 * The way to the API for a program that acts for a person. It is worth as much as the kubeconfig, as the gateway may take any name: it
 * goes into the environment of that program, and nowhere else
 */
export interface ApiPass {
    server: string
    /**
     * The certificate of the authority of the cluster, unless it is one that every system knows
     */
    authority?: string
    serverName?: string
    token: string
}

/**
 * How long after the gateway got another token a refusal may still be about the one before, in milliseconds
 */
const FORMER: number = 5000

/**
 * How many times in a row a check has to fail before a ready API counts as down, and before every connection to it is
 * broken. A machine that lost its power says nothing: what is open on it would stay open for many minutes. One that is only
 * slow must not lose its terminals
 */
const FAILURES: { down: number, broken: number } = {down: 2, broken: 4}

/**
 * The connection of the supervisor to the Kubernetes API: whether it answers, as whom it is asked, and what its nodes are.
 *
 * Events:
 *  state  (state: ApiState) at each change
 *  nodes  (nodes: KubeNode[]) all of them, at each change and each time the API comes back
 *  rights  the namespaces in which the operators have other rights than they should are others now
 */
export class ClusterApi extends Component implements PersonalApi {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('clusterRoles')
    protected readonly roles: ClusterRoles

    @Inject('shutdown')
    protected readonly shutdown: Pick<Shutdown, 'stopping'>

    /**
     * Where the API server listens for the supervisor. Not the address in the kubeconfig: the forwarding of that port does
     * not apply to connections made in the container
     */
    @Configurable(DTO.String().required())
    protected readonly address: string

    @Configurable(DTO.Number().port())
    protected readonly port: number = 6443

    /**
     * The kubeconfig of the administrator. It may appear later, and change
     */
    @Configurable(DTO.String().required())
    protected readonly kubeconfig: string

    /**
     * In milliseconds. Long enough for nodes on software emulation
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly connectTimeout: number = 15000

    @Configurable(DTO.Number().integer().min(1))
    protected readonly answerTimeout: number = 90000

    /**
     * How long the check of the API may take
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly checkTimeout: number = 10000

    /**
     * How long it counts that the token of the gateway was found to hold, in milliseconds: somebody may cause many refusals
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly verdictLasts: number = 1000

    /**
     * How often the API is checked while it is ready, and while it is not
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly checkInterval: number = 10000

    @Configurable(DTO.Number().integer().min(1))
    protected readonly retryInterval: number = 2000

    readonly #abort: AbortController = new AbortController()

    #state: ApiState = {state: 'starting', since: new Date().toISOString()}

    #cluster: KubeCluster | undefined

    /**
     * The kubeconfig the connection was made from
     */
    #content: string = ''

    /**
     * Where the server is now, when it is not where it was configured, and where the connection goes
     */
    #host: string | undefined

    #connected: string | undefined

    protected get host(): string {
        return this.#host ?? this.address
    }

    /**
     * The API is at another server from now on
     * @param address
     */
    public locate(address: string): void {
        if (address === this.host) return
        this.#host = address
        this.#wake.abort()
    }

    /**
     * A cluster that k3nest did not make: while there is one, it is the one everything here is about
     */
    #outside: OutsideCluster | undefined

    /**
     * Go to a cluster that k3nest did not make, from now on
     * @param cluster
     */
    public use(cluster: OutsideCluster): void {
        this.#outside = cluster
        this.#cluster?.destroy()
        this.unfollow()
        this.#cluster = this.#token = this.#examined = undefined
        this.#content = ''
        this.#failures = 0
        this.setState('starting')
        this.#wake.abort()
    }

    /**
     * Who to ask, and as whom
     */
    protected async source(): Promise<{ endpoint: Pick<KubeEndpoint, 'host' | 'port' | 'serverName'>, credentials: KubeCredentials, content: string }> {
        const outside: OutsideCluster | undefined = this.#outside
        if (outside) return {endpoint: outside, credentials: outside, content: JSON.stringify(outside)}
        const content: string = await readFile(this.kubeconfig, 'utf8')
        return {endpoint: {host: this.host, port: this.port}, credentials: readKubeconfig(content), content: content}
    }

    #credentials: KubeCredentials = {}

    /**
     * Whether the API answers at another server. The connection stays where it is
     * @param address
     * @param signal
     */
    public async answers(address: string, signal: AbortSignal): Promise<boolean> {
        const limited: AbortSignal = AbortSignal.any([signal, AbortSignal.timeout(this.checkTimeout)])
        const cluster: KubeCluster = KubeClient.connect({host: address, port: this.port, connectTimeout: this.checkTimeout, answerTimeout: this.checkTimeout}, readKubeconfig(await readFile(this.kubeconfig, 'utf8')), {
            unreachable: (): void => undefined,
            unauthorized: (): void => undefined
        })
        try {
            const answer: IncomingMessage = await cluster.supervisor.send({url: '/readyz', signal: limited})
            await readAnswer(answer, 64 * 1024)
            return answer.statusCode === 200
        } catch {
            signal.throwIfAborted()
            return false
        } finally {
            cluster.destroy()
        }
    }

    #token: (GatewayToken & { renew: number }) | undefined

    /**
     * When the token was asked for that is not the first one
     */
    #issuedAt: number = 0

    #hadToken: boolean = false

    /**
     * Whether the token still holds, as far as that was asked a moment ago
     */
    #examined: Promise<boolean> | undefined

    #failures: number = 0

    #nodes: Map<string, KubeNode> | undefined

    /**
     * Aborted when the API goes down: what the supervisor follows is followed anew afterwards
     */
    #following: AbortController | undefined

    #wake: AbortController = new AbortController()

    #work: Promise<void> = Promise.resolve()

    protected async init(): Promise<void> {
        //Every open channel listens to the state
        this.setMaxListeners(0)
        this.roles.addListener('pending', (): void => this.tell('rights', undefined))
        this.#work = this.watchOver(this.#abort.signal)
    }

    protected async destroy(): Promise<void> {
        this.#abort.abort()
        this.unfollow()
        this.#cluster?.destroy()
        await this.#work
    }

    /**
     * Whether the API answers
     */
    public get state(): ApiState {
        return this.#state
    }

    /**
     * Since when the API has not answered, whatever was tried meanwhile; undefined while it does
     */
    public get silentSince(): Date | undefined {
        return this.#silentSince
    }

    #silentSince: Date | undefined = new Date()

    /**
     * The nodes as Kubernetes knows them; undefined while the API does not answer, as what was known before may be wrong
     */
    public get nodes(): KubeNode[] | undefined {
        return this.#state.state === 'ready' && this.#nodes ? [...this.#nodes.values()] : undefined
    }

    public get pendingRights(): PendingRight[] {
        return this.roles.pending
    }

    /**
     * What a 401 means that came as the answer to a person: that Kubernetes refuses the account of k3nest, or that somebody
     * behind it refuses Kubernetes. Kubernetes itself is asked: both answers can look the same
     */
    public async refusal(): Promise<GatewayException> {
        const holds: boolean = await this.examine()
        //What was refused a moment ago may have been the token before this one
        return holds && Date.now() - this.#issuedAt > FORMER
            ? new GatewayException('E_CLUSTER_BEHIND', 'Something behind the Kubernetes API refuses it: the node of the pod, or an API that was added')
            : new GatewayException('E_CLUSTER_CREDENTIAL', 'Kubernetes refuses the account of k3nest')
    }

    /**
     * Find out whether the token of the gateway still holds. One that does not is replaced
     */
    protected examine(): Promise<boolean> {
        if (this.#examined) return this.#examined
        const examined: Promise<boolean> = this.#examined = this.holds().then((holds: boolean): boolean => {
            if (!holds) {
                this.#token = undefined
                this.#wake.abort()
            }
            setTimeout((): void => {
                if (this.#examined === examined) this.#examined = undefined
            }, holds ? this.verdictLasts : 0).unref()
            return holds
        })
        return examined
    }

    protected async holds(): Promise<boolean> {
        if (!this.#token || !this.#cluster) return false
        try {
            const {status} = await this.#cluster.supervisor.json<{ status?: { authenticated?: boolean } }>({
                method: 'POST',
                url: '/apis/authentication.k8s.io/v1/tokenreviews',
                body: {apiVersion: 'authentication.k8s.io/v1', kind: 'TokenReview', spec: {token: this.#token.token}},
                signal: AbortSignal.timeout(this.checkTimeout)
            })
            return status?.authenticated === true
        } catch {
            //It cannot be found out: another token does no harm
            return false
        }
    }

    /**
     * The API for a person, with the rights of the person
     * @param person
     * @throws GatewayException while the API is not ready
     */
    public as(person: Person): KubeClient {
        if (this.#state.state !== 'ready' || !this.#cluster || !this.#token || this.#token.expires <= Date.now()) throw this.unavailable()
        return this.#cluster.person(this.#token.token, person)
    }

    /**
     * The same for another program, which sends the name of the person by itself
     * @param person who it will act for
     * @throws GatewayException while the API is not ready
     */
    public pass(person: Person): ApiPass {
        //Nobody without a name of k3nest gets one
        impersonation(person)
        if (this.#state.state !== 'ready' || !this.#token || this.#token.expires <= Date.now()) throw this.unavailable()
        const {authority, serverName} = {...this.#credentials, ...this.#outside}
        return {server: `https://${addressOf(this.#outside ?? {host: this.host, port: this.port})}`, ...authority ? {authority: authority} : {}, ...serverName ? {serverName: serverName} : {}, token: this.#token.token}
    }

    /**
     * Whom a program outside has to trust. The certificate of k3s has the addresses of its servers, not the one at which the container
     * is reached, but always the name kubernetes
     */
    public get trust(): ClusterTrust {
        if (!this.#content) throw this.unavailable()
        const {authority} = this.#credentials
        const serverName: string | undefined = this.#outside ? this.#outside.serverName : 'kubernetes'
        return {...authority ? {authority: authority} : {}, ...serverName ? {serverName: serverName} : {}}
    }

    /**
     * Where programs outside reach a cluster that k3nest did not make: as k3nest does. Nothing for its own
     */
    public get outsideAddress(): string | undefined {
        return this.#outside && addressOf(this.#outside)
    }

    /**
     * The API with the rights of the administrator of the cluster, for what the supervisor does by itself, or after it has
     * checked a permission of its own. Never for what comes from a browser
     * @throws GatewayException while the API is not ready
     */
    public asSupervisor(): KubeClient {
        if (this.#state.state !== 'ready' || !this.#cluster) throw this.unavailable()
        return this.#cluster.supervisor
    }

    /**
     * Wait until the API is ready
     * @param signal
     */
    public async ready(signal: AbortSignal): Promise<void> {
        signal.throwIfAborted()
        if (this.#state.state === 'ready') return
        await new Promise<void>((resolve: () => void, reject: (reason: unknown) => void): void => {
            const done = (finish: () => void): void => {
                this.off('state', onState)
                signal.removeEventListener('abort', onAbort)
                finish()
            }
            const onState = ({state}: ApiState): void => {
                if (state === 'ready') done(resolve)
            }
            const onAbort = (): void => done((): void => reject(signal.reason))
            this.on('state', onState)
            signal.addEventListener('abort', onAbort)
        })
    }

    protected unavailable(): GatewayException {
        const {state, since, reason} = this.#state
        //For a moment: the token was refused, and another one is being asked for
        if (state === 'ready') return new GatewayException('E_CLUSTER_CREDENTIAL', 'Kubernetes refuses the account of k3nest')
        return new GatewayException(state === 'down' ? 'E_CLUSTER_DOWN' : 'E_CLUSTER_STARTING', 'The Kubernetes API is not ready', {
            since: since,
            ...(reason ? {cause: reason.code} : {})
        })
    }

    protected async watchOver(signal: AbortSignal): Promise<void> {
        while (!signal.aborted) {
            const failure: ApiState['reason'] = await this.check(signal).then((): undefined => undefined, (error: Error): ApiState['reason'] => this.reasonOf(error))
            if (signal.aborted) return
            //That the API goes away while the nodes are powered off is no failure
            if (failure) this.failed(this.shutdown.stopping ? {code: 'E_STOPPING'} : failure)
            else this.succeeded()
            //The second look comes soon: until then who asks is kept waiting
            const pause: number = this.#state.state === 'ready' && !this.#failures && this.#token ? this.checkInterval : this.retryInterval
            //Made here: what fails during a check does not call for another one
            this.#wake = new AbortController()
            await sleep(pause, undefined, {signal: AbortSignal.any([signal, this.#wake.signal])}).catch((): void => undefined)
        }
    }

    /**
     * See that the API answers, that the roles are there and that the token holds
     */
    protected async check(signal: AbortSignal): Promise<void> {
        await this.connect()
        const supervisor: KubeClient = this.#cluster!.supervisor
        const limited: AbortSignal = AbortSignal.any([signal, AbortSignal.timeout(this.checkTimeout)])
        const answer: IncomingMessage = await supervisor.send({url: '/readyz', signal: limited})
        if (answer.statusCode !== 200) throw new KubeException(await readStatus(answer))
        await readAnswer(answer, 64 * 1024)
        //Longer than a check: on a new cluster, each of these has to wait for the database
        const patient: AbortSignal = AbortSignal.any([signal, AbortSignal.timeout(this.answerTimeout)])
        if (this.#state.state !== 'ready' || !this.#token) await this.roles.apply(supervisor, patient)
        if (!this.#token || this.#token.renew <= Date.now()) {
            const former: GatewayToken | undefined = this.#token
            try {
                const token: GatewayToken = await this.roles.token(supervisor, patient)
                this.#examined = undefined
                if (this.#hadToken) this.#issuedAt = Date.now()
                this.#hadToken = true
                this.#token = {...token, renew: Date.now() + (token.expires - Date.now()) * 0.8}
            } catch (error) {
                //The one at hand holds for hours
                if (!former || former.expires <= Date.now()) throw error
                this.log.warn('The token of the gateway is not renewed yet: %s', (error as Error).message)
            }
        }
    }

    /**
     * Read the kubeconfig, and connect anew when it is another one
     */
    protected async connect(): Promise<void> {
        const {endpoint, credentials, content} = await this.source()
        const {host} = endpoint
        if (this.#cluster && content === this.#content && host === this.#connected) return
        this.#cluster?.destroy()
        this.unfollow()
        this.#token = this.#examined = undefined
        this.#cluster = KubeClient.connect(
            {...endpoint, connectTimeout: this.connectTimeout, answerTimeout: this.answerTimeout},
            credentials,
            {
                unreachable: (): void => this.#wake.abort(),
                unauthorized: (by: 'certificate' | 'token'): void => {
                    if (by === 'token') return void this.examine()
                    //Another token is asked for with the next check: as the certificate is refused, that says so
                    this.#token = undefined
                    this.#wake.abort()
                }
            }
        )
        this.#content = content
        this.#credentials = credentials
        this.#connected = host
    }

    protected succeeded(): void {
        this.#failures = 0
        if (this.#state.state !== 'ready') {
            this.log.info('The Kubernetes API answers')
            this.setState('ready')
        }
        if (!this.#following) this.follow()
    }

    protected follow(): void {
        const following: AbortController = this.#following = new AbortController()
        const supervisor: KubeClient = this.#cluster!.supervisor
        void this.roles.followNamespaces(supervisor, following.signal)
        void follow<KubeObject>(supervisor, '/api/v1/nodes', {}, {
            all: (nodes: KubeObject[]): void => {
                this.#nodes = new Map(nodes.map((node: KubeObject): [string, KubeNode] => [node.metadata.name, kubeNode(node)]))
                this.tell('nodes', this.nodes)
            },
            changed: (node: KubeObject): void => {
                const seen: KubeNode = kubeNode(node)
                if (isDeepStrictEqual(this.#nodes!.get(seen.name), seen)) return
                this.#nodes!.set(seen.name, seen)
                this.tell('nodes', this.nodes)
            },
            removed: ({metadata}: KubeObject): void => {
                if (this.#nodes!.delete(metadata.name)) this.tell('nodes', this.nodes)
            },
            //While it is the API that does not answer, the state says so
            failed: (error: Error): void => this.log[error instanceof KubeException ? 'warn' : 'debug']('The nodes cannot be followed: %s', error.message)
        }, following.signal)
    }

    protected unfollow(): void {
        this.#following?.abort()
        this.#following = undefined
        this.#nodes = undefined
    }

    protected failed(reason: NonNullable<ApiState['reason']>): void {
        this.#failures++
        if (this.#state.state === 'ready' && this.#failures < FAILURES.down) return
        if (reason.code === 'E_API_UNREACHABLE' && this.#failures === FAILURES.broken) this.#cluster?.destroy()
        if (this.#state.state === 'ready') {
            this.unfollow()
            if (!this.shutdown.stopping) this.log.error('The Kubernetes API does not answer any more: %s', reason.raw)
            this.setState('down', reason)
        } else if (!isDeepStrictEqual(this.#state.reason, reason)) this.setState(this.#state.state, reason)
    }

    protected setState(state: ApiState['state'], reason?: ApiState['reason']): void {
        this.#silentSince = state === 'ready' ? undefined : this.#silentSince ?? new Date()
        this.#state = {
            state: state,
            since: state === this.#state.state ? this.#state.since : new Date().toISOString(),
            ...(reason ? {reason: reason} : {})
        }
        this.tell('state', this.#state)
    }

    /**
     * Emit an event. What goes wrong in a listener is not the fault of the API
     */
    protected tell(event: 'state' | 'nodes' | 'rights', value: unknown): void {
        try {
            this.emit(event, value)
        } catch (error) {
            this.log.error(error as Error, 'A change of the Kubernetes API was not handled: %s', (error as Error).message)
        }
    }

    protected reasonOf(error: Error & { code?: unknown }): NonNullable<ApiState['reason']> {
        if (error instanceof KubeException) {
            if (error.code === 401) return {code: 'E_CLUSTER_CREDENTIAL', raw: error.message}
            //What /readyz says is one line for each part, the failed ones with [-]
            const parts: string[] = error.message.match(/^\[-]\S+/gm) ?? []
            return {code: 'E_API_NOT_READY', params: {status: error.code}, raw: parts.map((part: string): string => part.slice(3)).join(', ') || error.message}
        }
        if (error.code === 'ENOENT') return {code: 'E_API_NO_KUBECONFIG'}
        if (error instanceof GatewayException || error.name === 'TimeoutError' || error.name === 'AbortError') return {code: 'E_API_UNREACHABLE', raw: error.message}
        return {code: 'E_API_UNUSABLE', raw: error.message}
    }
}
