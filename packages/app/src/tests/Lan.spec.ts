import {afterEach, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {Component, Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {LAN_ADDRESS} from 'shared/lan'
import {ClusterSpec} from '../components/ClusterSpec.js'
import {LanAddresses} from '../components/LanAddresses.js'
import {NodeRegistry} from '../components/NodeRegistry.js'
import {isReserved, type LanInterface, lanInterfacesOf, type LanPassage, lanRules, lanTables} from '../lib/lan.js'

const LAN: LanInterface = {interface: 'eth1', subnet: '192.168.1.0/24', own: '192.168.1.48', internal: false}

describe('The local network', (): void => {
    it('is what Docker gave to the container, not what k3nest made there', (): void => {
        const link = (ifname: string, kind: string | undefined, ...addresses: [string, number][]) => ({ifname: ifname, ...kind ? {linkinfo: {info_kind: kind}} : {}, addr_info: addresses.map(([local, prefixlen]) => ({local: local, prefixlen: prefixlen}))})
        assert.deepStrictEqual(lanInterfacesOf(JSON.stringify([
            link('lo', undefined, ['127.0.0.1', 8]), link('eth0', 'veth', ['172.17.0.2', 16]), link('eth1', 'macvlan', ['192.168.1.48', 24], ['192.168.1.51', 32]),
            link('k3br0', 'bridge', ['10.89.0.1', 24]), link('k3tap1', 'tun'), link('tailscale0', 'tun', ['100.64.0.4', 32]), {}
        ])), [{interface: 'eth0', subnet: '172.17.0.0/16', own: '172.17.0.2', internal: true}, LAN])
    })

    it('has addresses that are for no machine', (): void => {
        assert.deepStrictEqual(['192.168.1.0', '192.168.1.255', '192.168.1.48', '192.168.1.51'].map((address: string): boolean => isReserved(address, LAN)), [true, true, true, false])
        assert.deepStrictEqual(['192.168.1.51', '256.1.1.1', '192.168.1', '192.168.1.51.', '192.168.1.51/24', '-192.168.1.51'].map((address: string): boolean => LAN_ADDRESS.test(address)), [true, false, false, false, false, false])
    })

    it('never comes to the ports of k3nest itself through the address of a machine', (): void => {
        const rules = lanRules([{interface: 'eth1', address: '192.168.1.51', machine: '10.89.0.13'}])
        assert.deepStrictEqual(rules.map(({table, rule}): string => `${table} ${rule.join(' ')}`), [
            'nat ! -i k3br0 -d 192.168.1.51 -p tcp -m multiport ! --dports 22,2379:2381,6443,10248:10260 -j DNAT --to-destination 10.89.0.13',
            'nat ! -i k3br0 -d 192.168.1.51 -p udp -m multiport ! --dports 8472 -j DNAT --to-destination 10.89.0.13',
            'nat -d 192.168.1.51 -j ACCEPT',
            'filter -d 192.168.1.51 -p icmp -j ACCEPT',
            'filter -d 192.168.1.51 -j REJECT'
        ])
        //Both tables are replaced as a whole, also by nothing
        assert.deepStrictEqual(lanTables([{interface: 'eth1', address: '192.168.1.51', machine: '10.89.0.13'}]).split('\n').filter((line: string): boolean => !line.startsWith('-A')), ['*nat', ':K3NEST-LAN - [0:0]', 'COMMIT', '', '*filter', ':K3NEST-LAN-IN - [0:0]', 'COMMIT', ''])
        assert.strictEqual(lanTables([]), '*nat\n:K3NEST-LAN - [0:0]\nCOMMIT\n\n*filter\n:K3NEST-LAN-IN - [0:0]\nCOMMIT\n')
    })
})

describe('The addresses of the virtual machines in the local network', (): void => {
    let directory: string
    let container: Container
    let registry: NodeRegistry
    let addresses: LanAddresses
    let interfaces: LanInterface[]
    let taken: string[]
    let opened: LanPassage[][]

    let own: string | undefined

    class FakeCertificates extends Component {
        public locate = async (address: string | undefined): Promise<void> => void (own = address)
    }

    class FakeNetwork extends Component {
        public lanInterfaces = async (): Promise<LanInterface[]> => interfaces

        public isTaken = async (address: string): Promise<boolean> => taken.includes(address)

        public openLan = async (passages: LanPassage[]): Promise<void> => void opened.push(passages)
    }

    beforeEach(async (): Promise<void> => {
        directory = mkdtempSync(path.join(tmpdir(), 'k3n-'))
        interfaces = [LAN]
        taken = []
        opened = []
        container = new Container()
        await container.registerNamed('log', Logger, {level: 'silent'})
        await container.registerNamed('spec', ClusterSpec, {storage: directory})
        await container.registerNamed('registry', NodeRegistry)
        await container.registerNamed('network', FakeNetwork)
        await container.registerNamed('certificates', FakeCertificates)
        registry = await container.get<NodeRegistry>('registry')
        await registry.create()
        for (let count: number = 0; count < 2; count++) await registry.add({cpus: 1, memory: 1024, disk: '20G'}, 'agent', 'aarch64', {kind: 'command'}, new Set())
        addresses = await container.set(LanAddresses)
        await addresses.open()
    })

    afterEach(async (): Promise<void> => {
        await container.destroy()
        rmSync(directory, {recursive: true})
    })

    const last = (): string[] => (opened.at(-1) ?? []).map(({address, machine, interface: name}: LanPassage): string => `${address} ${machine} ${name}`)

    it('are set up, kept with the node, and go with it', async (): Promise<void> => {
        assert.deepStrictEqual(opened, [])
        await addresses.set('node1', '192.168.1.51')
        await addresses.set('node2', '192.168.1.52')
        assert.deepStrictEqual(last(), ['192.168.1.51 10.89.0.11 eth1', '192.168.1.52 10.89.0.12 eth1'])
        //Built again: the same node
        await registry.recordInstallation('node1', 'pending')
        assert.strictEqual(registry.vm('node1').lan, '192.168.1.51')
        await registry.forget('node2')
        await addresses.networks()
        assert.deepStrictEqual(last(), ['192.168.1.51 10.89.0.11 eth1'])
        await addresses.set('node1', undefined)
        assert.deepStrictEqual([last(), 'lan' in registry.vm('node1')], [[], false])
    })

    it('are refused where they cannot work', async (): Promise<void> => {
        taken = ['192.168.1.9']
        await addresses.set('node1', '192.168.1.51')
        const refusal = (address: string): Promise<string> => addresses.set('node2', address).then((): string => 'taken', ({errno}: { errno: string }): string => errno)
        assert.deepStrictEqual([await refusal('192.168.1.51'), await refusal('192.168.1.9'), await refusal('10.0.0.5'), await refusal('192.168.1.48'), await refusal('192.168.1.255')],
            ['E_LAN_TAKEN', 'E_LAN_TAKEN', 'E_LAN_NETWORK', 'E_LAN_RESERVED', 'E_LAN_RESERVED'])
        //Two people at the same time: both were let through, one gets it
        await assert.rejects(registry.recordLan('node2', '192.168.1.51'), {errno: 'E_LAN_TAKEN'})
        await assert.rejects(registry.add({cpus: 1, memory: 1024, disk: '20G'}, 'agent', 'aarch64', {kind: 'command'}, new Set(), '192.168.1.51'), {errno: 'E_LAN_TAKEN'})
        assert.deepStrictEqual([registry.vm('node2').lan, last()], [undefined, ['192.168.1.51 10.89.0.11 eth1']])
    })

    it('stay known while the container is not in the network, and come back with it', async (): Promise<void> => {
        await addresses.set('node1', '192.168.1.51')
        interfaces = []
        assert.deepStrictEqual(await addresses.networks(), [])
        assert.deepStrictEqual([addresses.isActive('192.168.1.51'), last(), registry.vm('node1').lan], [false, [], '192.168.1.51'])
        //Another number than before
        interfaces = [{...LAN, interface: 'eth2'}]
        assert.deepStrictEqual(await addresses.networks(), [{subnet: '192.168.1.0/24', own: '192.168.1.48', internal: false}])
        assert.deepStrictEqual([addresses.isActive('192.168.1.51'), last()], [true, ['192.168.1.51 10.89.0.11 eth2']])
        //Where the pages are, too. The network of Docker itself is none that others are in
        assert.strictEqual(own, '192.168.1.48')
        interfaces = [{...LAN, internal: true}]
        await addresses.networks()
        assert.strictEqual(own, undefined)
    })
})
