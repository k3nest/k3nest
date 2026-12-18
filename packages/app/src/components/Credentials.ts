import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {randomBytes} from 'node:crypto'
import {setTimeout as sleep} from 'node:timers/promises'
import type {Credential, CredentialOrder, CredentialsView, NewCredential} from 'shared/credentials'
import type {KubeObject} from 'shared/health'
import {GatewayException} from '../exceptions/GatewayException.js'
import {KubeException} from '../exceptions/KubeException.js'
import {CREDENTIAL_LABEL, CREDENTIALS_NAMESPACE, credentialOf, credentialManifests, kubeconfigOf, lastingToken} from '../lib/kube/credentials.js'
import type {KubeClient} from '../lib/kube/client.js'
import {limitPods} from '../lib/kube/limit.js'
import type {Manifest} from '../lib/kube/roles.js'
import type {ClusterApi} from './ClusterApi.js'

const DAY: number = 24 * 3600

/**
 * What lets other programs into the cluster. Each is an account of its own in Kubernetes. Taking one back is deleting its account:
 * its token holds no more from then on. The tokens are given out once, and k3nest keeps none
 */
export class Credentials extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('clusterApi')
    protected readonly api: ClusterApi

    /**
     * The port at which the API server is reached from outside
     */
    @Configurable(DTO.Number().port())
    protected readonly publicPort: number = 6443

    /**
     * How long Kubernetes may take to make a token that does not end, in milliseconds
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly patience: number = 30000

    /**
     * Those there are, the newest first
     * @param signal
     */
    public async all(signal: AbortSignal): Promise<CredentialsView> {
        const {items} = await this.api.asSupervisor().list<KubeObject>(`/api/v1/namespaces/${CREDENTIALS_NAMESPACE}/serviceaccounts`, {labelSelector: CREDENTIAL_LABEL}, signal)
        return {
            port: this.publicPort,
            ...this.api.outsideAddress ? {address: this.api.outsideAddress} : {},
            credentials: items.map(credentialOf).filter((one): one is Credential => !!one).sort((one: Credential, other: Credential): number => other.createdAt.localeCompare(one.createdAt))
        }
    }

    /**
     * Make one. When it cannot be made as a whole, nothing of it stays
     * @param order
     * @param by the name of who ordered it
     * @param signal
     */
    public async make({address, days, ...order}: CredentialOrder, by: string, signal: AbortSignal): Promise<NewCredential> {
        const supervisor: KubeClient = this.api.asSupervisor()
        const id: string = randomBytes(5).toString('hex')
        const now: number = Date.now()
        const asked: Credential = {id: id, ...order, by: by, createdAt: new Date(now).toISOString(), ...days ? {expiresAt: new Date(now + days * DAY * 1000).toISOString()} : {}}
        try {
            if (order.right === 'namespaceEditor') await limitPods(supervisor, order.namespace!, signal)
            for (const {path, object} of credentialManifests(asked)) await supervisor.apply(path, object, {signal: signal})
            const {token, expiresAt} = days ? await this.tokenOf(supervisor, id, days, signal) : {token: await this.lastingTokenOf(supervisor, id, signal), expiresAt: undefined}
            //The cluster may allow less
            const credential: Credential = {...asked, ...expiresAt ? {expiresAt: expiresAt} : {}}
            if (credential.expiresAt !== asked.expiresAt) for (const {path, object} of credentialManifests(credential).slice(0, 1)) await supervisor.apply(path, object, {signal: signal})
            this.log.info('A credential was made: %s (%s%s)', id, order.right, order.namespace ? ` in ${order.namespace}` : '')
            return {credential: credential, kubeconfig: kubeconfigOf(credential, token, address.includes(':') ? address : `${address}:${this.publicPort}`, this.api.trust)}
        } catch (error) {
            await this.remove(supervisor, asked).catch((left: Error): void => this.log.warn('What was made of the credential %s could not be deleted: %s', id, left.message))
            throw error
        }
    }

    /**
     * A token that ends by itself. It is kept nowhere
     */
    protected async tokenOf(supervisor: KubeClient, id: string, days: number, signal: AbortSignal): Promise<{ token: string, expiresAt: string }> {
        const {status} = await supervisor.json<{ status: { token: string, expirationTimestamp: string } }>({
            method: 'POST',
            url: `${accountOf(id)}/token`,
            body: {apiVersion: 'authentication.k8s.io/v1', kind: 'TokenRequest', spec: {expirationSeconds: days * DAY}},
            signal: signal
        })
        return {token: status.token, expiresAt: new Date(status.expirationTimestamp).toISOString()}
    }

    /**
     * A token that holds until the account is deleted. Kubernetes makes it, and keeps it in a Secret beside the account
     */
    protected async lastingTokenOf(supervisor: KubeClient, id: string, signal: AbortSignal): Promise<string> {
        const {path, object} = lastingToken(id)
        await supervisor.apply(path, object, {signal: signal})
        for (const end: number = Date.now() + this.patience; ; await sleep(200, undefined, {signal: signal})) {
            const {data} = await supervisor.json<{ data?: { token?: string } }>({url: path, signal: signal})
            if (data?.token) return Buffer.from(data.token, 'base64').toString()
            if (Date.now() > end) throw new GatewayException('E_CLUSTER_ANSWER', 'Kubernetes made no token')
        }
    }

    /**
     * Take one back: what holds its token is refused from now on
     * @param id
     * @param signal
     * @returns undefined when there is none
     */
    public async revoke(id: string, signal: AbortSignal): Promise<Credential | undefined> {
        const supervisor: KubeClient = this.api.asSupervisor()
        const credential: Credential | undefined = (await this.all(signal)).credentials.find((one: Credential): boolean => one.id === id)
        if (!credential) return undefined
        await this.remove(supervisor, credential)
        this.log.info('The credential %s was revoked', id)
        return credential
    }

    /**
     * The account first: with it goes the token. Its rights mean nothing without it
     */
    protected async remove(supervisor: KubeClient, credential: Credential): Promise<void> {
        for (const {path} of [...credentialManifests(credential), ...credential.expiresAt ? [] : [lastingToken(credential.id)]] as Manifest[]) await supervisor.json({method: 'DELETE', url: path}).catch((error: Error): void => {
            if (!(error instanceof KubeException) || error.code !== 404) throw error
        })
    }
}

const accountOf = (id: string): string => `/api/v1/namespaces/${CREDENTIALS_NAMESPACE}/serviceaccounts/k3nest-credential-${id}`
