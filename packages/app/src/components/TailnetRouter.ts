import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {type ChildProcess, spawn} from 'node:child_process'
import {closeSync, openSync} from 'node:fs'
import {rm, writeFile} from 'node:fs/promises'
import {setTimeout as sleep} from 'node:timers/promises'
import {routerOf, tagOf, type TailnetSettings} from 'shared/tailnet'
import {OfficialRelaysException, TailnetJoinException} from '../exceptions/RefusedException.js'
import type {Headscale, Member} from '../lib/headscale.js'
import {run} from '../lib/process.js'
import {advertisedOf, ipv4Of, type MemberStatus, type Passage, type Relay, relaysOf, routesOf, setArguments, SETTLED, statusOf, TAILNET_PORT, tailscaledArguments, upArguments} from '../lib/tailnet.js'
import type {ClusterNodes} from './ClusterNodes.js'
import type {ExternalNode, FixedNetwork} from '../lib/nodes.js'
import {freeNetwork} from '../lib/ranges.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {Dnsmasq} from './Dnsmasq.js'
import type {Network} from './Network.js'
import type {NodeRegistry} from './NodeRegistry.js'
import type {RouterStatus, Tailnet} from './Tailnet.js'

/**
 * The container in the network of the external nodes: tailscaled as a child, which offers the ranges of the bridge and of
 * the pods of the virtual machines, with the firewall of k3nest around it. The membership is kept in /storage, so that the
 * external nodes find the same router after a restart
 */
