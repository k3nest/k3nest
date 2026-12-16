import {describe, it} from 'node:test'
import assert from 'node:assert'
import {CONTROL_URL, TAILNET_NAME} from 'shared/tailnet'
import {memberOf} from '../lib/headscale.js'
import {CHAINS, externalRules, isOfficialRelay, relaysOf, routesOf, statusOf, tailnetRules, tailnetRules6, upArguments} from '../lib/tailnet.js'

describe('The container in the network of the external nodes', (): void => {
    it('offers the bridge, then the pods of each virtual machine, each once and in order', (): void => {
        assert.deepStrictEqual(routesOf('10.89.0.0/24', ['10.42.10.0/24', '10.42.1.0/24', '10.42.0.0/24', '10.42.1.0/24']), ['10.89.0.0/24', '10.42.0.0/24', '10.42.1.0/24', '10.42.10.0/24'])
        assert.deepStrictEqual(routesOf('10.89.0.0/24', []), ['10.89.0.0/24'])
    })

    it('joins with the key in a file, keeps the sources, and leaves the firewall to k3nest', (): void => {
        const args: string[] = upArguments({url: 'https://hs.example', keyFile: '/run/k3nest/tailnet.key', hostname: 'k3nest-router', routes: ['10.89.0.0/24', '10.42.0.0/24']})
        assert.ok(args.includes('--auth-key=file:/run/k3nest/tailnet.key'))
        assert.ok(!args.some((arg: string): boolean => /hskey|authkey=[^f]/.test(arg)), 'no key among the arguments')
        for (const wanted of ['--snat-subnet-routes=false', '--accept-routes', '--accept-dns=false', '--netfilter-mode=off', '--advertise-routes=10.89.0.0/24,10.42.0.0/24']) assert.ok(args.includes(wanted), wanted)
    })

    it('lets nothing reach the container itself from the network but answers and ping', (): void => {
        const rules = tailnetRules('10.89.0.0/24')
        const input = rules.filter(({chain}) => chain === CHAINS.input).map(({rule}) => rule.join(' '))
        assert.deepStrictEqual(input, ['-m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT', '-p icmp -j ACCEPT', '-j REJECT'])
        assert.ok(rules.some(({chain, rule, first}) => chain === 'INPUT' && first && rule.join(' ') === `-i tailscale0 -j ${CHAINS.input}`), 'before the rules of the bridge')
        const input6 = tailnetRules6().filter(({chain}) => chain === CHAINS.input).map(({rule}) => rule.at(-1))
        assert.deepStrictEqual(input6, ['ACCEPT', 'ACCEPT', 'REJECT'], 'the UI listens on IPv6 too')
    })

    it('lets only the external nodes pass, to and from the bridge, never to SSH of a node', (): void => {
        const forward = tailnetRules('10.89.0.0/24').filter(({chain}) => chain === CHAINS.forward).map(({rule}) => rule.join(' '))
        assert.deepStrictEqual(forward, [
            '-m conntrack --ctstate ESTABLISHED,RELATED -j ACCEPT',
            '-i tailscale0 -d 10.89.0.0/24 -p tcp --dport 22 -j REJECT',
            '-o tailscale0 -m conntrack --ctstate DNAT -j ACCEPT',
            `-j ${CHAINS.external}`,
            '-j REJECT'
        ])
        assert.deepStrictEqual(externalRules([{address: '100.64.0.3', pods: '10.42.2.0/24'}, {address: '100.64.0.4'}], 'k3br0').map((rule: string[]): string => rule.join(' ')), [
            '-i tailscale0 -o k3br0 -s 100.64.0.3 -j ACCEPT',
            '-i k3br0 -o tailscale0 -d 100.64.0.3 -j ACCEPT',
            '-i tailscale0 -o k3br0 -s 10.42.2.0/24 -j ACCEPT',
            '-i k3br0 -o tailscale0 -d 10.42.2.0/24 -j ACCEPT',
            '-i tailscale0 -o k3br0 -s 100.64.0.4 -j ACCEPT',
            '-i k3br0 -o tailscale0 -d 100.64.0.4 -j ACCEPT'
        ])
        const nat = tailnetRules('10.89.0.0/24').find(({rule}) => rule.at(-1) === 'RETURN')!
        assert.deepStrictEqual(nat.rule, ['-s', '10.89.0.0/24', '-o', 'tailscale0', '-j', 'RETURN'], 'the kubelets keep their addresses')
        assert.ok(nat.first, 'before the MASQUERADE of the bridge')
    })

    it('knows the relays of Tailscale itself', (): void => {
        assert.ok(isOfficialRelay('derp1.tailscale.com'))
        assert.ok(isOfficialRelay('derp1f.tailscale.com.'))
        assert.ok(!isOfficialRelay('derp.example.com'))
        assert.ok(!isOfficialRelay('tailscale.com.example.org'))
        const relays = relaysOf(JSON.stringify({Regions: {
            900: {RegionID: 900, RegionCode: 'home', RegionName: 'Home', Nodes: [{Name: '900a', HostName: 'derp.home.example'}]},
            1: {RegionID: 1, RegionCode: 'nyc', RegionName: 'New York City', Nodes: [{Name: '1a', HostName: 'derp1.tailscale.com'}]}
        }}))
        assert.deepStrictEqual(relays.map(({code, official}) => [code, official]).sort(), [['home', false], ['nyc', true]])
        assert.deepStrictEqual(relaysOf('{}'), [])
    })

    it('reads what tailscale and headscale say', (): void => {
        const status = statusOf(JSON.stringify({BackendState: 'Running', Self: {PublicKey: 'nodekey:ab', TailscaleIPs: ['100.64.0.2', 'fd7a:115c:a1e0::2'], Online: true, HostName: 'k3nest-router'}}))
        assert.deepStrictEqual(status, {state: 'Running', nodeKey: 'nodekey:ab', addresses: ['100.64.0.2', 'fd7a:115c:a1e0::2'], online: true, hostname: 'k3nest-router'})
        assert.strictEqual(statusOf('{"BackendState":"NeedsLogin"}').state, 'NeedsLogin')
        const member = memberOf({id: '7', name: 'lan-box', givenName: 'lan-box', nodeKey: 'nodekey:cd', ipAddresses: ['100.64.0.3'], tags: ['tag:k3nest'], online: true, availableRoutes: ['10.42.2.0/24'], approvedRoutes: []})
        assert.deepStrictEqual([member.id, member.tags, member.availableRoutes, member.approvedRoutes], ['7', ['tag:k3nest'], ['10.42.2.0/24'], []])
    })

    it('takes only plain addresses and names', (): void => {
        for (const good of ['https://hs.example.org', 'http://192.168.1.5:8080', 'https://example.org/headscale']) assert.match(good, CONTROL_URL)
        for (const bad of ['ftp://x', 'https://user:pw@hs.example', 'https://hs.example/?a=b', 'https://hs example', 'https://hs.example#x']) assert.doesNotMatch(bad, CONTROL_URL)
        for (const good of ['k3nest', 'home-lab', 'k3']) assert.match(good, TAILNET_NAME)
        for (const bad of ['K3nest', 'k', '-k3', 'k3-', 'tag:k3', 'k_3']) assert.doesNotMatch(bad, TAILNET_NAME)
    })
})
