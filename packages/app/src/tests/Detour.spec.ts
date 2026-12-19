import {describe, it} from 'node:test'
import assert from 'node:assert'
import {detourLinksOf, detoursOf, detourTable} from '../lib/detour.js'

describe('The detour', (): void => {
    const link = (ifindex: number, ifname: string, kind?: string) => ({ifindex: ifindex, ifname: ifname, address: `02:42:c0:a8:01:0${ifindex}`, mtu: ifindex === 4 ? 9000 : 1500, ...kind ? {linkinfo: {info_kind: kind}} : {}})

    const links: string = JSON.stringify([link(1, 'lo'), link(2, 'eth0', 'macvlan'), link(3, 'eth1', 'veth'), link(4, 'eth2', 'macvlan'), link(5, 'k3br0', 'bridge'), link(6, 'k3tap1', 'tun'), link(7, 'k3in2', 'veth'), link(8, 'k3to2', 'veth'), {}])

    it('is for each macvlan, and for nothing else', (): void => {
        assert.deepStrictEqual(detoursOf(links), [
            {interface: 'eth0', address: '02:42:c0:a8:01:02', mtu: 1500, entry: 'k3to2', exit: 'k3in2'},
            {interface: 'eth2', address: '02:42:c0:a8:01:04', mtu: 9000, entry: 'k3to4', exit: 'k3in4'}
        ])
        //An interface of Docker itself loses the mark on its way
        assert.deepStrictEqual(detoursOf(JSON.stringify([link(2, 'eth0', 'veth'), link(5, 'k3br0', 'bridge')])), [])
    })

    it('knows its own interfaces again', (): void => assert.deepStrictEqual(detourLinksOf(links), ['k3in2', 'k3to2']))

    it('takes only IPv4', (): void => {
        assert.strictEqual(detourTable(detoursOf(links)), [
            'table netdev k3nest {',
            '  chain k3in2 { type filter hook ingress device "eth0" priority 0; policy accept; ether type ip fwd to "k3to2"; }',
            '  chain k3in4 { type filter hook ingress device "eth2" priority 0; policy accept; ether type ip fwd to "k3to4"; }',
            '}', ''
        ].join('\n'))
    })
})
