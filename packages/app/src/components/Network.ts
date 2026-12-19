import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {existsSync, statSync} from 'node:fs'
import {readFile, writeFile} from 'node:fs/promises'
import {isIPv4} from 'node:net'
import {SetupException} from '../exceptions/SetupException.js'
import {BRIDGE} from '../lib/constants.js'
import {type Detour, DETOUR_ADDRESS, detourLinksOf, detoursOf, detourTable} from '../lib/detour.js'
import {hostInterface} from '../lib/interfaces.js'
import {LAN_JUMPS, type LanInterface, lanInterfacesOf, type LanPassage, lanTables} from '../lib/lan.js'
import {CHAINS, externalRules, type Passage, type Rule, RULE_PLACES, ruledRanges, TAILNET_TABLE, tailnetRules, tailnetRules6} from '../lib/tailnet.js'
import {run, succeeds} from '../lib/process.js'
import type {ClusterSpec} from './ClusterSpec.js'

const IP_FORWARD: string = '/proc/sys/net/ipv4/ip_forward'

/**
 * There only where the host has br_netfilter
 */
const BRIDGE_FILTER: string = '/proc/sys/net/bridge'

/**
 * Where the DHCP server listens, and the DNS server on both protocols
 */
const DHCP_PORT: number = 67

const DNS_PORT: number = 53

/**
 * The internal network, in the network namespace of the container: a bridge, a tap for each node, the way out through the
 * interface of the container, and the ports forwarded to the server. It goes away with the namespace
 */
export class Network extends Component {
    @Inject('log')
    protected readonly log: ILogger

    /**
     * The routes to the pods of the virtual machines that were made, by range
     */
    readonly #podRoutes: Map<string, string> = new Map()

    @Inject('spec')
    protected readonly spec: ClusterSpec

    /**
     * The ports the supervisor listens on itself, by the option that sets each. A forwarded port comes before any program
     * that listens: it cannot be one of them
     */
    @Configurable(DTO.Object())
    protected readonly ownPorts: Readonly<Record<string, number>> = {}

    /**
     * Where the management UI can be reached from outside, as far as it is known: its port, and the names and addresses it is
     * opened at
     */
    @Configurable(DTO.Number().port())
    protected readonly uiPort: number = 80

    @Configurable(DTO.Array(DTO.String()))
    protected readonly uiHostnames: string[] = []

    /**
     * Before anything listens: with the network of the host, the rules would take over the port 6443 of the host itself,
     * and the UI its port 80, such as the management page of a NAS
     */
    protected async init(): Promise<void> {
        const found: string | undefined = await this.hostInterface()
        if (found) throw new SetupException('The container uses the network of the host ({interface} is there): it needs its own. Remove --network host, and give it an address in the local network', {interface: found})
        const ports: [string, number][] = [...this.forwardedPorts.map(([option, port]): [string, number] => [option, port]), ...Object.entries(this.ownPorts)]
        for (const [position, [option, port]] of ports.entries()) {
            const other: string | undefined = ports.slice(position + 1).find(([, otherPort]): boolean => otherPort === port)?.[0]
            if (other) throw new SetupException('{option} is {port}, and so is {other}: set it to another port', {option: option, port: port, other: other})
        }
    }

    /**
     * An interface that only a host has, where there is one
     */
    protected hostInterface(): Promise<string | undefined> {
        return hostInterface()
    }

    /**
     * The ports of the container that lead to the server, with the option that sets each: only the Kubernetes API. The container manages
     * the cluster; what runs in it is reached at the addresses of the nodes (the user's decision, 2026-12-17)
     */
    public get forwardedPorts(): [option: string, port: number, target: number][] {
        return [['API_PORT', this.spec.apiPort, 6443]]
    }

