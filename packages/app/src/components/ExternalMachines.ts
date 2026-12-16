import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {createHash} from 'node:crypto'
import {createReadStream, existsSync} from 'node:fs'
import {mkdir, readFile, rm, stat, writeFile} from 'node:fs/promises'
import {setTimeout as sleep} from 'node:timers/promises'
import {MACHINE_NAME, type Finding, type MachineCredentials, type MachineIntroduction, type MachineOrder, type NodeRole, type Operation, type Plan, type Reason, type StepCode} from 'shared'
import {CHECK_NAMESPACE} from 'shared/health'
import {tagOf} from 'shared/tailnet'
import ssh2 from 'ssh2'
import {PlanChangedException, RefusedException} from '../exceptions/RefusedException.js'
import {StepException} from '../exceptions/StepException.js'
import {writeDurably} from '../lib/durableFile.js'
import {accountScript, architectureOf, checkScript, CONTROL_AUTHORITY, EXTERNAL_DIRECTORY, externalConfiguration, factsOf, joinCommand, K3S_AFTER_TAILSCALE, type MachineFacts, machineFindings, rootPrefix, TAILSCALED_DEFAULTS, tailscaledUnit, tokenIdOf, waitOnlineUnit, writeManifest} from '../lib/external.js'
import type {Headscale, Member} from '../lib/headscale.js'
import {CONFIGURATION, leaveRole, serverLines, SERVICES} from '../lib/k3s.js'
import {type KubernetesAccess, NODES, passwordOf} from '../lib/kubernetes.js'
import {type ExternalNode, isExternal, type NodeRecord} from '../lib/nodes.js'
import type {StepContext} from '../lib/operations.js'
import {finish} from '../lib/plan.js'
import {statusOf} from '../lib/tailnet.js'
import type {ClusterNodes} from './ClusterNodes.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {K3sRelease, K3sReleases} from './K3sReleases.js'
import type {Kubeconfig} from './Kubeconfig.js'
import type {NodeAccess, OnceSession} from './NodeAccess.js'
import type {NodeRegistry} from './NodeRegistry.js'
import type {Operations} from './Operations.js'
import {IMAGES, INSTALL_LOG, INSTALLER, type Provisioner} from './Provisioner.js'
import type {Secrets} from './Secrets.js'
import type {Tailnet} from './Tailnet.js'
import type {TailnetRouter} from './TailnetRouter.js'

/**
 * The steps of adding a machine. Nothing is changed on it before access
 */
/**
 * What adds a machine
 * @param founds whether it makes the cluster: every other one waits for a server to join, and tries the way of its pods to it
 */
export function joinSteps(founds: boolean): StepCode[] {
    return founds ? ['k3sFiles', 'access', 'copy', 'tailnet', 'install', 'waitReady', 'sync']
        : ['k3sFiles', 'access', 'copy', 'waitServer', 'tailnet', 'install', 'waitReady', 'podTest', 'sync']
}

/**
 * The one-time key of the network on the machine, while tailscale reads it
 */
const KEY_FILE: string = `${EXTERNAL_DIRECTORY}/tailnet.key`

/**
 * What the person gave, with what it allows: in the memory of this process only, until the account of k3nest is made
 */
interface Credentials extends MachineCredentials {
    root: ReturnType<typeof rootPrefix>
}

/**
 * Machines of somebody that join the cluster from outside, through the network of the external nodes: checked, given an
 * account of k3nest, joined to the network, installed and tested. A password or a key that the person
 * gives is used once, for the account, and kept in no file, no log and no operation
 */
