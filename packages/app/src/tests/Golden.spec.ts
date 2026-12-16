import {after, describe, it} from 'node:test'
import assert from 'node:assert'
import {Container} from 'lakutata'
import {readFileSync} from 'node:fs'
import {ClusterSpec} from '../components/ClusterSpec.js'
import {clusterOptions} from '../config/cluster.js'
import {ARCHITECTURES, dnsmasqArguments, dnsmasqHosts, type HostFacts, type MachinePlan, planMachines, qemuArguments} from '../lib/machine.js'
import type {NodeRecord, VmNode} from '../lib/nodes.js'
import {renderSeed, type Seed} from '../lib/seed.js'

/**
 * What is generated for an environment, recorded: the program first, then an argument on each line. A change here reaches
 * the clusters that exist: make it on purpose, and update the files with it
 */
const GOLDEN: URL = new URL('../../fixtures/golden/', import.meta.url)

const CASES: { name: string, nodes: number, env: Record<string, string>, facts: HostFacts }[] = [
    {name: 'default', nodes: 2, env: {}, facts: {architecture: 'aarch64', kvm: true, vhostNet: true}},
    {name: 'tcg-single', nodes: 1, env: {NODE_CPUS: ''}, facts: {architecture: 'aarch64', kvm: false, vhostNet: false}},
    {
        name: 'custom-x86',
        nodes: 3,
        env: {
            GUEST_ARCH: 'x86_64', NET_PREFIX: '10.99.7', NET_DOMAIN: 'lab.example', SEED_PORT: '8100', API_PORT: '7443',
            K3S_VERSION: 'v1.36.1+k3s2', VHOST: 'on', NODE_MEM: '3072', NODE_CPUS: '4'
        },
        facts: {architecture: 'aarch64', kvm: false, vhostNet: true}
    }
]

/**
 * The nodes of a new cluster
 */
const nodesOf = (spec: ClusterSpec, count: number): VmNode[] => Array.from({length: count}, (_: unknown, position: number): VmNode => ({
    name: `node${position + 1}`,
    kind: 'vm',
    role: position ? 'agent' : 'server',
    architecture: 'aarch64',
    installation: 'pending',
    vm: {index: position + 1, slot: position + 1, cpus: spec.nodeCpus, memory: spec.nodeMemory, disk: spec.nodeDisk},
    added: {at: '2026-12-14T00:00:00Z', by: {kind: 'supervisor'}}
}))

describe('The command lines and the seeds', (): void => {
    const container: Container = new Container()

    after((): Promise<void> => container.destroy())

    for (const {name, env, facts, nodes: count} of CASES) {
        const golden = (file: string): string => readFileSync(new URL(`${name}/${file}`, GOLDEN), 'utf8')

        it(`${name}: the command lines`, async (): Promise<void> => {
            const spec: ClusterSpec = await container.build(ClusterSpec, clusterOptions(env))
            const plan: MachinePlan = planMachines(spec, facts)
            assert.deepStrictEqual(['dnsmasq', ...dnsmasqArguments(spec), ''], golden('dnsmasq.argv').split('\n'))
            assert.strictEqual(dnsmasqHosts(spec, nodesOf(spec, count)), golden('dnsmasq.hosts'))
            for (const node of nodesOf(spec, count)) assert.deepStrictEqual(
                [ARCHITECTURES[plan.architecture].qemu, ...qemuArguments(spec, plan, node), ''],
                golden(`${node.name}.argv`).split('\n')
            )
        })

        it(`${name}: the seeds`, async (): Promise<void> => {
            const spec: ClusterSpec = await container.build(ClusterSpec, clusterOptions(env))
            for (const {name: node} of nodesOf(spec, count)) {
                const seed: Seed = renderSeed(spec, node, nodesOf(spec, count), 'ssh-ed25519 AAAAgoldenPublicKeyPlaceholder k3nest-dev')
                for (const [file, content] of Object.entries(seed)) assert.strictEqual(content, golden(`seed/${node}/${file}`), `${node}/${file}`)
            }
        })
    }
})
