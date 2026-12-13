import {after, describe, it} from 'node:test'
import assert from 'node:assert'
import {Container} from 'lakutata'
import {readFileSync} from 'node:fs'
import {ClusterSpec} from '../components/ClusterSpec.js'
import {clusterOptions} from '../config/Config.js'
import {ARCHITECTURES, dnsmasqArguments, type HostFacts, type MachinePlan, planMachines, qemuArguments} from '../lib/machine.js'
import {renderSeed, type Seed} from '../lib/seed.js'

/**
 * What is generated for an environment. The command lines were recorded from the shell prototype, with programs standing in
 * for QEMU and dnsmasq, that wrote their arguments: the program first, then an argument on each line. A change here reaches
 * the clusters that exist: make it on purpose, and update the files with it
 */
const GOLDEN: URL = new URL('../../fixtures/golden/', import.meta.url)

const CASES: { name: string, env: Record<string, string>, facts: HostFacts }[] = [
    {name: 'default', env: {}, facts: {architecture: 'aarch64', kvm: true, vhostNet: true}},
    {name: 'tcg-single', env: {NODES: '1', NODE_CPUS: ''}, facts: {architecture: 'aarch64', kvm: false, vhostNet: false}},
    {
        name: 'custom-x86',
        env: {
            GUEST_ARCH: 'x86_64', NODES: '3', NET_PREFIX: '10.99.7', NET_DOMAIN: 'lab.example', SEED_PORT: '8100', API_PORT: '7443',
            K3S_VERSION: 'v1.36.1+k3s2', VHOST: 'on', NODE_MEM: '3072', NODE_CPUS: '4'
        },
        facts: {architecture: 'aarch64', kvm: false, vhostNet: true}
    }
]

describe('The command lines and the seeds', (): void => {
    const container: Container = new Container()

    after((): Promise<void> => container.destroy())

    for (const {name, env, facts} of CASES) {
        const golden = (file: string): string => readFileSync(new URL(`${name}/${file}`, GOLDEN), 'utf8')

        it(`${name}: the command lines`, async (): Promise<void> => {
            const spec: ClusterSpec = await container.build(ClusterSpec, clusterOptions(env))
            const plan: MachinePlan = planMachines(spec, facts)
            assert.deepStrictEqual(['dnsmasq', ...dnsmasqArguments(spec), ''], golden('dnsmasq.argv').split('\n'))
            for (const index of spec.indices) assert.deepStrictEqual(
                [ARCHITECTURES[plan.architecture].qemu, ...qemuArguments(spec, plan, index), ''],
                golden(`node${index}.argv`).split('\n')
            )
        })

        it(`${name}: the seeds`, async (): Promise<void> => {
            const spec: ClusterSpec = await container.build(ClusterSpec, clusterOptions(env))
            for (const index of spec.indices) {
                const seed: Seed = renderSeed(spec, index, 'ssh-ed25519 AAAAgoldenPublicKeyPlaceholder k3nest-dev')
                for (const [file, content] of Object.entries(seed)) assert.strictEqual(content, golden(`seed/node${index}/${file}`), `node${index}/${file}`)
            }
        })
    }
})