export class ExternalMachines extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('registry')
    protected readonly registry: NodeRegistry

    @Inject('secrets')
    protected readonly secrets: Secrets

    @Inject('nodeAccess')
    protected readonly nodeAccess: NodeAccess

    @Inject('provisioner')
    protected readonly provisioner: Provisioner

    @Inject('k3sReleases')
    protected readonly releases: K3sReleases

    @Inject('kubernetes')
    protected readonly kubernetes: KubernetesAccess

    @Inject('kubeconfig')
    protected readonly kubeconfig: Pick<Kubeconfig, 'export'>

    @Inject('clusterNodes')
    protected readonly clusterNodes: ClusterNodes

    @Inject('operations')
    protected readonly operations: Operations

    @Inject('tailnet')
    protected readonly tailnet: Tailnet

    @Inject('tailnetRouter')
    protected readonly router: TailnetRouter

    /**
     * Where the files of Tailscale of each architecture are: <architecture>/tailscale, tailscaled and systemd/
     */
    @Configurable(DTO.String())
    protected readonly tailscaleFiles: string = '/opt/tailscale'

    /**
     * How long the pods of the test may take, in milliseconds
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly testTimeout: number = 5 * 60000

    readonly #credentials: Map<string, Credentials> = new Map()

    /**
     * The join token of each machine being added, deleted once it is ready
     */
    readonly #tokens: Map<string, string> = new Map()

    protected async init(): Promise<void> {
        const step = (work: (context: StepContext) => Promise<void>) => (context: StepContext): Promise<void> => work(context)
        this.operations.define('node.join', {
            steps: {
                k3sFiles: step(async ({node, signal, progress}: StepContext): Promise<void> => {
                    await this.releases.ensure(await this.releases.version(), this.registry.get(node).architecture, signal, (done: number, total?: number): void => progress(done, total))
                }),
                access: step((context: StepContext): Promise<void> => this.makeAccount(context)),
                copy: step((context: StepContext): Promise<void> => this.copy(context)),
                waitServer: step((context: StepContext): Promise<void> => this.waitForServer(context)),
                tailnet: step((context: StepContext): Promise<void> => this.joinTailnet(context)),
                install: step((context: StepContext): Promise<void> => this.install(context)),
                waitReady: step((context: StepContext): Promise<void> => this.waitReady(context)),
                podTest: step((context: StepContext): Promise<void> => this.testPods(context)),
                sync: step(async ({node, signal}: StepContext): Promise<void> => {
                    await this.provisioner.complete(node, signal)
                    await this.clusterNodes.refresh(signal)
                })
            },
            undo: (context: StepContext): Promise<void> => this.giveUp(context),
            //Reported, never repaired: the machine is not ours
            onFailure: async ({node}: StepContext, reason: Reason): Promise<'end'> => {
                this.#credentials.delete(node)
                await this.registry.recordInstallation(node, 'pending', reason)
                this.log.error('%s could not be added: %s', node, reason.raw ?? reason.code)
                return 'end'
            },
            //The password is gone with the process that had it
            onRestart: async ({operation}): Promise<'end'> => {
                await this.registry.recordInstallation(operation.node!, 'pending', {code: 'E_INTERRUPTED', raw: 'adding the machine was interrupted'})
                return 'end'
            }
        })
    }

    // -------------------------------------------------------------------------------------------------- before

    /**
     * The host key of a machine, before anything is sent to it
     */
    public async introduce(host: string, port: number, signal: AbortSignal): Promise<MachineIntroduction> {
        const {algorithm, key, fingerprint} = await this.nodeAccess.introduce(host, port, signal)
        return {host: host, port: port, algorithm: algorithm, key: key, fingerprint: fingerprint}
    }

    /**
     * What adding a machine would do: it is entered with what the person gave, read, and left as it was
     * @param order
     * @param signal
     */
    public async plan(order: MachineOrder, signal: AbortSignal): Promise<Plan> {
        return (await this.look(order, signal)).plan
    }

    /**
     * What adding a machine would do, and how it is ordered then
     * @param order
     * @param signal
     * @param planned whether the same set of changes makes the first server
     */
    public async prepare(order: MachineOrder, signal: AbortSignal, planned: boolean): Promise<{ plan: Plan, start: (by: Operation['by'], after: string[]) => Promise<Operation> }> {
        const {plan, facts} = await this.look(order, signal, planned)
        return {plan: plan, start: (by: Operation['by'], after: string[]): Promise<Operation> => this.enlist(order, plan, facts, by, after)}
    }

    /**
     * Put a machine in the list and order its installation
     */
    protected async enlist(order: MachineOrder, {steps}: Plan, facts: MachineFacts, by: Operation['by'], after: string[]): Promise<Operation> {
        const os: string = facts.os_name?.[0] || facts.os?.[0] || ''
        await mkdir(this.spec.nodeDirectory(order.name), {recursive: true, mode: 0o700})
        //The key that was confirmed, and no other, from now on
        await writeDurably(`${this.spec.nodeDirectory(order.name)}/ssh_host_key`, `${order.hostKey}\n`)
        await this.registry.addExternal({
            name: order.name,
            role: order.role,
            architecture: architectureOf(facts.arch?.[0] ?? '')!,
            external: {host: order.host, port: order.port, machineId: facts.machine_id?.[0] ?? '', os: os}
        }, by)
        this.#credentials.set(order.name, {
            user: order.user,
            ...order.password === undefined ? {} : {password: order.password},
            ...order.privateKey === undefined ? {} : {privateKey: order.privateKey},
            ...order.passphrase === undefined ? {} : {passphrase: order.passphrase},
            root: rootPrefix(facts)
        })
        this.log.warn('%s (%s:%d) is being added as an external node, as ordered', order.name, order.host, order.port)
        //Nothing of what the person gave goes into the operation: it is written to the disk
        return this.operations.start({kind: 'node.join', node: order.name, by: by, steps: steps, after: after, ...steps.includes('waitServer') ? {lane: 'install' as const} : {}})
    }

    protected async look(order: MachineOrder, signal: AbortSignal, planned: boolean = false): Promise<{ plan: Plan, facts: MachineFacts }> {
        const findings: Finding[] = []
        const blocker = (code: string, group: Finding['group'], params?: Record<string, string | number>): void => void findings.push({code: code, level: 'blocker', group: group, ...params ? {params: params} : {}})
        if (!this.tailnet.view().ready) blocker('TAILNET_NOT_READY', 'network')
        const founds: boolean = !this.registry.server && !planned && order.role === 'server'
        if (founds) findings.push({code: 'FIRST_SERVER', level: 'ok', group: 'cluster'})
        else if (!this.registry.server && !planned) blocker('NO_SERVER', 'cluster')
        await this.clusterNodes.refresh(signal).catch((): void => undefined)
        if (!MACHINE_NAME.test(order.name)) blocker('NAME_INVALID', 'name', {name: order.name})
        else if (this.registry.find(order.name) || this.clusterNodes.names?.has(order.name)) blocker('NAME_TAKEN', 'name', {name: order.name})
        else findings.push({code: 'MACHINE_NAME', level: 'ok', group: 'name', params: {name: order.name}})
        const session: OnceSession = await this.nodeAccess.visit({
            host: order.host,
            port: order.port,
            hostKey: order.hostKey,
            username: order.user,
            ...order.password === undefined ? {} : {password: order.password},
            ...order.privateKey === undefined ? {} : {privateKey: order.privateKey},
            ...order.passphrase === undefined ? {} : {passphrase: order.passphrase}
        }, signal)
        let facts: MachineFacts
        try {
            facts = factsOf(await session.run('sh -s', {input: checkScript(), timeout: 60000}))
            if (rootPrefix(facts) === 'sudo with password') {
                if (order.password === undefined) blocker('MACHINE_SUDO_PASSWORD', 'machine', {user: order.user})
                else if (!await session.run("sudo -k -S -p '' true", {input: `${order.password}\n`, timeout: 30000}).then((): boolean => true, (): boolean => false)) blocker('MACHINE_SUDO_REFUSED', 'machine', {user: order.user})
            }
        } finally {
            session.close()
        }
        const machines: Map<string, string> = new Map(this.registry.externals.map(({name, external}: ExternalNode): [string, string] => [external.machineId, name]))
        findings.push(...machineFindings(facts, {
            ranges: [
                {range: `${this.spec.netPrefix}.0/24`, what: 'bridge'},
                {range: this.spec.podRange, what: 'pods'},
                {range: this.spec.serviceRange, what: 'services'},
                {range: '100.64.0.0/10', what: 'tailnet'}
            ],
            role: order.role,
            now: Math.round(Date.now() / 1000),
            machines: machines
        }))
        const architecture = architectureOf(facts.arch?.[0] ?? '')
        if (architecture) {
            const version: string = await this.releases.version()
            findings.push({code: this.releases.has(version, architecture) ? 'FILES_CACHED_EXTERNAL' : 'FILES_TO_DOWNLOAD_EXTERNAL', level: 'note', group: 'host', params: {version: version, architecture: architecture}})
            if (!existsSync(`${this.tailscaleFiles}/${architecture}/tailscaled`)) blocker('TAILSCALE_FILES_MISSING', 'host', {architecture: architecture})
        }
        findings.push({code: 'MACHINE_TRUST', level: 'warning', group: 'machine'})
        return {plan: finish('node.join', `${order.name} ${order.role} ${order.host}:${order.port} ${order.hostKey}`, findings, joinSteps(founds)), facts: facts}
    }

    // ---------------------------------------------------------------------------------------------------- steps

    protected node(name: string): ExternalNode {
        const node: NodeRecord = this.registry.get(name)
        if (!isExternal(node)) throw new RefusedException('{name} is not an external machine', {name: name})
        return node
    }

    /**
     * The account of k3nest, with a key made for this machine, entered once with what the person gave. Then a second
     * connection with that key: only once it works is the password forgotten
     */
    protected async makeAccount({node: name, signal}: StepContext): Promise<void> {
        const credentials: Credentials | undefined = this.#credentials.get(name)
        if (!credentials) throw new StepException('E_CREDENTIALS_GONE', 'the password or key for {node} is not known any more: k3nest keeps it only until the account is made. Remove the machine, then add it again', {node: name})
        const node: ExternalNode = this.node(name)
        const directory: string = this.spec.nodeDirectory(name)
        const hostKey: string = (await readFile(`${directory}/ssh_host_key`, 'utf8')).trim()
        const session: OnceSession = await this.nodeAccess.visit({
            host: node.external.host,
            port: node.external.port,
            hostKey: hostKey,
            username: credentials.user,
            ...credentials.password === undefined ? {} : {password: credentials.password},
            ...credentials.privateKey === undefined ? {} : {privateKey: credentials.privateKey},
            ...credentials.passphrase === undefined ? {} : {passphrase: credentials.passphrase}
        }, signal)
        //Once the machine let us in: the key says, also later, that something may be on it
        const pair = ssh2.utils.generateKeyPairSync('ed25519', {comment: `k3nest ${name}`})
        await writeDurably(`${directory}/ssh_key`, pair.private)
        await writeFile(`${directory}/ssh_key.pub`, `${pair.public}\n`)
        try {
            const script: string = accountScript(pair.public, node.role)
            if (credentials.root === 'root') await session.run('sh -s', {input: script, timeout: 60000})
            else if (credentials.root === 'sudo') await session.run('sudo -n sh -s', {input: script, timeout: 60000})
            else await session.run("sudo -k -S -p '' sh -s", {input: `${credentials.password}\n${script}`, timeout: 60000})
        } catch (error) {
            throw new StepException('E_SETUP', 'the account of k3nest could not be made on {node}: {reason}', {node: name, reason: (error as { reason?: string }).reason ?? (error as Error).message})
        } finally {
            session.close()
        }
        await this.nodeAccess.run(name, 'sudo -n true', {signal: signal, timeout: 60000}).catch((error: Error): never => {
            throw new StepException('E_KEY_REFUSED', 'the new key of k3nest is not accepted by {node}: the SSH server may let only some users in (AllowUsers): {reason}', {node: name, reason: error.message})
        })
        this.#credentials.delete(name)
        this.log.info('%s: the account of k3nest is made, and entered with its own key', name)
    }

    /**
     * k3s and Tailscale, from the container: the machine downloads nothing
     */
    protected async copy({node: name, signal, progress}: StepContext): Promise<void> {
        const node: ExternalNode = this.node(name)
        const release: K3sRelease = await this.releases.ensure(await this.releases.version(), node.architecture, signal)
        const files: string = `${this.tailscaleFiles}/${node.architecture}`
        const tailscale: [string, string][] = [[`${files}/tailscale`, '/usr/local/bin/tailscale'], [`${files}/tailscaled`, '/usr/local/sbin/tailscaled']]
        const sizes: number[] = await Promise.all(tailscale.map(async ([file]): Promise<number> => (await stat(file)).size))
        let tailscaleDone: number = 0
        const tailscaleTotal: number = sizes.reduce((sum: number, size: number): number => sum + size, 0)
        await this.provisioner.copy(name, release, signal, (done: number, total: number): void => progress(done, total + tailscaleTotal))
        const k3sTotal: number = (await Promise.all([release.binary, release.images, release.installer].map(async ({file}): Promise<number> => (await stat(file)).size))).reduce((sum: number, size: number): number => sum + size, 0)
        for (const [position, [file, target]] of tailscale.entries()) {
            await this.provisioner.send(name, {file: file, checksum: await sha256Of(file)}, target, '755', signal, (done: number): void => progress(k3sTotal + tailscaleDone + done, k3sTotal + tailscaleTotal))
            tailscaleDone += sizes[position]
        }
    }

    /**
     * tailscaled as a service of the machine, joined with a key for this machine and this hour, with the tag of the cluster.
     * Then the container lets it pass, and it has to reach the server
     */
    protected async joinTailnet({node: name, signal}: StepContext): Promise<void> {
        const node: ExternalNode = this.node(name)
        const settings = this.tailnet.settings
        if (!settings || !this.tailnet.view().ready) throw new StepException('E_TAILNET_UNSET', 'the network of the external nodes is not ready')
        const units: string = `${this.tailscaleFiles}/${node.architecture}/systemd`
        const files: [string, string][] = [
            [tailscaledUnit(await readFile(`${units}/tailscaled.service`, 'utf8')), '/etc/systemd/system/tailscaled.service'],
            [waitOnlineUnit(await readFile(`${units}/tailscale-wait-online.service`, 'utf8')), '/etc/systemd/system/tailscale-wait-online.service'],
            [await readFile(`${units}/tailscale-online.target`, 'utf8'), '/etc/systemd/system/tailscale-online.target'],
            ...settings.authority ? [[settings.authority, CONTROL_AUTHORITY] as [string, string]] : [],
            [`${TAILSCALED_DEFAULTS}${settings.authority ? `SSL_CERT_FILE=${CONTROL_AUTHORITY}\n` : ''}`, '/etc/default/tailscaled']
        ]
        for (const [content, target] of files) await this.nodeAccess.runAsRoot(name, [`cat > ${target}.part`, `mv ${target}.part ${target}`], {input: content, signal: signal, timeout: 60000})
        await this.nodeAccess.runAsRoot(name, ['systemctl daemon-reload', 'systemctl enable --now tailscaled.service', 'for i in $(seq 1 30); do tailscale status --json >/dev/null 2>&1 && break; sleep 1; done'], {signal: signal, timeout: 90000})
        const server: Headscale = await this.tailnet.server()
        const key: string = await server.oneTimeKey(tagOf(settings.name), signal)
        await this.nodeAccess.runAsRoot(name, [
            'umask 077',
            `cat > ${KEY_FILE}`,
            ...joinCommand(settings.url, KEY_FILE, name),
            `rm -f ${KEY_FILE}`
        ], {input: `${key}\n`, signal: signal, timeout: 120000}).catch((error: Error): never => {
            throw new StepException('E_TAILNET_JOIN', '{node} could not join the network: {reason}', {node: name, reason: (error as { reason?: string }).reason ?? error.message})
        })
        const status = statusOf(await this.nodeAccess.runAsRoot(name, ['tailscale status --json'], {signal: signal, timeout: 60000}))
        const address: string | undefined = status.addresses.find((one: string): boolean => /^\d+\.\d+\.\d+\.\d+$/.test(one))
        if (status.state !== 'Running' || !address) throw new StepException('E_TAILNET_JOIN', '{node} is not in the network: tailscale is {state}', {node: name, state: status.state || 'without a state'})
        await this.registry.recordTailnet(name, {address: address, nodeKey: status.nodeKey})
        await this.router.admit()
        //Over the network, as it will when it joins: the API of a server. The one that makes the cluster has none to reach
        const join: string | undefined = this.registry.joinAddress(name)
        if (join) {
            const answer: string = await this.nodeAccess.runAsRoot(name, [
                `if command -v curl >/dev/null 2>&1; then curl -sk --max-time 15 https://${join}:6443/ping; else timeout 15 bash -c "</dev/tcp/${join}/6443" && echo pong; fi`
            ], {signal: signal, timeout: 60000}).catch((error: Error): string => error.message)
            if (!answer.includes('pong')) throw new StepException('E_TAILNET_NO_WAY', '{node} is in the network ({address}) but does not reach the server at {server}:6443: {reason}', {node: name, address: address, server: join, reason: answer.slice(0, 300)})
        }
        this.log.info('%s is in the network as %s', name, address)
    }

    /**
     * Wait until there is a server to join, unless this machine is to make the cluster after all
     */
    protected async waitForServer({node: name, signal, waiting}: StepContext): Promise<void> {
        for (; ; await sleep(3000, undefined, {signal: signal})) {
            if (this.registry.founds(name) || this.registry.joinAddress(name) && await this.kubernetes.isReady(signal)) return waiting()
            const {server} = this.registry
            if (server?.failure) waiting({code: 'WAIT_SERVER', params: {node: server.name}, raw: `${server.name}, the server, is not installed`})
            else waiting()
        }
    }

    /**
     * What an agent joins with: a token of its own for one hour. The token of the agents would let it come back for ever
     */
    protected async joinToken(name: string, signal: AbortSignal): Promise<string> {
        const created: string = await this.nodeAccess.runAsRoot(this.registry.main.name, [`k3s token create --ttl 1h --description k3nest-${name}`], {signal: signal, timeout: 60000})
        const token: string = created.trim().split('\n').at(-1) ?? ''
        const id: string | undefined = tokenIdOf(token)
        if (!id) throw new StepException('E_INSTALL', 'k3s made no join token for {node}', {node: name})
        this.#tokens.set(name, id)
        return token
    }

    /**
     * k3s in the role the person gave. A server has the tokens of the cluster, as every server has
     */
    protected async install({node: name, signal}: StepContext): Promise<void> {
        const {role, external} = this.node(name)
        const join: string | undefined = this.registry.joinAddress(name)
        if (!join && !this.registry.founds(name)) throw new StepException('E_INSTALL', 'there is no server for {node} to join', {node: name})
        //The server remembers the password of each node, and refuses another machine by the same name
        if (join) for (const former of [`${NODES}/${name}`, passwordOf(name)]) await this.kubernetes.delete(former, signal)
        await this.setUp(name, role, join, external.tailnet!.address, signal)
    }

    /**
     * Give an installed machine the other role, where it is. One that becomes an agent has left etcd before
     * @param name
     * @param role
     * @param signal
     */
    public async switchRole(name: string, role: NodeRole, signal: AbortSignal): Promise<void> {
        const {external} = this.node(name)
        const join: string | undefined = this.registry.joinAddress(name)
        if (!join) throw new StepException('E_INSTALL', 'there is no server for {node} to join', {node: name})
        await this.nodeAccess.runAsRoot(name, [...leaveRole(role), writeManifest(role)], {signal: signal, timeout: 180000})
        await this.setUp(name, role, join, external.tailnet!.address, signal)
    }

    /**
     * Write the configuration of k3s, and start it in a role
     */
    protected async setUp(name: string, role: NodeRole, join: string | undefined, address: string, signal: AbortSignal): Promise<void> {
        const service: string = SERVICES[role]
        const lines: string[] = role === 'server' ? serverLines(this.spec, name, join, await this.secrets.tokens()) : [`token: "${await this.joinToken(name, signal)}"`]
        await this.nodeAccess.runAsRoot(name, ['mkdir -p /etc/rancher/k3s', 'umask 077', `cat > ${CONFIGURATION}.part`, `mv ${CONFIGURATION}.part ${CONFIGURATION}`], {
            input: externalConfiguration({join: join, lines: lines, name: name, address: address, url: this.tailnet.settings!.url}),
            signal: signal,
            timeout: 60000
        })
        await this.nodeAccess.runAsRoot(name, [`mkdir -p /etc/systemd/system/${service}.service.d`, `cat > /etc/systemd/system/${service}.service.d/k3nest.conf`], {input: K3S_AFTER_TAILSCALE, signal: signal, timeout: 60000})
        await this.nodeAccess.runAsRoot(name, [
            `touch ${IMAGES}/.cache.json`,
            `export INSTALL_K3S_SKIP_DOWNLOAD=true INSTALL_K3S_SKIP_START=true INSTALL_K3S_EXEC=${role}`,
            `${INSTALLER} > ${INSTALL_LOG} 2>&1 || { tail -n 5 ${INSTALL_LOG} >&2; exit 1; }`,
            'systemctl daemon-reload',
            `systemctl start --no-block ${service}`
        ], {signal: signal, timeout: 180000}).catch((error: Error): never => {
            throw new StepException('E_INSTALL', 'installing k3s on {node} failed: {reason}', {node: name, reason: (error as { reason?: string }).reason ?? error.message})
        })
    }

    /**
     * Ready, and the range of its pods let through by the control server: only then do pods reach it. Its join token goes
     */
    protected async waitReady({node: name, signal}: StepContext): Promise<void> {
        await this.provisioner.waitUntilReady(name, signal)
        //The one that makes the cluster: without this k3nest could not ask Kubernetes for the range of its pods, and wait for ever
        if (!this.registry.joinAddress(name)) await this.kubeconfig.export(signal)
        const nodeKey: string = this.node(name).external.tailnet?.nodeKey ?? ''
        for (const deadline: number = Date.now() + 5 * 60000; ; await sleep(3000, undefined, {signal: signal})) {
            await this.clusterNodes.refresh(signal)
            const pods: string | undefined = this.clusterNodes.ranges.get(name)?.pods
            this.router.sync()
            if (pods && await this.router.isApproved(nodeKey, pods, signal)) break
            if (Date.now() > deadline) throw new StepException('E_ROUTE_NOT_APPROVED', 'the network has {node}, but does not carry its pods: the range {pods} was not let through', {node: name, pods: pods ?? '?'})
        }
        await this.router.admit()
        await this.dropToken(name, signal)
    }

    /**
     * The join token of a machine goes once it has joined
     * @param name
     * @param signal
     */
    public async dropToken(name: string, signal: AbortSignal): Promise<void> {
        const id: string | undefined = this.#tokens.get(name)
        if (!id) return
        await this.nodeAccess.runAsRoot(this.registry.main.name, [`k3s token delete ${id}`], {signal: signal, timeout: 60000}).catch((error: Error): void => this.log.warn('The join token of %s could not be deleted, it ends within the hour: %s', name, error.message))
        this.#tokens.delete(name)
    }

    /**
     * Ready says nothing of the pods: one on the new node and one on the server reach each other, both ways, through their
     * Services, with a megabyte that finds what a ping does not. The image is one k3s brings, so nothing is pulled
     */
    protected async testPods({node: name, signal}: StepContext): Promise<void> {
        const server: string = this.registry.main.name
        //The one that makes the cluster has no other to talk to
        if (server === name) return
        const image: string = (await this.nodeAccess.runAsRoot(server, ['k3s ctr -n k8s.io images ls -q | grep -m1 mirrored-library-busybox || true'], {signal: signal, timeout: 60000})).trim()
        if (!image) throw new StepException('E_PODS_APART', 'there is no busybox image on {server} for the test', {server: server})
        const namespace: string = `${CHECK_NAMESPACE}${name}`.slice(0, 63).replace(/-+$/, '')
        const kubectl = (lines: string[], input?: string): Promise<string> => this.nodeAccess.runAsRoot(server, lines, {...input === undefined ? {} : {input: input}, signal: signal, timeout: this.testTimeout})
        try {
            await kubectl(['k3s kubectl apply -f -'], podTest(namespace, image, {there: name, here: server}))
            await kubectl([`k3s kubectl -n ${namespace} wait --for=condition=Ready pod/web-here pod/web-there --timeout=${Math.round(this.testTimeout / 1000)}s`])
            await kubectl(['k3s kubectl apply -f -'], podTestJobs(namespace, image, {there: name, here: server}))
            const waited: string = await kubectl([`k3s kubectl -n ${namespace} wait --for=condition=complete job/from-here job/from-there --timeout=${Math.round(this.testTimeout / 1000)}s || true`, `k3s kubectl -n ${namespace} get jobs -o jsonpath="{range .items[*]}{.metadata.name}={.status.succeeded} {end}"`])
            const failed: string[] = ['from-here', 'from-there'].filter((job: string): boolean => !waited.includes(`${job}=1`))
            if (failed.length) throw new StepException('E_PODS_APART', '{node} is ready, but pods do not reach each other: {directions}', {node: name, directions: failed.map((job: string): string => job === 'from-here' ? `${server} to ${name}` : `${name} to ${server}`).join(', ')})
            this.log.info('%s: pods reach each other both ways', name)
        } finally {
            await this.dropNamespace(namespace)
        }
    }

    /**
     * The namespace of the test goes, also when the API does not answer for a while (seen under TCG, 2026-12-15)
     */
    protected async dropNamespace(namespace: string): Promise<void> {
        const server: string = this.registry.main.name
        for (let attempt: number = 1; ; attempt++) {
            const gone: boolean = await this.nodeAccess.runAsRoot(server, [`k3s kubectl delete namespace ${namespace} --wait=false --ignore-not-found --request-timeout=20s`], {timeout: 60000})
                .then((): boolean => true, (): boolean => false)
            if (gone) return
            if (attempt >= 6) return void this.log.warn('The namespace %s of the test could not be deleted: delete it', namespace)
            await sleep(10000)
        }
    }

    /**
     * Stop adding a machine. One that nothing was done to is taken off the list; any other stays there as not installed, for a
     * person to remove: what was put on it is still there
     */
    protected async giveUp({node: name}: StepContext): Promise<void> {
        this.#credentials.delete(name)
        const directory: string = this.spec.nodeDirectory(name)
        if (existsSync(`${directory}/ssh_key`)) return this.registry.recordInstallation(name, 'pending', {code: 'E_CANCELLED', raw: 'adding it was cancelled'})
        await this.registry.forget(name)
        await rm(directory, {recursive: true, force: true})
    }

    // ---------------------------------------------------------------------------------------------------- leaving

    /**
     * Out of the network: the container lets it pass no more, and the control server forgets it. The machine itself is not
     * touched: a node is removed once it is registered nowhere (the user's decision, 2026-12-15)
     */
    public async leaveTailnet({node: name, signal, log}: StepContext): Promise<void> {
        const nodeKey: string | undefined = this.node(name).external.tailnet?.nodeKey
        await this.registry.recordTailnet(name, undefined)
        await this.router.admit()
        if (!nodeKey || !this.tailnet.settings) return
        try {
            const server: Headscale = await this.tailnet.server()
            const member: Member | undefined = await server.memberWithKey(nodeKey, signal)
            if (member) await server.remove(member.id, signal)
        } catch (error) {
            signal.throwIfAborted()
            //It passes no more: a control server that does not answer keeps nobody from removing the node
            log(`the control server still knows it: ${(error as Error).message}`)
            this.log.warn('%s is removed, but the control server still knows it: %s', name, (error as Error).message)
        }
    }
}

