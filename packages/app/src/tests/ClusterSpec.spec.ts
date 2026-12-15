import {after, describe, it} from 'node:test'
import assert from 'node:assert'
import {Container} from 'lakutata'
import {ClusterSpec} from '../components/ClusterSpec.js'
import {clusterOptions} from '../config/cluster.js'
import {findChecksum} from '../lib/download.js'
import {planMachines} from '../lib/machine.js'

describe('ClusterSpec', (): void => {
    const container: Container = new Container()

    const build = (env: Record<string, string>): Promise<ClusterSpec> => container.build(ClusterSpec, clusterOptions(env))

    after((): Promise<void> => container.destroy())

    it('refuses the values that mean nothing, or something else to a shell', async (): Promise<void> => {
        const refused: Record<string, string>[] = [
            {NODES: '0'}, {NODES: '100'}, {NODES: 'two'}, {NODES: '1.5'},
            {GUEST_ARCH: 'arm64'}, {VHOST: 'yes'}, {NODE_DISK: '20 GB'}, {SEED_PORT: '0x'}, {API_PORT: '70000'},
            {NET_PREFIX: '10.89'}, {NET_PREFIX: '10.89.256'}, {NET_PREFIX: '10.89.0.0'},
            {NET_DOMAIN: 'a b'}, {NET_DOMAIN: '$(id)'}, {NET_DOMAIN: 'a..b'},
            {K3S_VERSION: 'latest'}, {K3S_VERSION: "v1.37.3'; id; '"}, {K3S_VERSION: 'v1.37.3\nid'},
            {STORAGE: 'storage'}, {STORAGE: '/a,b'},
            {POD_CIDR: '10.42.0.0'}, {POD_CIDR: '10.42.0.0/24'}, {POD_CIDR: '10.42.3.0/16'}, {SERVICE_CIDR: '10.43.0.0/8'}, {HTTP_PORT: '-1'},
            //Addresses in common
            {POD_CIDR: '10.43.0.0/16'}, {NET_PREFIX: '10.42.7'}, {SERVICE_CIDR: '100.96.0.0/12'},
            //What reaches the nodes in registries.yaml
            {IMAGE_CACHE_SIZE: '-1'}, {IMAGE_CACHE_SIZE: '1.5'}, {IMAGE_CACHE_PORT: '8000'}, {IMAGE_CACHE_PORT: '53'},
            {IMAGE_CACHE_REGISTRIES: 'docker.io,"x"'}, {IMAGE_CACHE_REGISTRIES: 'localhost'}, {IMAGE_CACHE_REGISTRIES: 'docker.io,,quay.io'}, {IMAGE_CACHE_REGISTRIES: 'docker.io\nid'}
        ]
        for (const env of refused) await assert.rejects(build(env), JSON.stringify(env))
    })

    it('has an image cache for the usual registries, or none', async (): Promise<void> => {
        const usual: ClusterSpec = await build({})
        assert.deepStrictEqual([usual.cacheSize, usual.cachePort, usual.cacheEndpoint, usual.cachedRegistries], [20, 5000, 'http://10.89.0.1:5000', ['docker.io', 'registry.k8s.io', 'ghcr.io', 'quay.io']])
        assert.deepStrictEqual((await build({IMAGE_CACHE_REGISTRIES: 'docker.io, registry.example.com:5000'})).cachedRegistries, ['docker.io', 'registry.example.com:5000'])
        assert.deepStrictEqual((await build({IMAGE_CACHE_SIZE: '0'})).cachedRegistries, [])
    })

    it('uses KVM only for guests of the architecture of the host', async (): Promise<void> => {
        const facts = {architecture: 'aarch64', kvm: true, vhostNet: true} as const
        assert.deepStrictEqual(planMachines(await build({}), facts), {architecture: 'aarch64', kvm: true, vhostNet: true})
        assert.deepStrictEqual(planMachines(await build({GUEST_ARCH: 'x86_64'}), facts), {architecture: 'x86_64', kvm: false, vhostNet: false})
        assert.deepStrictEqual(planMachines(await build({VHOST: 'off'}), facts), {architecture: 'aarch64', kvm: true, vhostNet: false})
    })

    it('finds the checksum of an image', (): void => {
        const sum = (digit: string): string => digit.repeat(64)
        const sums: string = `${sum('a')} *noble-server-cloudimg-amd64.img.manifest\n${sum('b')} *noble-server-cloudimg-amd64.img\n${sum('c')}  other.img\n`
        assert.strictEqual(findChecksum(sums, 'noble-server-cloudimg-amd64.img'), sum('b'))
        assert.strictEqual(findChecksum(sums, 'other.img'), sum('c'))
        assert.strictEqual(findChecksum(sums, 'noble-server-cloudimg-arm64.img'), undefined)
    })
})