export class TailnetRouter extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('tailnet')
    protected readonly tailnet: Tailnet

    @Inject('network')
    protected readonly network: Network

    @Inject('clusterNodes')
    protected readonly clusterNodes: ClusterNodes

    @Inject('registry')
    protected readonly registry: NodeRegistry

    @Inject('dnsmasq')
    protected readonly dnsmasq: Dnsmasq

    @Configurable(DTO.String())
    protected readonly socket: string = '/run/k3nest/tailscaled.sock'

    @Configurable(DTO.Number().port())
    protected readonly port: number = TAILNET_PORT

    #process: ChildProcess | undefined

    #stopped: boolean = false

    #member: MemberStatus | undefined

    #advertised: string[] = []

    #approved: string[] = []

    #relays: Relay[] = []

    #server: Headscale | undefined

    #syncing: Promise<void> = Promise.resolve()

    #again: boolean = false

    readonly #onChange = (): void => this.sync()

    protected async init(): Promise<void> {
        this.tailnet.attach(this)
        this.clusterNodes.events.on('changed', this.#onChange)
    }

    protected async destroy(): Promise<void> {
        this.#stopped = true
        this.clusterNodes.events.off('changed', this.#onChange)
        //tailscaled takes its interface and its routes away when it ends; its membership stays in its state
        this.#process?.kill('SIGTERM')
    }

    public members(): string[] {
        return this.registry.externals.map(({name}: ExternalNode): string => name)
    }

    /**
     * The ranges of this cluster that the others in the network must not have
     */
    public ranges(): { machines: string, pods: string } {
        return {machines: `${this.spec.netPrefix}.0/24`, pods: this.spec.podRange}
    }

    /**
     * Who of the members belongs to this cluster, by the node key
     */
    public own(): ReadonlySet<string> {
        return new Set([...this.#member?.nodeKey ? [this.#member.nodeKey] : [], ...this.registry.externals.flatMap(({external}: ExternalNode): string[] => external.tailnet ? [external.tailnet.nodeKey] : [])])
    }

    /**
     * Whether the ranges can still be changed: no node has an address yet
     */
    public movable(): boolean {
        return !this.registry.nodes.length && !this.registry.outside
    }

    /**
     * Give this cluster, which has no node yet, ranges that nobody in the network has
     * @param taken
     */
    public async move(taken: readonly string[]): Promise<void> {
        const before: FixedNetwork = this.registry.network
        const free: Pick<FixedNetwork, 'prefix' | 'pods' | 'services'> = freeNetwork(before, taken)
        await this.registry.setNetwork({...before, ...free})
        this.log.info('The cluster gets ranges that are free in the network: %s.0/24, %s, %s', free.prefix, free.pods, free.services)
        if (free.prefix === before.prefix) return
        await this.network.setup()
        this.dnsmasq.renew()
    }

    public status(): RouterStatus | undefined {
        if (!this.#member) return undefined
        return {
            ...(ipv4Of(this.#member.addresses) ? {address: ipv4Of(this.#member.addresses)!} : {}),
            nodeKey: this.#member.nodeKey,
            online: this.#member.state === 'Running',
            hostname: this.#member.hostname,
            advertised: this.#advertised,
            approved: this.#approved,
            relays: this.#relays
        }
    }

    public async join(settings: TailnetSettings, server: Headscale, fresh: boolean, signal: AbortSignal): Promise<RouterStatus> {
        await this.network.openTailnet()
        await this.start()
        let member: MemberStatus = await this.settle(signal)
        if (fresh && member.state !== 'NeedsLogin') {
            await this.forgetMembership(server)
            member = await this.settle(signal)
        }
        //The local half first: what is known of the nodes needs no control server
        this.#advertised = advertisedOf(await this.tailscale(['debug', 'prefs'], signal))
        await this.syncLocal()
        if (member.state === 'Stopped') await this.tailscale(upArguments({url: settings.url, hostname: routerOf(settings.name), routes: this.#advertised.length ? this.#advertised : this.wantedRoutes()}), signal)
        else if (member.state !== 'Running') {
            //Only a member that is out needs a key: one that is still connecting is left to it
            if (member.state !== 'NeedsLogin') throw new TailnetJoinException('tailscale is still connecting ({state}): the control server may not be reachable', {state: member.state || 'without a state'})
            const keyFile: string = `${this.spec.runDirectory}/tailnet.key`
            await writeFile(keyFile, await server.oneTimeKey(tagOf(settings.name), signal), {mode: 0o600})
            try {
                await this.tailscale(upArguments({url: settings.url, keyFile: keyFile, hostname: routerOf(settings.name), routes: this.wantedRoutes()}), signal)
            } finally {
                await rm(keyFile, {force: true})
            }
        }
        member = await this.read()
        if (member.state !== 'Running') throw new TailnetJoinException('tailscale did not join: it is {state}', {state: member.state || 'without a state'})
        this.#advertised = advertisedOf(await this.tailscale(['debug', 'prefs'], signal))
        this.#relays = relaysOf(await this.tailscale(['debug', 'derp-map'], signal))
        const official: Relay[] = this.#relays.filter(({official}: Relay): boolean => official)
        if (official.length) {
            //Never through Tailscale's own relays (the user's rule): out again until the control server gives others
            await this.tailscale(['down'], signal).catch((): string => '')
            this.#member = await this.read()
            throw new OfficialRelaysException('The control server gives the relays of Tailscale ({regions}): remove them from its derp settings, then try again', {regions: official.map(({code}: Relay): string => code).join(', ')})
        }
        this.#server = server
        await this.syncNow(signal)
        return this.status()!
    }

    public async leave(server: Headscale | undefined): Promise<void> {
        this.#server = undefined
        if (this.#process) {
            if (server) await this.forgetMembership(server).catch((error: Error): void => this.log.warn('The router cannot be taken out of the network: %s', error.message))
            await this.stopDaemon()
        }
        await rm(this.tailnet.stateFile, {force: true})
        await this.network.closeTailnet()
        this.#member = undefined
        this.#advertised = []
        this.#approved = []
        this.#relays = []
    }

    /**
     * Bring the routes, their approval and the firewall to what the nodes are now. Once at a time; asked again meanwhile,
     * once more after
     */
    public sync(): void {
        if (!this.#server) return
        if (this.#again) return
        this.#again = true
        this.#syncing = this.#syncing.then((): Promise<void> => {
            this.#again = false
            return this.syncNow(AbortSignal.timeout(60000)).catch((error: Error): void => this.log.warn('The routes of the network cannot be brought up to date: %s', error.message))
        })
    }

    protected async syncNow(signal: AbortSignal): Promise<void> {
        const server: Headscale | undefined = this.#server
        if (!server) return
        await this.syncLocal()
        //Until Kubernetes has answered once, the ranges of the pods are not known: what is offered stays, and is let through
        const routes: string[] = this.clusterNodes.names === undefined ? routesOf(`${this.spec.netPrefix}.0/24`, [...this.#advertised, ...this.wantedRoutes()].filter((route: string): boolean => route !== `${this.spec.netPrefix}.0/24`)) : this.wantedRoutes()
        if (routes.join() !== this.#advertised.join()) {
            await this.tailscale(setArguments(routes), signal)
            this.#advertised = routes
        }
        this.#member = await this.read()
        const me: Member | undefined = await server.memberWithKey(this.#member.nodeKey, signal)
        if (!me) throw new TailnetJoinException('The control server does not know the router any more')
        this.#approved = me.approvedRoutes
        if ([...routes].sort().join() !== [...me.approvedRoutes].sort().join()) this.#approved = (await server.approve(me.id, routes, signal)).approvedRoutes
        await this.approveExternal(server, signal)
    }

    /**
     * Let through the range of the pods of each external node: exactly the one Kubernetes gave it, nothing else it offers.
     * k3s offers it only once the node has started and got it
     */
    protected async approveExternal(server: Headscale, signal: AbortSignal): Promise<void> {
        const waiting: { pods: string, nodeKey: string }[] = this.registry.externals.flatMap(({name, external}: ExternalNode) => {
            const pods: string | undefined = this.clusterNodes.ranges.get(name)?.pods
            return pods && external.tailnet ? [{pods: pods, nodeKey: external.tailnet.nodeKey}] : []
        })
        if (!waiting.length) return
        const members: Member[] = await server.members(signal)
        for (const {pods, nodeKey} of waiting) {
            const member: Member | undefined = members.find((one: Member): boolean => one.nodeKey === nodeKey)
            if (!member || !member.availableRoutes.includes(pods) || member.approvedRoutes.length === 1 && member.approvedRoutes[0] === pods) continue
            await server.approve(member.id, [pods], signal)
            this.log.info('The range %s of the pods of %s is let through', pods, member.givenName)
        }
    }

    /**
     * Whether the range of the pods of an external node is let through by the control server
     * @param nodeKey
     * @param pods
     */
    public async isApproved(nodeKey: string, pods: string, signal: AbortSignal): Promise<boolean> {
        if (!this.#server) return false
        return !!(await this.#server.memberWithKey(nodeKey, signal))?.approvedRoutes.includes(pods)
    }

    /**
     * What the container does by itself: the routes to the pods of the virtual machines, and the external nodes that pass
     */
    protected async syncLocal(): Promise<void> {
        await this.network.routePods(this.vmRanges())
        await this.network.allowExternal(this.passages())
    }

    /**
     * The range of the pods of each virtual machine, to its address
     */
    protected vmRanges(): Map<string, string> {
        const ranges: Map<string, string> = new Map()
        for (const node of this.registry.vms) {
            const pods: string | undefined = this.clusterNodes.ranges.get(node.name)?.pods
            if (pods) ranges.set(pods, this.spec.nodeAddress(node.vm.slot))
        }
        return ranges
    }

    protected wantedRoutes(): string[] {
        return routesOf(`${this.spec.netPrefix}.0/24`, this.vmRanges().keys())
    }

    /**
     * The external nodes that may pass: those in the network, with the range of their pods once Kubernetes gave them one
     */
    protected passages(): Passage[] {
        return this.registry.externals.flatMap(({name, external}: ExternalNode): Passage[] => {
            if (!external.tailnet) return []
            const pods: string | undefined = this.clusterNodes.ranges.get(name)?.pods
            return [{address: external.tailnet.address, ...pods ? {pods: pods} : {}}]
        })
    }

    /**
     * Let the external nodes there are pass, now: a machine that has just joined has to reach the server
     */
    public async admit(): Promise<void> {
        await this.syncLocal()
    }

    /**
     * Out of the network, as a member that is gone: its key is useless after
     */
    protected async forgetMembership(server: Headscale): Promise<void> {
        const member: MemberStatus = await this.read().catch((): MemberStatus => ({state: '', nodeKey: '', addresses: [], online: false, hostname: ''}))
        const known: Member | undefined = member.nodeKey ? await server.memberWithKey(member.nodeKey).catch((): undefined => undefined) : undefined
        await this.tailscale(['logout']).catch((): string => '')
        if (known) await server.remove(known.id)
    }

    /**
     * Wait until tailscaled has made up its mind after its start: at most half a minute
     */
    protected async settle(signal: AbortSignal): Promise<MemberStatus> {
        for (let attempt: number = 0; ; attempt++) {
            const member: MemberStatus = await this.read()
            if (SETTLED.has(member.state) || attempt >= 60) return member
            await sleep(500, undefined, {signal: signal})
        }
    }

    /**
     * End tailscaled and wait until it has: the next one takes the same socket and interface
     */
    protected async stopDaemon(): Promise<void> {
        const child: ChildProcess | undefined = this.#process
        this.#stopped = true
        this.#process = undefined
        if (!child || child.exitCode !== null || child.signalCode !== null) return
        const ended: Promise<void> = new Promise((resolve: () => void): void => void child.once('close', (): void => resolve()))
        child.kill('SIGTERM')
        const late: NodeJS.Timeout = setTimeout((): void => void child.kill('SIGKILL'), 15000)
        await ended
        clearTimeout(late)
    }

    protected async read(): Promise<MemberStatus> {
        this.#member = statusOf(await this.tailscale(['status', '--json']))
        return this.#member
    }

    protected tailscale(args: string[], signal?: AbortSignal): Promise<string> {
        return run('tailscale', [`--socket=${this.socket}`, ...args], signal)
    }

    /**
     * Start tailscaled unless it runs, and wait until it answers
     */
    protected async start(): Promise<void> {
        this.#stopped = false
        if (!this.#process) this.launch()
        for (let attempt: number = 0; attempt < 50; attempt++) {
            if (await this.tailscale(['status', '--json']).then((): boolean => true, (): boolean => false)) return
            await sleep(200)
        }
        throw new TailnetJoinException('tailscaled does not answer: see {log}', {log: this.logFile})
    }

    protected get logFile(): string {
        return `${this.spec.logDirectory}/tailscaled.log`
    }

    protected launch(): void {
        const log: number = openSync(this.logFile, 'w')
        const child: ChildProcess = spawn('tailscaled', tailscaledArguments({state: this.tailnet.stateFile, socket: this.socket, port: this.port}), {
            stdio: ['ignore', log, log],
            //Ctrl+C in an attached terminal does not reach it
            detached: true,
            //Nothing goes to the log servers of Tailscale
            env: {...process.env, TS_NO_LOGS_NO_SUPPORT: 'true', ...this.tailnet.settings?.authority ? {SSL_CERT_FILE: this.tailnet.authorityFile} : {}}
        })
        closeSync(log)
        this.#process = child
        child.on('error', (error: Error): void => this.log.error('tailscaled cannot be started: %s', error.message))
        child.on('close', (code: number | null, signal: NodeJS.Signals | null): void => {
            if (this.#process !== child) return
            this.#process = undefined
            if (this.#stopped) return
            this.log.error('tailscaled ended (%s), starting it again: see %s', signal ?? code, this.logFile)
            setTimeout((): void => {
                if (this.#stopped || this.#process) return
                this.launch()
                //Its membership is in its state: the routes it offered come back with it
                this.sync()
            }, 1000)
        })
    }
}
