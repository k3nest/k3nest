import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {createHash, randomBytes} from 'node:crypto'
import {lookup} from 'node:dns/promises'
import {createReadStream, existsSync} from 'node:fs'
import {isIPv4} from 'node:net'
import {stat} from 'node:fs/promises'
import type {Finding, Operation, Plan} from 'shared'
import type {HeadscaleOrder} from 'shared/tailnet'
import {NotNowException, PlanChangedException, RefusedException} from '../exceptions/RefusedException.js'
import {StepException} from '../exceptions/StepException.js'
import {type CertifiedKey, createAuthority, createServerCertificate} from '../lib/certificates.js'
import {architectureOf, factsOf, type MachineFacts, rootPrefix} from '../lib/external.js'
import {asRootOnce, finishScript, headscaleConfiguration, hostCheckScript, hostFindings, installScript, removeScript} from '../lib/headscaleHost.js'
import type {ExternalNode} from '../lib/nodes.js'
import {isOpen, type StepContext} from '../lib/operations.js'
import {finish} from '../lib/plan.js'
import type {Confirmation} from './NodeLifecycle.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {NodeAccess, OnceSession} from './NodeAccess.js'
import type {NodeRegistry} from './NodeRegistry.js'
import type {Operations} from './Operations.js'
import {KEY_LASTS, type Tailnet} from './Tailnet.js'

/**
 * The certificate lasts as long as its authority, nearly: nobody renews it
 */
const DAYS: number = 3640

/**
 * What is installed now, in the memory of this process only
 */
interface Pending {
    order: HeadscaleOrder
    facts: MachineFacts
    program?: string
    made?: { authority: string, key: string }
}

/**
 * Installs headscale on a host of the person, for the network of the external nodes: with a certificate of its own for the public
 * address, so no domain is needed, and with its own relay. The host is no node and stays apart from the cluster. It is entered with
 * what the person gives, which is forgotten once this is over: k3nest does not come back to it, neither to upgrade nor to remove it
 */
