/**
 * The container as the router of the virtual machines in the network of the external nodes: the programs it runs, the
 * routes it offers and the firewall around it. Pure: the components apply it. Tried by hand on 2026-12-15
 * (design/ui-research/5-external-nodes.md, M1 and M2)
 */

/**
 * The interface tailscaled makes
 */
export const TAILNET_INTERFACE: string = 'tailscale0'

/**
 * Where tailscaled listens for the network, on UDP: publish it, or every packet goes through a relay
 */
export const TAILNET_PORT: number = 41641

/**
 * The chains of k3nest around the network: what reaches the container itself, what passes between the network and the
 * bridge, and the external nodes that may
 */
export const CHAINS = {input: 'K3NEST-TAILNET-IN', forward: 'K3NEST-TAILNET-FWD', external: 'K3NEST-EXTERNAL'} as const

export interface TailscaledPlaces {
    state: string
    socket: string
    port: number
}

/**
 * How tailscaled is started in the container. Its log stays here: TS_NO_LOGS_NO_SUPPORT in its environment
 * @param places
 */
export function tailscaledArguments({state, socket, port}: TailscaledPlaces): string[] {
    return [`--state=${state}`, `--socket=${socket}`, `--tun=${TAILNET_INTERFACE}`, `--port=${port}`]
}

export interface Joining {
    url: string
    /**
     * A file with the key for one machine: it is never an argument, as the arguments of a program can be read by all. None
     * for a member that is still in the network and was only stopped
     */
    keyFile?: string
    hostname: string
    routes: string[]
}

/**
 * How the container joins. Its own address stays the source of what the virtual machines send (no SNAT), and the ranges of
 * the pods of the external nodes are taken (accept-routes). tailscaled leaves the firewall alone: its own chains come first
 * and take everything from the network (-i tailscale0 -j ACCEPT), so the rules of k3nest would hold only until it restarts
 * @param joining
 */
export function upArguments({url, keyFile, hostname, routes}: Joining): string[] {
    return [
        'up',
        `--login-server=${url}`,
        ...keyFile ? [`--auth-key=file:${keyFile}`] : [],
        `--hostname=${hostname}`,
        `--advertise-routes=${routes.join(',')}`,
        '--snat-subnet-routes=false',
        '--accept-routes',
        '--accept-dns=false',
        '--netfilter-mode=off',
        '--timeout=60s'
    ]
}

/**
 * What changes when the ranges of the virtual machines change
 * @param routes
 */
export function setArguments(routes: string[]): string[] {
    return ['set', `--advertise-routes=${routes.join(',')}`]
}

/**
 * The ranges the router offers: the bridge, for the API and the kubelets of the virtual machines, and the pods of each
 * @param bridge such as 10.89.0.0/24
 * @param pods the range of the pods of each virtual machine that has one
 */
export function routesOf(bridge: string, pods: Iterable<string>): string[] {
    return [bridge, ...[...new Set(pods)].sort(byAddress)]
}

function byAddress(one: string, other: string): number {
    const value = (range: string): number => range.split('/')[0]!.split('.').reduce((sum: number, part: string): number => sum * 256 + Number(part), 0)
    return value(one) - value(other) || one.localeCompare(other)
}

/**
 * The relays of Tailscale itself: k3nest never uses them (the user's rule, 2026-12-13)
 * @param hostname
 */
export function isOfficialRelay(hostname: string): boolean {
    return /(^|\.)tailscale\.(com|io)\.?$/i.test(hostname)
}

export interface Relay {
    code: string
    name: string
    official: boolean
}

/**
 * The relays in the output of tailscale debug derp-map
 * @param text
 */
export function relaysOf(text: string): Relay[] {
    const map = JSON.parse(text) as { Regions?: Record<string, { RegionCode?: string, RegionName?: string, Nodes?: { HostName?: string }[] } | null> }
    return Object.values(map.Regions ?? {}).filter((region): region is NonNullable<typeof region> => !!region).map((region): Relay => ({
        code: String(region.RegionCode ?? ''),
        name: String(region.RegionName ?? ''),
        official: (region.Nodes ?? []).some(({HostName}): boolean => isOfficialRelay(String(HostName ?? '')))
    }))
}

/**
 * The states in which tailscaled has made up its mind: any other (NoState, Starting) passes by itself
 */
export const SETTLED: ReadonlySet<string> = new Set(['Running', 'NeedsLogin', 'NeedsMachineAuth', 'Stopped'])

/**
 * The routes tailscaled offers, from tailscale debug prefs: kept in its state across restarts
 * @param text
 */
export function advertisedOf(text: string): string[] {
    return ((JSON.parse(text) as { AdvertiseRoutes?: string[] | null }).AdvertiseRoutes ?? []).map(String)
}

/**
 * The routing table of tailscaled, where the routes of all the members of the network are, those of other people included
 */
export const TAILNET_TABLE: string = '52'

/**
 * The places of the rules of k3nest among those of tailscaled (5210 to 5270): the external nodes of this cluster are looked
 * up in its table, everything else in the main one. Otherwise a range somebody else offers in the network, such as the
 * network of a NAS, would lead into the network, and the virtual machines would lose it
 */
export const RULE_PLACES = {external: '5262', rest: '5269'} as const

/**
 * The ranges of the external nodes for the rules: each address alone, and the range of its pods
 * @param passages
 */
export function ruledRanges(passages: readonly Passage[]): string[] {
    return passages.flatMap(({address, pods}: Passage): string[] => [address.includes('/') ? address : `${address}/32`, ...pods ? [pods] : []])
}