async function sha256Of(file: string): Promise<string> {
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
    return hash.digest('hex')
}

/**
 * Two small web servers, one on each side, each with a megabyte to fetch, and a Service for each
 */
export function podTest(namespace: string, image: string, nodes: { there: string, here: string }): string {
    const web = (name: string, node: string): string => `---
apiVersion: v1
kind: Pod
metadata: {name: ${name}, namespace: ${namespace}, labels: {app: ${name}}}
spec:
  nodeName: ${node}
  tolerations: [{operator: Exists}]
  containers:
    - name: web
      image: ${image}
      imagePullPolicy: IfNotPresent
      command: [sh, -c, 'mkdir -p /www && dd if=/dev/zero of=/www/big bs=1024 count=1024 2>/dev/null && echo ok > /www/index.html && exec httpd -f -p 8080 -h /www']
      readinessProbe: {httpGet: {path: /, port: 8080}, periodSeconds: 2}
---
apiVersion: v1
kind: Service
metadata: {name: ${name}, namespace: ${namespace}}
spec: {selector: {app: ${name}}, ports: [{port: 8080}]}
`
    return `apiVersion: v1
kind: Namespace
metadata: {name: ${namespace}, labels: {k3nest.dev/check: "true"}}
${web('web-here', nodes.here)}${web('web-there', nodes.there)}`
}

/**
 * From each side to the other, through the name of the Service
 */
export function podTestJobs(namespace: string, image: string, nodes: { there: string, here: string }): string {
    const job = (name: string, node: string, target: string): string => `---
apiVersion: batch/v1
kind: Job
metadata: {name: ${name}, namespace: ${namespace}}
spec:
  backoffLimit: 4
  activeDeadlineSeconds: 240
  template:
    spec:
      nodeName: ${node}
      tolerations: [{operator: Exists}]
      restartPolicy: Never
      containers:
        - name: fetch
          image: ${image}
          imagePullPolicy: IfNotPresent
          command: [sh, -c, 'test "$(wget -qO- -T 20 http://${target}:8080/big | wc -c)" = 1048576']
`
    return `${job('from-here', nodes.here, 'web-there')}${job('from-there', nodes.there, 'web-here')}`
}