    /**
     * Create the bridge and the firewall rules. What exists already is replaced or kept, so it can run again
     */
    public async setup(): Promise<void> {
        if (!statSync('/dev/net/tun', {throwIfNoEntry: false})?.isCharacterDevice()) throw new SetupException('/dev/net/tun is missing: add --device /dev/net/tun')
        const iptables: string = await this.findIPTables()
        await succeeds('ip', ['link', 'del', BRIDGE])
        await run('ip', ['link', 'add', BRIDGE, 'type', 'bridge']).catch((error: Error): never => {
            throw new SetupException('The bridge cannot be created, add --cap-add NET_ADMIN: {reason}', {reason: error.message})
        })
        await this.protect(iptables)
        await run('ip', ['addr', 'add', `${this.spec.gateway}/24`, 'dev', BRIDGE])
        await run('ip', ['link', 'set', BRIDGE, 'up'])
        await this.enableForwarding()
        await this.addRule(iptables, 'nat', ['POSTROUTING', '-s', `${this.spec.netPrefix}.0/24`, '!', '-o', BRIDGE, '-j', 'MASQUERADE'])
        this.log.info('Network: %s %s/24, NAT with %s', BRIDGE, this.spec.gateway, iptables)
        await this.openDetours()
    }

    /**
     * What the detours were made for last
     */
    #detours: string = '[]'