export interface MemberStatus {
    /**
     * Running, NeedsLogin, Stopped, Starting, NoState
     */
    state: string
    nodeKey: string
    addresses: string[]
    online: boolean
    hostname: string
}

/**
 * What tailscale status --json says of the machine it runs on
 * @param text
 */
export function statusOf(text: string): MemberStatus {
    const status = JSON.parse(text) as { BackendState?: string, Self?: { PublicKey?: string, TailscaleIPs?: string[], Online?: boolean, HostName?: string } }
    return {
        state: String(status.BackendState ?? ''),
        nodeKey: String(status.Self?.PublicKey ?? ''),
        addresses: (status.Self?.TailscaleIPs ?? []).map(String),
        online: status.Self?.Online === true,
        hostname: String(status.Self?.HostName ?? '')
    }
}

/**
 * The IPv4 address of a member
 * @param addresses
 */
export const ipv4Of = (addresses: readonly string[]): string | undefined => addresses.find((address: string): boolean => /^\d+\.\d+\.\d+\.\d+$/.test(address))

/**
 * One rule: the table, then what iptables takes after -A or -I and the chain
 */
export interface Rule {
    table: 'filter' | 'nat'
    chain: string
    rule: string[]
    /**
     * Before all others of its chain: the rules of tailscaled and of the network come after it
     */
    first?: true
}

/**
 * The firewall of the network, IPv4. From the network the container itself takes only answers and ping: the UI, the seeds,
 * the image cache and the control channel listen on its addresses too. Between the network and the bridge only the
 * external nodes of this cluster and their pods pass, and never to SSH of a node. What the virtual machines send to the
 * network keeps its source
 * @param bridge such as 10.89.0.0/24
 */
export function tailnetRules(bridge: string): Rule[] {
    const answers: string[] = ['-m', 'conntrack', '--ctstate', 'ESTABLISHED,RELATED', '-j', 'ACCEPT']
    return [
        {table: 'filter', chain: CHAINS.input, rule: answers},
        {table: 'filter', chain: CHAINS.input, rule: ['-p', 'icmp', '-j', 'ACCEPT']},
        {table: 'filter', chain: CHAINS.input, rule: ['-j', 'REJECT']},
        {table: 'filter', chain: 'INPUT', rule: ['-i', TAILNET_INTERFACE, '-j', CHAINS.input], first: true},
        {table: 'filter', chain: CHAINS.forward, rule: answers},
        {table: 'filter', chain: CHAINS.forward, rule: ['-i', TAILNET_INTERFACE, '-d', bridge, '-p', 'tcp', '--dport', '22', '-j', 'REJECT']},
        //A published port that leads to a server in the network
        {table: 'filter', chain: CHAINS.forward, rule: ['-o', TAILNET_INTERFACE, '-m', 'conntrack', '--ctstate', 'DNAT', '-j', 'ACCEPT']},
        {table: 'filter', chain: CHAINS.forward, rule: ['-j', CHAINS.external]},
        {table: 'filter', chain: CHAINS.forward, rule: ['-j', 'REJECT']},
        {table: 'filter', chain: 'FORWARD', rule: ['-i', TAILNET_INTERFACE, '-j', CHAINS.forward], first: true},
        {table: 'filter', chain: 'FORWARD', rule: ['-o', TAILNET_INTERFACE, '-j', CHAINS.forward], first: true},
        {table: 'nat', chain: 'POSTROUTING', rule: ['-o', TAILNET_INTERFACE, '-m', 'conntrack', '--ctstate', 'DNAT', '-j', 'MASQUERADE'], first: true},
        {table: 'nat', chain: 'POSTROUTING', rule: ['-s', bridge, '-o', TAILNET_INTERFACE, '-j', 'RETURN'], first: true}
    ]
}

/**
 * The same for IPv6: the network gives the container an address of its own, at which the UI would answer
 */
export function tailnetRules6(): Rule[] {
    return [
        {table: 'filter', chain: CHAINS.input, rule: ['-m', 'conntrack', '--ctstate', 'ESTABLISHED,RELATED', '-j', 'ACCEPT']},
        {table: 'filter', chain: CHAINS.input, rule: ['-p', 'ipv6-icmp', '-j', 'ACCEPT']},
        {table: 'filter', chain: CHAINS.input, rule: ['-j', 'REJECT']},
        {table: 'filter', chain: 'INPUT', rule: ['-i', TAILNET_INTERFACE, '-j', CHAINS.input], first: true},
        {table: 'filter', chain: 'FORWARD', rule: ['-i', TAILNET_INTERFACE, '-j', 'REJECT'], first: true}
    ]
}

/**
 * An external node that may pass: its address in the network, and the range of its pods once it has one
 */
export interface Passage {
    address: string
    pods?: string
}

/**
 * What the chain of the external nodes holds: each address and range, to and from the bridge only, so that nobody uses the
 * container as a way to the network of the host
 * @param passages
 * @param bridgeInterface
 */
export function externalRules(passages: readonly Passage[], bridgeInterface: string): string[][] {
    return passages.flatMap(({address, pods}: Passage): string[][] => [address, ...pods ? [pods] : []].flatMap((range: string): string[][] => [
        ['-i', TAILNET_INTERFACE, '-o', bridgeInterface, '-s', range, '-j', 'ACCEPT'],
        ['-i', bridgeInterface, '-o', TAILNET_INTERFACE, '-d', range, '-j', 'ACCEPT']
    ]))
}
