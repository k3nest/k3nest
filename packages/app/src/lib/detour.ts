/**
 * The way that packets from the local network take into the container.
 *
 * Where the interface of the container is a macvlan on a bridge of the host, as on Unraid, and the host has br_netfilter, each
 * packet from outside carries a mark of that bridge. The container has a bridge of its own, so the system looks at the mark here
 * too, takes the packet for one that has been through PREROUTING, and leaves that out: what is translated for the nodes is lost.
 * They reach neither the internet nor the local network, and nobody reaches the port of the Kubernetes API (seen on Unraid,
 * 2026-12-19). A pair of veth takes the mark off. So what comes in is led through one, before the system looks at it
 */
export interface Detour {
    /**
     * The macvlan, and what the pair has from it
     */
    interface: string
    address: string
    mtu: number

    /**
     * The two ends of the pair: packets go into the one, and come to the system out of the other
     */
    entry: string
    exit: string
}

/**
 * What the exit needs so that rp_filter 2 lets its packets through: some address. Nobody uses it
 */
export const DETOUR_ADDRESS: string = '169.254.89.1/32'

const OWN: RegExp = /^k3(?:to|in)\d+$/

interface Link {
    ifindex?: number
    ifname?: string
    address?: string
    mtu?: number
    linkinfo?: { info_kind?: string }
}

/**
 * The detours that are needed, of what `ip -d -j link show` says
 * @param text
 */
export function detoursOf(text: string): Detour[] {
    return (JSON.parse(text) as Link[]).flatMap(({ifindex, ifname, address, mtu, linkinfo}: Link): Detour[] =>
        linkinfo?.info_kind === 'macvlan' && ifindex && ifname && address && mtu
            ? [{interface: ifname, address: address, mtu: mtu, entry: `k3to${ifindex}`, exit: `k3in${ifindex}`}]
            : [])
}

/**
 * The ends of the detours that were made before
 * @param text
 */
export const detourLinksOf = (text: string): string[] => (JSON.parse(text) as Link[]).flatMap(({ifname}: Link): string[] => ifname && OWN.test(ifname) ? [ifname] : [])

/**
 * The table of nftables that leads the packets there. ARP and IPv6 go the usual way: nothing is translated for them
 * @param detours
 */
export const detourTable = (detours: readonly Detour[]): string => [
    'table netdev k3nest {',
    ...detours.map(({interface: name, entry, exit}: Detour): string =>
        `  chain ${exit} { type filter hook ingress device "${name}" priority 0; policy accept; ether type ip fwd to "${entry}"; }`),
    '}', ''
].join('\n')
