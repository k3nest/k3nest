import type {LanNetwork} from 'shared/lan'
import {BRIDGE} from './constants.js'
import type {Rule} from './tailnet.js'
import {overlap} from './ranges.js'

/**
 * A network of the container, with the interface it has there
 */
export interface LanInterface extends LanNetwork {
    interface: string
}

/**
 * A virtual machine with an address in the local network: what comes to the one goes to the other
 */
export interface LanPassage {
    interface: string
    address: string
    machine: string
}

export const LAN_CHAINS = {nat: 'K3NEST-LAN', input: 'K3NEST-LAN-IN'} as const

/**
 * What is not for the local network: SSH, etcd, the Kubernetes API, the kubelet and its neighbours, and the packets between the pods
 * of the nodes (VXLAN), which nothing checks. Everything else is as open as on a machine that stands there, whatever port a Service
 * has
 */
const CLOSED = {tcp: '22,2379:2381,6443,10248:10260', udp: '8472'} as const

/**
 * The networks the container is in, of what `ip -d -j -4 addr show` says: not the bridge of the machines, their taps or the network of
 * the external nodes, and not the addresses that were added for the machines
 * @param text
 */
export function lanInterfacesOf(text: string): LanInterface[] {
    const found = JSON.parse(text) as { ifname?: string, linkinfo?: { info_kind?: string }, addr_info?: { local: string, prefixlen: number }[] }[]
    return found.flatMap(({ifname, linkinfo, addr_info}): LanInterface[] => {
        const kind: string = linkinfo?.info_kind ?? ''
        const address = addr_info?.find(({prefixlen}): boolean => prefixlen < 31)
        if (!ifname || ifname === BRIDGE || !address || !['veth', 'macvlan', 'ipvlan'].includes(kind)) return []
        return [{interface: ifname, subnet: subnetOf(address.local, address.prefixlen), own: address.local, internal: kind === 'veth'}]
    })
}

function subnetOf(address: string, length: number): string {
    const value: number = numberOf(address)
    const first: number = value - value % 2 ** (32 - length)
    return `${[24, 16, 8, 0].map((shift: number): number => Math.floor(first / 2 ** shift) % 256).join('.')}/${length}`
}

const numberOf = (address: string): number => address.split('.').reduce((sum: number, part: string): number => sum * 256 + Number(part), 0)

export const isIn = (address: string, {subnet}: LanNetwork): boolean => overlap(subnet, `${address}/32`)

/**
 * Whether an address of a network is none for a machine: the first and the last one mean the network itself and all in it
 */
export function isReserved(address: string, {subnet, own}: LanNetwork): boolean {
    const size: number = 2 ** (32 - Number(subnet.split('/')[1]))
    const place: number = numberOf(address) % size
    return address === own || place === 0 || place === size - 1
}

/**
 * The rules for the addresses of the machines. They are addresses of the container to the system, so what is not translated here would
 * come to the ports of k3nest itself: its pages, and those that lead to the server. That is why they end here, whatever it is.
 * The rules do not name the interface of the local network: what comes in there may come through another one, see Detour
 * @param passages
 */
export function lanRules(passages: readonly LanPassage[]): Rule[] {
    return passages.flatMap(({address, machine}: LanPassage): Rule[] => [
        {table: 'nat', chain: LAN_CHAINS.nat, rule: ['!', '-i', BRIDGE, '-d', address, '-p', 'tcp', '-m', 'multiport', '!', '--dports', CLOSED.tcp, '-j', 'DNAT', '--to-destination', machine]},
        {table: 'nat', chain: LAN_CHAINS.nat, rule: ['!', '-i', BRIDGE, '-d', address, '-p', 'udp', '-m', 'multiport', '!', '--dports', CLOSED.udp, '-j', 'DNAT', '--to-destination', machine]},
        {table: 'nat', chain: LAN_CHAINS.nat, rule: ['-d', address, '-j', 'ACCEPT']},
        {table: 'filter', chain: LAN_CHAINS.input, rule: ['-d', address, '-p', 'icmp', '-j', 'ACCEPT']},
        {table: 'filter', chain: LAN_CHAINS.input, rule: ['-d', address, '-j', 'REJECT']}
    ])
}

/**
 * The same as iptables-restore reads them with --noflush: each table is replaced at once. While the rules came one by one, the ports of
 * k3nest itself would answer at the addresses the machines have already
 * @param passages
 */
export const lanTables = (passages: readonly LanPassage[]): string => ([['nat', LAN_CHAINS.nat], ['filter', LAN_CHAINS.input]] as const).flatMap(([name, chain]): string[] => [
    `*${name}`, `:${chain} - [0:0]`,
    ...lanRules(passages).filter(({table}: Rule): boolean => table === name).map(({rule}: Rule): string => `-A ${chain} ${rule.join(' ')}`),
    'COMMIT', ''
]).join('\n')

/**
 * Where the system looks at them: before the ports that lead to the server
 */
export const LAN_JUMPS: readonly Rule[] = [
    {table: 'nat', chain: 'PREROUTING', rule: ['-j', LAN_CHAINS.nat], first: true},
    {table: 'filter', chain: 'INPUT', rule: ['-j', LAN_CHAINS.input], first: true}
]
