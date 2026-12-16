import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {createReadStream} from 'node:fs'
import {stat} from 'node:fs/promises'
import path from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import type {NodeRole, Reason} from 'shared'
import {CommandFailedException} from '../exceptions/CommandFailedException.js'
import {StepException} from '../exceptions/StepException.js'
import {changedBy, preparationScript} from '../lib/preparation.js'
import {CONFIGURATION, ETCD_STATE, etcdState, forgetJoin, installedVersion, k3sConfiguration, leaveRole, resetEtcd, SERVICES} from '../lib/k3s.js'
import {type KubernetesAccess, NODES, passwordOf} from '../lib/kubernetes.js'
import type {NodeRecord, VmNode} from '../lib/nodes.js'
import {reasonOf} from '../lib/reasons.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {Artifact, K3sRelease, K3sReleases} from './K3sReleases.js'
import type {NodeAccess} from './NodeAccess.js'
import type {NodeRegistry} from './NodeRegistry.js'
import type {Secrets} from './Secrets.js'


export const IMAGES: string = '/var/lib/rancher/k3s/agent/images'

export const INSTALLER: string = '/var/lib/k3nest/install.sh'

export const INSTALL_LOG: string = '/var/log/k3nest-k3s-install.log'

/**
 * Installs k3s in the nodes, a step at a time: it copies the release and the configuration into a node, over SSH, and runs
 * the installer there. Each step is done once: what fails inside the container has a reason that does not go away by itself.
 * Nothing is ever removed from a node here
 */
