import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {createReadStream} from 'node:fs'
import path from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {CommandFailedException} from '../exceptions/CommandFailedException.js'
import {installedVersion, k3sConfiguration, readyNodes} from '../lib/k3s.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {GuestAccess} from './GuestAccess.js'
import type {Artifact, K3sRelease, K3sReleases} from './K3sReleases.js'
import type {Nodes} from './Nodes.js'
import type {Secrets} from './Secrets.js'

const CONFIGURATION: string = '/etc/rancher/k3s/config.yaml'

const IMAGES: string = '/var/lib/rancher/k3s/agent/images'

const INSTALLER: string = '/var/lib/k3nest/install.sh'

const INSTALL_LOG: string = '/var/log/k3nest-k3s-install.log'

const READY_TIMEOUT: number = 20 * 60000

export type K3sState = 'waiting for the node' | 'copying' | 'waiting for the server' | 'installing' | 'installed' | 'failed'

/**
 * Installs k3s in the nodes: it copies the release and the configuration into each of them, over SSH, and runs the
 * installer there. A node is installed once it was ready and has written everything to its disk. From then on it is left as
 * it is, whatever the version: upgrading is another matter. A node that cannot be installed is reported as failed, and left
 * for someone to look at and rebuild: nothing is ever removed from a node here
 */
