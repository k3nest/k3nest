import type {NodeView} from 'shared'

/**
 * What an address of a node is: the public one of its machine, one of a network nobody else sees, a host name, or the one the nodes of
 * the cluster reach each other at
 */
export type AddressKind = 'public' | 'lan' | 'host' | 'cluster'

export interface NodeAddress {
    kind: AddressKind
    value: string
}

/**
 * The ranges that are not on the internet, 100.64.0.0/10 of the providers among them
 */
const PRIVATE: RegExp = /^(10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./

const IPV4: RegExp = /^\d{1,3}(\.\d{1,3}){3}$/

/**
 * The addresses of a node, the one other devices reach it at first: what somebody typed for an external machine, which has no other until
 * it has joined, or what a virtual machine was given in the local network, as long as it works there
 */
export function addressesOf({address, external, lan}: Pick<NodeView, 'address' | 'external' | 'lan'>): NodeAddress[] {
    if (!external) return [...lan?.active ? [{kind: 'lan' as const, value: lan.address}] : [], {kind: 'cluster', value: address}]
    const typed: NodeAddress = {kind: !IPV4.test(external.host) ? 'host' : PRIVATE.test(external.host) ? 'lan' : 'public', value: external.host}
    return external.tailnet ? [typed, {kind: 'cluster', value: external.tailnet}] : [typed]
}