export class Provisioner extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('secrets')
    protected readonly secrets: Secrets

    @Inject('registry')
    protected readonly registry: NodeRegistry

    @Inject('nodeAccess')
    protected readonly nodeAccess: NodeAccess

    @Inject('kubernetes')
    protected readonly kubernetes: KubernetesAccess

    @Inject('k3sReleases')
    protected readonly releases: K3sReleases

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

    /**
     * How long nothing may move while a file is copied into a node, in milliseconds
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly stallTimeout: number = 60000

    /**
     * Why the nodes that are installed do not answer
     */
    readonly #silent: Map<string, Reason> = new Map()

    /**
     * Why a node that is installed does not answer, undefined when it does
     * @param name
     */
    public silence(name: string): Reason | undefined {
        return this.#silent.get(name)
    }

    /**
     * Wait for a node that is installed, however long it takes: it may hold data, there is nothing else to do with it
     * @param name
     * @param signal
     */
    public async inspect(name: string, signal: AbortSignal): Promise<void> {
        try {
            for (; ; await sleep(this.retryInterval, undefined, {signal: signal})) {
                try {
                    await this.nodeAccess.waitUntilReachable(name, signal)
                    const output: string = await this.nodeAccess.run(name, 'sudo k3s --version', {signal: signal, timeout: 60000})
                    this.log.info('%s: k3s %s is installed', name, installedVersion(output) ?? '(unknown version)')
                    return
                } catch (error) {
                    signal.throwIfAborted()
                    const reason: Reason = reasonOf(error)
                    if (this.#silent.get(name)?.raw !== reason.raw) this.log.error('%s is installed but does not answer: %s', name, this.textOf(error as Error))
                    this.#silent.set(name, reason)
                }
            }
        } finally {
            this.#silent.delete(name)
        }
    }

    /**
     * Wait until a node that is being installed accepts connections
     * @param name
     * @param signal
     */
    public async reach(name: string, signal: AbortSignal): Promise<void> {
        await this.nodeAccess.waitUntilReachable(name, signal, this.installTimeout)
    }

    /**
     * Copy a release into a node
     * @param name
     * @param release
     * @param signal
     * @param progress
     */
    public async copy(name: string, release: K3sRelease, signal: AbortSignal, progress: (done: number, total: number) => void): Promise<void> {
        await this.step('E_COPY', 'copying k3s', async (): Promise<void> => {
            const started: number = Date.now()
            const files: [Artifact, string, string][] = [
                [release.binary, '/usr/local/bin/k3s', '755'],
                [release.images, `${IMAGES}/${path.basename(release.images.file)}`, '644'],
                [release.installer, INSTALLER, '755']
            ]
            const sizes: number[] = await Promise.all(files.map(async ([{file}]): Promise<number> => (await stat(file)).size))
            const total: number = sizes.reduce((sum: number, size: number): number => sum + size, 0)
            let copied: number = 0
            for (const [position, [artifact, target, mode]] of files.entries()) {
                await this.send(name, artifact, target, mode, signal, (done: number): void => progress(copied + done, total))
                copied += sizes[position]
            }
            progress(total, total)
            this.log.info('%s: k3s %s copied in %d s', name, release.version, Math.round((Date.now() - started) / 1000))
        }, signal)
    }

    /**
     * Copy a file into a node. It appears under its name once it is complete and on the disk
     */
    public async send(name: string, {file, checksum}: Artifact, target: string, mode: string, signal: AbortSignal, progress: (done: number) => void): Promise<void> {
        const part: string = `${target}.part`
        await this.nodeAccess.runAsRoot(name, [
            `mkdir -p ${path.posix.dirname(target)}`,
            `cat > ${part}`,
            `echo "${checksum}  ${part}" | sha256sum --check --status || { echo "${part} arrived damaged" >&2; exit 1; }`,
            `chmod ${mode} ${part}`,
            `sync ${part}`,
            `mv ${part} ${target}`
        ], {input: createReadStream(file), signal: signal, timeout: this.stallTimeout, progress: progress})
    }

    /**
     * Configure k3s in a node, run the installer and start it. The server must be installed and its API ready before an agent
     * @param name
     * @param signal
     */
    public async install(name: string, signal: AbortSignal): Promise<void> {
        const node: VmNode = this.registry.vm(name)
        await this.step('E_INSTALL', 'installing k3s', async (): Promise<void> => {
            const join: string | undefined = this.registry.joinAddress(name)
            if (!join && !this.registry.founds(name)) throw new Error('there is no server to join')
            //The server remembers the password of each node, and refuses another machine by the same name
            if (!this.registry.founds(name)) for (const former of [`${NODES}/${name}`, passwordOf(name)]) await this.kubernetes.delete(former, signal)
            await this.setUp(node, join, signal)
        }, signal)
    }

    /**
     * Give an installed node the other role, where it is. One that becomes an agent has left etcd before
     * @param name
     * @param role
     * @param signal
     */
    public async switchRole(name: string, role: NodeRole, signal: AbortSignal): Promise<void> {
        const node: VmNode = this.registry.vm(name)
        await this.step('E_INSTALL', 'changing the role', async (): Promise<void> => {
            const join: string | undefined = this.registry.joinAddress(name)
            if (!join) throw new Error('there is no server to join')
            await this.nodeAccess.runAsRoot(name, leaveRole(role), {signal: signal, timeout: 180000})
            await this.setUp({...node, role: role}, join, signal)
        }, signal)
    }

    /**
     * What etcd says of itself on a server of either kind: see etcdState()
     * @param name
     * @param signal
     */
    public async etcdOf(name: string, signal: AbortSignal): Promise<{ leader?: boolean, learner?: boolean }> {
        return etcdState(await this.nodeAccess.runAsRoot(name, [ETCD_STATE], {signal: signal, timeout: 20000}))
    }

    /**
     * Make a server of either kind the only member of etcd, with the data it has, and start k3s there again
     * @param name
     * @param signal
     */
    public async resetEtcd(name: string, signal: AbortSignal): Promise<void> {
        await this.step('E_RESET', 'resetting etcd', (): Promise<string> => this.nodeAccess.runAsRoot(name, resetEtcd(), {signal: signal, timeout: this.installTimeout}), signal)
    }

    /**
     * Write the configuration of k3s, and start it in the role of the node
     */
    protected async setUp(node: VmNode, join: string | undefined, signal: AbortSignal): Promise<void> {
        const {name} = node
        //Through the standard input: the configuration carries a token
        await this.nodeAccess.runAsRoot(name, [
            `mkdir -p ${path.posix.dirname(CONFIGURATION)}`,
            'umask 077',
            `cat > ${CONFIGURATION}.part`,
            `mv ${CONFIGURATION}.part ${CONFIGURATION}`
        ], {input: k3sConfiguration(this.spec, node, join, await this.secrets.tokens()), signal: signal, timeout: 60000})
        //The image cache, read by k3s when it starts, and what Longhorn needs of the system
        await this.prepareNode(name, signal)
        await this.nodeAccess.runAsRoot(name, [
            //k3s imports the images again at each start without this file
            `touch ${IMAGES}/.cache.json`,
            `export INSTALL_K3S_SKIP_DOWNLOAD=true INSTALL_K3S_SKIP_START=true INSTALL_K3S_EXEC=${node.role}`,
            `${INSTALLER} > ${INSTALL_LOG} 2>&1 || { tail -n 5 ${INSTALL_LOG} >&2; exit 1; }`,
            //Not waited for: an agent may say that it has started five minutes after its node is ready, as its network
            //policy controller waits for a heartbeat later than its own start, and they are five minutes apart
            `systemctl start --no-block ${this.service(node)}`
        ], {signal: signal, timeout: 120000})
    }

    /**
     * Fill in what a node needs beside k3s: at its installation, and on the nodes there are at each start of the supervisor
     * (the user's decision, 2026-12-15). Only what is missing is added; nothing restarts k3s
     * @param name
     * @param signal
     * @returns what was changed
     */
    public async prepareNode(name: string, signal: AbortSignal): Promise<string[]> {
        const cache = this.spec.cachedRegistries.length ? {registries: this.spec.cachedRegistries, endpoint: this.spec.cacheEndpoint} : undefined
        return changedBy(await this.nodeAccess.runAsRoot(name, ['sh -s'], {input: preparationScript(cache), signal: signal, timeout: 120000}))
    }

    /**
     * Wait until the server says that a node that was just installed is ready
     * @param name
     * @param signal
     */
    public async waitUntilReady(name: string, signal: AbortSignal): Promise<void> {
        const node: NodeRecord = this.registry.get(name)
        let reason: string = ''
        for (const deadline: number = Date.now() + this.installTimeout; Date.now() < deadline; await sleep(Math.min(2000, this.retryInterval), undefined, {signal: signal})) {
            try {
                await this.nodeAccess.runAsRoot(this.registry.main.name, [
                    //The service of the server is up before its database is complete: the definitions of its own resources
                    //come last
                    'k3s kubectl wait --for=condition=Established crd/addons.k3s.cattle.io crd/helmcharts.helm.cattle.io --timeout=10s',
                    `k3s kubectl wait --for=condition=Ready node/${name} --timeout=20s`
                ], {signal: signal, timeout: 60000})
                return
            } catch (error) {
                signal.throwIfAborted()
                reason = this.textOf(error as Error)
            }
        }
        const log: string = await this.nodeAccess
            .run(name, `sudo journalctl -u ${this.service(node)} -n 10 --no-pager -o cat | cut -c1-300`, {signal: signal, timeout: 60000})
            .catch((error: Error): string => error.message)
        throw new StepException('E_NOT_READY', 'the node was not ready after {minutes} minutes: {reason}\nThe end of the log of k3s:\n{log}', {
            minutes: Math.round(this.installTimeout / 60000),
            reason: reason,
            log: this.secrets.redact(log)
        })
    }

    /**
     * Make a node write everything to its disk, and record that it is installed: from then on it is left as it is, whatever
     * the version of k3s. Upgrading is another matter
     * @param name
     * @param signal
     */
    public async complete(name: string, signal: AbortSignal): Promise<void> {
        const {role} = this.registry.get(name)
        if (role === 'server') await this.step('E_INSTALL', 'writing the configuration', (): Promise<string> => this.nodeAccess.runAsRoot(name, forgetJoin(), {signal: signal, timeout: 60000}), signal)
        await this.step('E_DISK', 'writing its disk', (): Promise<string> => this.nodeAccess.run(name, 'sync', {signal: signal, timeout: 120000}), signal)
        if (role === 'server') {
            const output: string = await this.nodeAccess.run(name, 'sudo k3s --version', {signal: signal, timeout: 60000})
            await this.releases.recordVersion(installedVersion(output) ?? this.spec.k3sVersion)
        }
        await this.registry.recordInstallation(name, 'complete')
        this.log.info('%s: k3s installed as %s', name, role)
    }

    /**
     * What an error means to someone who does not know the commands
     */
    protected textOf(error: Error): string {
        return error instanceof CommandFailedException && error.reason ? error.reason : error.message
    }

    protected service({role}: NodeRecord): string {
        return SERVICES[role]
    }

    /**
     * Say which step an error belongs to
     */
    protected async step<T>(code: string, what: string, work: () => Promise<T>, signal: AbortSignal): Promise<T> {
        try {
            return await work()
        } catch (error) {
            signal.throwIfAborted()
            throw new StepException(code, `${what} failed: {reason}`, {reason: this.secrets.redact(this.textOf(error as Error))})
        }
    }
}