export class Provisioner extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('secrets')
    protected readonly secrets: Secrets

    @Inject('guestAccess')
    protected readonly guestAccess: GuestAccess

    @Inject('k3sReleases')
    protected readonly releases: K3sReleases

    @Inject('nodes')
    protected readonly nodes: Nodes

    /**
     * How long to wait before looking again at an installed node that did not answer, in milliseconds
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly retryInterval: number = 15000

    /**
     * How long a node being installed may take to answer, and then to become ready, in milliseconds
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly installTimeout: number = 15 * 60000

    readonly #states: Map<number, K3sState> = new Map()

    readonly #failures: Map<number, string> = new Map()

    #serverInstalled: () => void

    /**
     * Settles once the server is installed
     */
    readonly #server: Promise<void> = new Promise((resolve: () => void): void => void (this.#serverInstalled = resolve))

    /**
     * How far the installation of a node is
     * @param index
     */
    public state(index: number): K3sState {
        return this.#states.get(index) ?? 'waiting for the node'
    }

    /**
     * Why the installation of a node failed, or why one that is installed does not answer
     * @param index
     */
    public failure(index: number): string | undefined {
        return this.#failures.get(index)
    }

    /**
     * Wait until the server is installed
     * @param signal
     */
    public async server(signal: AbortSignal): Promise<void> {
        signal.throwIfAborted()
        let abort: () => void
        return Promise.race([
            this.#server,
            new Promise<never>((_: unknown, reject: (reason: unknown) => void): void => signal.addEventListener('abort', abort = (): void => reject(signal.reason), {once: true}))
        ]).finally((): void => signal.removeEventListener('abort', abort))
    }

    /**
     * Report a node that is not installed, and will not be until it is rebuilt
     * @param index
     * @param reason
     */
    public fail(index: number, reason: string): void {
        this.#states.set(index, 'failed')
        this.#failures.set(index, reason)
        const name: string = this.spec.nodeName(index)
        this.log.error('%s is not installed: %s\nTo build it again, with a new disk: k3nest rebuild %s', name, reason, name)
    }

    /**
     * Install k3s in a node that does not have it; in the others, look at its version. The server comes first: the files are
     * copied to the agents while it is being installed
     * @param index
     * @param signal
     * @returns once the node is installed, or failed
     */
    public async provision(index: number, signal: AbortSignal): Promise<void> {
        this.#failures.delete(index)
        this.#states.set(index, 'waiting for the node')
        if (!this.nodes.isIncomplete(index)) {
            await this.inspect(index, signal)
            if (index === 1) this.#serverInstalled()
            return
        }
        try {
            await this.guestAccess.waitUntilReachable(index, signal, this.installTimeout)
            const release: K3sRelease = await this.releases.current(signal)
            await this.step('copying k3s', (): Promise<void> => this.copy(index, release, signal))
            if (index !== 1) {
                this.#states.set(index, 'waiting for the server')
                await this.server(signal)
            }
            await this.install(index, release, signal)
            if (index === 1) this.#serverInstalled()
        } catch (error) {
            signal.throwIfAborted()
            const reason: string = (error as Error).message
            await this.nodes.recordFailure(index, reason.split('\n')[0])
            this.fail(index, reason)
        }
    }

    /**
     * Wait until the nodes that are installed are ready, 20 minutes at most
     * @param since when the virtual machines were started
     * @param signal
     */
    public async waitUntilReady(since: Date, signal: AbortSignal): Promise<boolean> {
        let ready: string[] = []
        for (const deadline: number = Date.now() + READY_TIMEOUT; Date.now() < deadline; await sleep(3000, undefined, {signal: signal})) {
            const list: string | undefined = await this.guestAccess
                .run(1, 'sudo k3s kubectl get nodes,leases -n kube-node-lease -o json', {signal: signal, timeout: 60000})
                //The API restarts, or is not there yet
                .catch((): undefined => undefined)
            signal.throwIfAborted()
            if (!list) continue
            const now: string[] = readyNodes(list, since)
            if (now.join() !== ready.join()) this.log.info('Nodes ready: %s', now.join(', ') || 'none')
            ready = now
            const installed: number[] = this.spec.indices.filter((index: number): boolean => this.state(index) === 'installed')
            //Being rebuilt
            if (this.spec.indices.some((index: number): boolean => !['installed', 'failed'].includes(this.state(index)))) continue
            if (!installed.every((index: number): boolean => ready.includes(this.spec.nodeName(index)))) continue
            const failed: string = this.spec.indices.filter((index: number): boolean => this.state(index) === 'failed').map((index: number): string => this.spec.nodeName(index)).join(', ')
            if (failed) this.log.warn('The cluster is ready with %d of %d nodes. Not installed: %s', installed.length, this.spec.nodes, failed)
            else this.log.info('The cluster is ready: %d of %d nodes', installed.length, this.spec.nodes)
            return true
        }
        this.log.warn('The cluster is not ready after %d minutes. Nodes ready: %s', READY_TIMEOUT / 60000, ready.join(', ') || 'none')
        return false
    }

    /**
     * Wait for a node that is installed, however long it takes: it may hold data, there is nothing else to do with it
     */
    protected async inspect(index: number, signal: AbortSignal): Promise<void> {
        const name: string = this.spec.nodeName(index)
        for (; ;) {
            try {
                await this.guestAccess.waitUntilReachable(index, signal)
                const output: string = await this.guestAccess.run(index, 'sudo k3s --version', {signal: signal, timeout: 60000})
                this.#failures.delete(index)
                this.#states.set(index, 'installed')
                this.log.info('%s: k3s %s is installed', name, installedVersion(output) ?? '(unknown version)')
                return
            } catch (error) {
                signal.throwIfAborted()
                const reason: string = this.reason(error as Error)
                if (this.#failures.get(index) !== reason) this.log.error('%s is installed but does not answer: %s', name, reason)
                this.#failures.set(index, reason)
            }
            await sleep(this.retryInterval, undefined, {signal: signal})
        }
    }

    /**
     * Copy a release into a node
     */
    protected async copy(index: number, release: K3sRelease, signal: AbortSignal): Promise<void> {
        this.#states.set(index, 'copying')
        const started: number = Date.now()
        await this.send(index, release.binary, '/usr/local/bin/k3s', '755', signal)
        await this.send(index, release.images, `${IMAGES}/${path.basename(release.images.file)}`, '644', signal)
        await this.send(index, release.installer, INSTALLER, '755', signal)
        this.log.info('%s: k3s %s copied in %d s', this.spec.nodeName(index), release.version, Math.round((Date.now() - started) / 1000))
    }

    /**
     * Copy a file into a node. It appears under its name once it is complete and on the disk
     */
    protected async send(index: number, {file, checksum}: Artifact, target: string, mode: string, signal: AbortSignal): Promise<void> {
        const part: string = `${target}.part`
        await this.guestAccess.run(index, this.root(
            `mkdir -p ${path.posix.dirname(target)}`,
            `cat > ${part}`,
            `echo "${checksum}  ${part}" | sha256sum --check --status || { echo "${part} arrived damaged" >&2; exit 1; }`,
            `chmod ${mode} ${part}`,
            `sync ${part}`,
            `mv ${part} ${target}`
        ), {input: createReadStream(file), signal: signal, timeout: this.installTimeout})
    }

    /**
     * Configure k3s in a node, run the installer and start it
     */
    protected async install(index: number, release: K3sRelease, signal: AbortSignal): Promise<void> {
        this.#states.set(index, 'installing')
        const started: number = Date.now()
        await this.step('installing k3s', async (): Promise<void> => {
            if (index !== 1) await this.forget(index, signal)
            //Through the standard input: the configuration carries the cluster token
            await this.guestAccess.run(index, this.root(
                `mkdir -p ${path.posix.dirname(CONFIGURATION)}`,
                `umask 077`,
                `cat > ${CONFIGURATION}.part`,
                `mv ${CONFIGURATION}.part ${CONFIGURATION}`
            ), {input: k3sConfiguration(this.spec, index, await this.secrets.token()), signal: signal, timeout: 60000})
            await this.guestAccess.run(index, this.root(
                //k3s imports the images again at each start without this file
                `touch ${IMAGES}/.cache.json`,
                `export INSTALL_K3S_SKIP_DOWNLOAD=true INSTALL_K3S_SKIP_START=true INSTALL_K3S_EXEC=${index === 1 ? 'server' : 'agent'}`,
                `${INSTALLER} > ${INSTALL_LOG} 2>&1 || { tail -n 5 ${INSTALL_LOG} >&2; exit 1; }`,
                //Not waited for: an agent may say that it has started five minutes after its node is ready, as its network
                //policy controller waits for a heartbeat later than its own start, and they are five minutes apart
                `systemctl start --no-block ${this.service(index)}`
            ), {signal: signal, timeout: 120000})
        })
        await this.waitForNode(index, signal)
        await this.step('writing its disk', (): Promise<string> => this.guestAccess.run(index, 'sync', {signal: signal, timeout: 120000}))
        if (index === 1) await this.releases.recordVersion(release.version)
        await this.nodes.markComplete(index)
        this.#states.set(index, 'installed')
        this.log.info('%s: k3s installed as %s in %d s', this.spec.nodeName(index), index === 1 ? 'server' : 'agent', Math.round((Date.now() - started) / 1000))
    }

    /**
     * Make the server forget the node that had this name before. It remembers the password of each node, and refuses another
     * one by the same name
     */
    protected async forget(index: number, signal: AbortSignal): Promise<void> {
        const name: string = this.spec.nodeName(index)
        await this.guestAccess.run(1, this.root(
            //The API of a server that was installed before may still be starting
            `until k3s kubectl get --raw=/readyz >/dev/null 2>&1; do sleep 1; done`,
            `k3s kubectl delete node ${name} --ignore-not-found`,
            `k3s kubectl delete secret ${name}.node-password.k3s -n kube-system --ignore-not-found`
        ), {signal: signal, timeout: 300000})
    }

    /**
     * Wait until the server says that a node that was just installed is ready
     */
    protected async waitForNode(index: number, signal: AbortSignal): Promise<void> {
        let reason: string = ''
        for (const deadline: number = Date.now() + this.installTimeout; Date.now() < deadline; await sleep(Math.min(2000, this.retryInterval), undefined, {signal: signal})) {
            try {
                await this.guestAccess.run(1, this.root(
                    //The service of the server is up before its database is complete: the definitions of its own resources
                    //come last
                    `k3s kubectl wait --for=condition=Established crd/addons.k3s.cattle.io crd/helmcharts.helm.cattle.io --timeout=10s`,
                    `k3s kubectl wait --for=condition=Ready node/${this.spec.nodeName(index)} --timeout=20s`
                ), {signal: signal, timeout: 60000})
                return
            } catch (error) {
                signal.throwIfAborted()
                reason = this.reason(error as Error)
            }
        }
        const log: string = await this.guestAccess
            .run(index, `sudo journalctl -u ${this.service(index)} -n 10 --no-pager -o cat | cut -c1-300`, {signal: signal, timeout: 60000})
            .catch((error: Error): string => error.message)
        throw new Error(`the node was not ready after ${Math.round(this.installTimeout / 60000)} minutes: ${reason}\nThe end of the log of k3s:\n${log}`)
    }

    /**
     * What an error means to someone who does not know the commands
     */
    protected reason(error: Error): string {
        return error instanceof CommandFailedException && error.reason ? error.reason : error.message
    }

    protected service(index: number): string {
        return index === 1 ? 'k3s' : 'k3s-agent'
    }

    /**
     * A command that runs shell lines as root, up to the first that fails. They must not contain single quotes
     */
    protected root(...lines: string[]): string {
        return `sudo sh -euc '${lines.join('; ')}'`
    }

    /**
     * Do a step of an installation, once: what fails inside the container has a reason that does not go away by itself
     */
    protected async step<T>(what: string, work: () => Promise<T>): Promise<T> {
        try {
            return await work()
        } catch (error) {
            throw new Error(`${what} failed: ${this.reason(error as Error)}`)
        }
    }
}