    /**
     * Lead what comes from the local network past the mark of a bridge of the host, where it can have one: see Detour. Without it
     * the container still works, so nothing that fails here may keep it from starting
     */
    protected async openDetours(): Promise<void> {
        const links: string = await run('ip', ['-d', '-j', 'link', 'show'])
        const detours: Detour[] = existsSync(BRIDGE_FILTER) ? detoursOf(links) : []
        const wanted: string = JSON.stringify(detours)
        if (wanted === this.#detours) return
        this.#detours = wanted
        await this.closeDetours(detourLinksOf(links))
        try {
            for (const detour of detours) await this.createDetour(detour)
            if (detours.length) await run('nft', ['-f', '-'], undefined, detourTable(detours))
            for (const {interface: name, exit} of detours) this.log.info('Network: what comes in at %s is led through %s, as the host filters the packets of its bridges', name, exit)
        } catch (error) {
            await this.closeDetours(detours.map(({exit}: Detour): string => exit))
            this.log.warn('The nodes may reach no other network, and nobody the port of the Kubernetes API: the host filters the packets of its bridges, and the container cannot go around it: %s', (error as Error).message)
        }
    }

    protected async createDetour({entry, exit, address, mtu}: Detour): Promise<void> {
        await run('ip', ['link', 'add', exit, 'address', address, 'mtu', String(mtu), 'type', 'veth', 'peer', 'name', entry, 'mtu', String(mtu)])
        //With 1 the system would refuse all that comes out there, also what is for the container itself
        const strict: boolean = Math.max(...await Promise.all(['all', exit].map(async (name: string): Promise<number> => Number(await readFile(`/proc/sys/net/ipv4/conf/${name}/rp_filter`, 'utf8'))))) === 1
        if (strict) throw new SetupException('rp_filter is 1, add --sysctl net.ipv4.conf.all.rp_filter=2')
        for (const name of [entry, exit]) {
            if (existsSync('/proc/net/if_inet6')) await run('ip', ['link', 'set', name, 'addrgenmode', 'none'])
            await run('ip', ['link', 'set', name, 'up'])
        }
        await run('ip', ['addr', 'add', DETOUR_ADDRESS, 'dev', exit, 'scope', 'link'])
    }

    /**
     * Take the detours away: first nothing is led there any more
     */
    protected async closeDetours(links: readonly string[]): Promise<void> {
        await succeeds('nft', ['delete', 'table', 'netdev', 'k3nest'])
        for (const name of links) await succeeds('ip', ['link', 'del', name])
    }

    #forwarded: string | undefined

    /**
     * Lead the published ports to a server, wherever it is. The replies return through the connection tracking
     * @param address none while there is no server
     */
    public async forwardTo(address: string | undefined): Promise<void> {
        if (address === this.#forwarded) return
        const iptables: string = await this.findIPTables()
        //LOCAL: only what is meant for the container itself, not what it passes on
        const ruleTo = (to: string, port: number, target: number): string[] => [
            'PREROUTING', '-p', 'tcp', '!', '-i', BRIDGE, '-m', 'addrtype', '--dst-type', 'LOCAL', '--dport', String(port), '-j', 'DNAT', '--to-destination', `${to}:${target}`
        ]
        if (this.#forwarded) for (const [, port, target] of this.forwardedPorts) await succeeds(iptables, ['-t', 'nat', '-D', ...ruleTo(this.#forwarded, port, target)])
        if (address) for (const [, port, target] of this.forwardedPorts) await this.addRule(iptables, 'nat', ruleTo(address, port, target))
        this.#forwarded = address
        if (address) this.log.info('Forwarded to %s: %s', address, this.forwardedPorts.map(([, port, target]): string => port === target ? String(port) : `${port} to ${target}`).join(', '))
    }

    /**
     * Create the tap of a node, attached to the bridge
     * @param slot
     */
    public async createTap(slot: number): Promise<void> {
        const tap: string = this.spec.nodeTap(slot)
        await succeeds('ip', ['link', 'del', tap])
        await run('ip', ['tuntap', 'add', 'dev', tap, 'mode', 'tap'])
        await run('ip', ['link', 'set', tap, 'master', BRIDGE, 'up'])
    }

    /**
     * Remove the tap of a node that is gone
     * @param slot
     */
    public async removeTap(slot: number): Promise<void> {
        await succeeds('ip', ['link', 'del', this.spec.nodeTap(slot)])
    }

    /**
     * Let the network of the external nodes in, as far as it may come: see tailnetRules. Again and again is the same
     */
    public async openTailnet(): Promise<void> {
        const iptables: string = await this.findIPTables()
        for (const chain of Object.values(CHAINS)) await succeeds(iptables, ['-N', chain])
        await this.apply(iptables, tailnetRules(`${this.spec.netPrefix}.0/24`))
        //The routes of the network are for its external nodes only: everything else is looked up as before
        for (const family of ['-4', '-6']) if (!(await run('ip', [family, 'rule', 'show', 'pref', RULE_PLACES.rest]).catch((): string => 'none')).trim()) {
            await run('ip', [family, 'rule', 'add', 'pref', RULE_PLACES.rest, 'lookup', 'main'])
        }
        if (!existsSync('/proc/net/if_inet6')) return
        const ip6tables: string = iptables.replace('iptables', 'ip6tables')
        await succeeds(ip6tables, ['-N', CHAINS.input])
        await this.apply(ip6tables, tailnetRules6()).catch((error: Error): void => {
            this.log.warn('The container cannot be closed to the network over IPv6, as %s does not work here: %s', ip6tables, error.message)
        })
    }

    /**
     * Take the rules of the network away again
     */
    public async closeTailnet(): Promise<void> {
        const iptables: string = await this.findIPTables()
        const ip6tables: string = iptables.replace('iptables', 'ip6tables')
        for (const [command, rules] of [[iptables, tailnetRules(`${this.spec.netPrefix}.0/24`)], [ip6tables, tailnetRules6()]] as const) {
            for (const {table, chain, rule} of rules) if (!(Object.values(CHAINS) as string[]).includes(chain)) await succeeds(command, ['-t', table, '-D', chain, ...rule])
            for (const chain of Object.values(CHAINS)) {
                await succeeds(command, ['-F', chain])
                await succeeds(command, ['-X', chain])
            }
        }
        for (const route of this.#podRoutes.keys()) await succeeds('ip', ['route', 'del', route])
        this.#podRoutes.clear()
        for (const family of ['-4', '-6']) for (const place of Object.values(RULE_PLACES)) await this.dropRules(family, place)
    }

    /**
     * Delete the rules of routing at a place, all of them
     */
    protected async dropRules(family: string, place: string): Promise<void> {
        for (let count: number = 0; count < 1000 && await succeeds('ip', [family, 'rule', 'del', 'pref', place]); count++) {
            //One at a time
        }
    }

    /**
     * Let exactly these external nodes pass. What is there is replaced: a new connection may be refused in between, those
     * that run are not
     * @param passages
     */
    public async allowExternal(passages: readonly Passage[]): Promise<void> {
        const iptables: string = await this.findIPTables()
        await run(iptables, ['-F', CHAINS.external])
        for (const rule of externalRules(passages, BRIDGE)) await run(iptables, ['-A', CHAINS.external, ...rule])
        await this.dropRules('-4', RULE_PLACES.external)
        for (const range of ruledRanges(passages)) await run('ip', ['-4', 'rule', 'add', 'pref', RULE_PLACES.external, 'to', range, 'lookup', TAILNET_TABLE])
    }

    /**
     * The networks of Docker the container is in now: one can be added while it runs
     */
    public async lanInterfaces(): Promise<LanInterface[]> {
        return lanInterfacesOf(await run('ip', ['-d', '-j', '-4', 'addr', 'show']))
    }

    /**
     * Whether somebody in a network has an address already: who does answers to the question for its hardware address, also when it
     * answers no ping
     */
    public async isTaken(address: string, {interface: name}: LanInterface): Promise<boolean> {
        //What is remembered of a device that has just been switched off would still count for some seconds
        await succeeds('ip', ['neigh', 'del', address, 'dev', name])
        await succeeds('ping', ['-c', '1', '-W', '1', '-I', name, address])
        const neighbours = JSON.parse(await run('ip', ['-j', 'neigh', 'show', address, 'dev', name]) || '[]') as { lladdr?: string, state?: string[] }[]
        return neighbours.some(({lladdr, state}): boolean => !!lladdr && !state?.includes('FAILED'))
    }

    readonly #lanAddresses: Map<string, string> = new Map()

    /**
     * Give exactly these virtual machines an address in the local network. An address comes after its rules and goes before them, as
     * the ports of k3nest itself would answer there otherwise
     * @param passages
     */
    public async openLan(passages: readonly LanPassage[]): Promise<void> {
        const iptables: string = await this.findIPTables()
        await this.openDetours()
        const wanted: Map<string, string> = new Map(passages.map(({address, interface: name}: LanPassage): [string, string] => [address, name]))
        for (const [address, name] of [...this.#lanAddresses]) if (wanted.get(address) !== name) {
            await succeeds('ip', ['addr', 'del', `${address}/32`, 'dev', name])
            this.#lanAddresses.delete(address)
        }
        await run(`${iptables}-restore`, ['--noflush'], undefined, lanTables(passages))
        await this.apply(iptables, LAN_JUMPS)
        for (const [address, name] of wanted) {
            await run('ip', ['addr', 'replace', `${address}/32`, 'dev', name])
            this.#lanAddresses.set(address, name)
        }
    }

    /**
     * Send what comes from the network for the pods of a virtual machine to that machine
     * @param routes the range of the pods, and the address of its machine
     */
    public async routePods(routes: ReadonlyMap<string, string>): Promise<void> {
        for (const [range, address] of routes) {
            if (this.#podRoutes.get(range) === address) continue
            await run('ip', ['route', 'replace', range, 'via', address, 'dev', BRIDGE])
            this.#podRoutes.set(range, address)
        }
        for (const range of [...this.#podRoutes.keys()]) if (!routes.has(range)) {
            await succeeds('ip', ['route', 'del', range])
            this.#podRoutes.delete(range)
        }
    }

    protected async apply(iptables: string, rules: readonly Rule[]): Promise<void> {
        for (const {table, chain, rule, first} of rules) {
            if (await succeeds(iptables, ['-t', table, '-C', chain, ...rule])) continue
            await run(iptables, ['-t', table, ...first ? ['-I', chain, '1'] : ['-A', chain], ...rule])
        }
    }

    /**
     * Keep the guests and their pods away from what listens in the container, the management UI above all: from the bridge,
     * only the DHCP, the names, the seeds, the image cache and ping are for them
     */
    protected async protect(iptables: string): Promise<void> {
        const from: string[] = ['INPUT', '-i', BRIDGE]
        const established: string[] = [...from, '-m', 'conntrack', '--ctstate', 'ESTABLISHED,RELATED', '-j', 'ACCEPT']
        for (const rule of [
            established,
            [...from, '-p', 'icmp', '-j', 'ACCEPT'],
            [...from, '-p', 'udp', '-m', 'multiport', '--dports', `${DNS_PORT},${DHCP_PORT}`, '-j', 'ACCEPT'],
            [...from, '-p', 'tcp', '-m', 'multiport', '--dports', [DNS_PORT, this.spec.seedPort, ...this.spec.cacheSize ? [this.spec.cachePort] : []].join(','), '-j', 'ACCEPT'],
            [...from, '-j', 'REJECT']
        ]) await this.addRule(iptables, 'filter', rule)
        //Whoever has a way through the container, such as a device in the same network, comes to the nodes by what is translated only.
        //The network of the external nodes has its own rules, which come first
        const to: string[] = ['FORWARD', '!', '-i', BRIDGE, '-o', BRIDGE]
        await this.addRule(iptables, 'filter', [...to, '-m', 'conntrack', '--ctstate', 'ESTABLISHED,RELATED,DNAT', '-j', 'ACCEPT'])
        await this.addRule(iptables, 'filter', [...to, '-j', 'REJECT'])
        await this.closePublishedPort(iptables)
        if (!existsSync('/proc/net/if_inet6')) return
        //The bridge gets no IPv6 address, but a guest can send packets to the other ones of the container
        await run('ip', ['link', 'set', BRIDGE, 'addrgenmode', 'none'])
        const ip6tables: string = iptables.replace('iptables', 'ip6tables')
        try {
            for (const rule of [established, [...from, '-p', 'ipv6-icmp', '-j', 'ACCEPT'], [...from, '-j', 'REJECT']]) await this.addRule(ip6tables, 'filter', rule)
        } catch (error) {
            this.log.warn('The nodes cannot be kept away from the container over IPv6, as %s does not work here: %s', ip6tables, (error as Error).message)
        }
    }

    /**
     * Keep the guests and their pods away from the port of the UI that Docker publishes on the host. This is a second line only,
     * nothing to rely on: what comes in through a published port has the address of the gateway of Docker, as the browsers on
     * the host do, so the door cannot tell them apart, and only what leaves here can be refused. It closes the ways that are
     * known in here, the gateway and the addresses in UI_HOSTNAMES: not another address of the host, not a name, and not a port
     * that is published under another number. What has to hold is the sign-in. Where the container is in the
     * local network itself, nothing is published, and the gateway is the router of the person, which the applications may need
     */
    protected async closePublishedPort(iptables: string): Promise<void> {
        const [, gateway, name] = (await run('ip', ['-4', 'route', 'show', 'default'])).match(/ via (\S+) dev (\S+)/) ?? []
        const ofDocker: boolean = (await this.lanInterfaces()).some(({interface: one, internal}: LanInterface): boolean => one === name && internal)
        for (const address of new Set([...ofDocker ? [gateway] : [], ...this.uiHostnames])) {
            if (!address || !isIPv4(address)) continue
            await this.addRule(iptables, 'filter', ['FORWARD', '-i', BRIDGE, '-p', 'tcp', '-d', address, '--dport', String(this.uiPort), '-j', 'REJECT'])
        }
    }

    /**
     * The iptables that works with the kernel of the host
     */
    protected async findIPTables(): Promise<string> {
        for (const command of ['iptables', 'iptables-legacy']) if (await succeeds(command, ['-t', 'nat', '-S'])) return command
        throw new SetupException('iptables does not work: add --cap-add NET_ADMIN')
    }

    protected async addRule(iptables: string, table: 'nat' | 'filter', rule: string[]): Promise<void> {
        if (!await succeeds(iptables, ['-t', table, '-C', ...rule])) await run(iptables, ['-t', table, '-A', ...rule])
    }

    protected async enableForwarding(): Promise<void> {
        if ((await readFile(IP_FORWARD, 'utf8')).trim() === '1') return
        //Docker mounts /proc/sys read-only
        await writeFile(IP_FORWARD, '1').catch((): never => {
            throw new SetupException('IP forwarding is off and cannot be turned on: add --sysctl net.ipv4.ip_forward=1')
        })
    }
}