export class HeadscaleHost extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('registry')
    protected readonly registry: NodeRegistry

    @Inject('nodeAccess')
    protected readonly nodeAccess: Pick<NodeAccess, 'visit'>

    @Inject('operations')
    protected readonly operations: Operations

    @Inject('tailnet')
    protected readonly tailnet: Tailnet

    /**
     * Where the program is for each architecture
     */
    @Configurable(DTO.String())
    protected readonly files: string = '/opt/headscale'

    #pending: Pending | undefined

    protected async init(): Promise<void> {
        this.operations.define('headscale.install', {
            steps: {
                hostCopy: (context: StepContext): Promise<void> => this.copy(context),
                hostInstall: (context: StepContext): Promise<void> => this.install(context),
                hostJoin: (context: StepContext): Promise<void> => this.join(context)
            },
            undo: (context: StepContext): Promise<void> => this.remove(context),
            //A port that is closed on the way can be opened: then it goes on from there
            onFailure: async (): Promise<'ask' | 'end'> => this.#pending ? 'ask' : 'end',
            //The password is gone with the process that had it. What is on the host is marked as not finished
            onRestart: async (): Promise<'end'> => 'end'
        })
    }

    /**
     * What installing it would do: the host is entered, read and left as it was
     * @param order
     * @param signal
     */
    public async plan(order: HeadscaleOrder, signal: AbortSignal): Promise<Plan> {
        return (await this.look(order, signal)).plan
    }

    /**
     * Install it, as a person ordered after having seen the plan
     * @param order
     * @param confirmation
     * @param signal
     */
    public async order(order: HeadscaleOrder, confirmation: Pick<Confirmation, 'by' | 'plan' | 'vouch'>, signal: AbortSignal): Promise<Operation> {
        const {plan, facts} = await this.look(order, signal)
        if (plan.hash !== confirmation.plan) throw new PlanChangedException('The situation has changed since the plan was made: look at it again')
        const blockers: string[] = plan.findings.filter(({level}: Finding): boolean => level === 'blocker').map(({code}: Finding): string => code)
        if (blockers.length) throw new RefusedException('headscale cannot be installed there: {problems}', {problems: blockers.join(', ')})
        if (this.operations.all.some((one: Operation): boolean => one.kind === 'headscale.install' && isOpen(one))) throw new NotNowException('headscale is being installed already')
        confirmation.vouch?.(plan)
        this.#pending = {order: order, facts: facts}
        this.log.warn('headscale is installed on %s, as ordered', order.host)
        //Nothing of what the person gave goes into the operation: it is written to the disk
        return this.operations.start({kind: 'headscale.install', by: confirmation.by, steps: plan.steps, input: {host: order.host}})
    }

    protected async look(order: HeadscaleOrder, signal: AbortSignal): Promise<{ plan: Plan, facts: MachineFacts }> {
        const findings: Finding[] = []
        if (!this.tailnet.view().routing) findings.push({code: 'TAILNET_NO_ROUTER', level: 'blocker', group: 'network'})
        if (this.tailnet.settings) findings.push({code: 'TAILNET_SET', level: 'blocker', group: 'network'})
        const session: OnceSession = await this.enter(order, signal)
        let facts: MachineFacts
        try {
            facts = factsOf(await session.run('sh -s', {input: hostCheckScript(), timeout: 60000}))
            if (rootPrefix(facts) === 'sudo with password') {
                if (order.password === undefined) findings.push({code: 'MACHINE_SUDO_PASSWORD', level: 'blocker', group: 'machine', params: {user: order.user}})
                else if (!await session.run("sudo -k -S -p '' true", {input: `${order.password}\n`, timeout: 30000}).then((): boolean => true, (): boolean => false)) findings.push({code: 'MACHINE_SUDO_REFUSED', level: 'blocker', group: 'machine', params: {user: order.user}})
            }
        } finally {
            session.close()
        }
        findings.push(...hostFindings(facts, new Map(this.registry.externals.map(({name, external}: ExternalNode): [string, string] => [external.machineId, name]))))
        const architecture = architectureOf(facts.arch?.[0] ?? '')
        if (architecture && !existsSync(this.programOf(architecture))) findings.push({code: 'HEADSCALE_MISSING', level: 'blocker', group: 'host', params: {architecture: architecture}})
        return {plan: finish('headscale.install', `${order.host}:${order.port} ${order.hostKey} ${order.name}`, findings, ['hostCopy', 'hostInstall', 'hostJoin']), facts: facts}
    }

    protected programOf(architecture: string): string {
        return `${this.files}/${architecture}/headscale`
    }

    protected enter({host, port, hostKey, user, password, privateKey, passphrase}: HeadscaleOrder, signal: AbortSignal): Promise<OnceSession> {
        return this.nodeAccess.visit({
            host: host,
            port: port,
            hostKey: hostKey,
            username: user,
            ...password === undefined ? {} : {password: password},
            ...privateKey === undefined ? {} : {privateKey: privateKey},
            ...passphrase === undefined ? {} : {passphrase: passphrase}
        }, signal)
    }

    /**
     * Do something on the host, for as long as what the person gave is known
     */
    protected async visiting<T>(signal: AbortSignal, work: (session: OnceSession, pending: Pending, asRoot: (script: string, timeout: number) => Promise<string>) => Promise<T>): Promise<T> {
        const pending: Pending | undefined = this.#pending
        if (!pending) throw new StepException('E_CREDENTIALS_GONE', 'the password or key for the host is not known any more: install it again')
        const session: OnceSession = await this.enter(pending.order, signal)
        try {
            const {command, before} = asRootOnce(pending.facts, pending.order.password)
            return await work(session, pending, (script: string, timeout: number): Promise<string> => session.run(command, {input: `${before}${script}`, timeout: timeout}))
        } finally {
            session.close()
        }
    }

    /**
     * The program, from the container: the host downloads nothing
     */
    protected async copy({signal, progress}: StepContext): Promise<void> {
        await this.visiting(signal, async (session: OnceSession, pending: Pending): Promise<void> => {
            const file: string = this.programOf(architectureOf(pending.facts.arch?.[0] ?? '')!)
            const {size} = await stat(file)
            const place: string = `/tmp/k3nest-headscale-${randomBytes(6).toString('hex')}`
            await session.run(`umask 077 && cat > ${place}`, {input: createReadStream(file), timeout: 60000, progress: (done: number): void => progress(done, size)})
            pending.program = place
        })
    }

    protected async install({signal}: StepContext): Promise<void> {
        await this.visiting(signal, async (session: OnceSession, pending: Pending, asRoot): Promise<void> => {
            const {host} = pending.order
            const address: string = isIPv4(host) ? host : (await lookup(host, {family: 4})).address
            //The authority signs this one certificate, and its key is never written down
            const directory: string = this.spec.runDirectory
            const authority: CertifiedKey = await createAuthority([host], directory)
            const own: CertifiedKey = await createServerCertificate(authority, [host], directory, DAYS)
            const said: string = await asRoot(installScript(pending.program!, await sha256Of(this.programOf(architectureOf(pending.facts.arch?.[0] ?? '')!)), {
                configuration: headscaleConfiguration(host, address),
                certificate: `${own.certificate.toString().trim()}\n${authority.certificate.toString()}`,
                key: own.pem.slice(0, own.pem.indexOf('-----BEGIN CERTIFICATE'))
            }, Math.round(KEY_LASTS / 3600_000)), 180000).catch((error: Error & { reason?: string }): never => {
                throw new StepException('E_HEADSCALE_INSTALL', 'headscale could not be installed: {reason}', {reason: error.reason ?? error.message})
            })
            const key: string | undefined = said.match(/^key=(\S+)$/m)?.[1]
            if (!key) throw new StepException('E_HEADSCALE_INSTALL', 'headscale could not be installed: {reason}', {reason: 'it gave no key of its API'})
            pending.made = {authority: authority.certificate.toString(), key: key}
            await session.run(`rm -f ${pending.program}`, {timeout: 30000}).catch((): void => undefined)
        })
    }

    /**
     * The container is its first member: only then has it worked
     */
    protected async join({signal, log}: StepContext): Promise<void> {
        const {order: {host, name}, made} = this.#pending!
        await this.tailnet.set({url: `https://${host}`, name: name, authority: made!.authority}, made!.key, signal).catch((error: Error): never => {
            signal.throwIfAborted()
            throw new StepException('E_HEADSCALE_AWAY', 'headscale runs on {host}, but is not reached at https://{host}: {reason}', {host: host, reason: error.message})
        })
        await this.tailnet.joined(signal)
        await this.visiting(signal, (_session: OnceSession, _pending: Pending, asRoot): Promise<string> => asRoot(finishScript(), 30000)).catch((error: Error): void => log(`the mark of the installation stays there: ${error.message}`))
        this.#pending = undefined
        this.log.info('headscale runs on %s, and the container has joined', host)
    }

    /**
     * Take what was not finished away again
     */
    protected async remove({signal}: StepContext): Promise<void> {
        if (this.tailnet.settings) await this.tailnet.forget()
        await this.visiting(signal, (_session: OnceSession, {program}: Pending, asRoot): Promise<string> => asRoot(`${program ? `rm -f ${program}\n` : ''}${removeScript()}`, 60000))
        this.#pending = undefined
    }
}

async function sha256Of(file: string): Promise<string> {
    const hash = createHash('sha256')
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer)
    return hash.digest('hex')
}
