import {afterEach, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import type {Operation} from 'shared'
import {ClusterSpec} from '../components/ClusterSpec.js'
import {NodeRegistry} from '../components/NodeRegistry.js'
import {type ClusterRecord, freeSlot, type MachineSize, type NodeRecord, type VmNode} from '../lib/nodes.js'
import {populate} from './fixtures/populate.js'

const BY: Operation['by'] = {kind: 'command'}

const SIZE: MachineSize = {cpus: 1, memory: 1024, disk: '10G'}

describe('NodeRegistry', (): void => {
    let directory: string
    const containers: Container[] = []

    /**
     * The registry of a container started with some options, on the same storage each time
     */
    async function registry(options: Record<string, string | number> = {}): Promise<NodeRegistry> {
        const container: Container = new Container()
        containers.push(container)
        await container.registerNamed('log', Logger, {level: 'silent'})
        await container.registerNamed('spec', ClusterSpec, {storage: directory, ...options, given: Object.keys(options)})
        const built: NodeRegistry = await container.set(NodeRegistry)
        await built.load()
        return built
    }

    const none: ReadonlySet<string> = new Set()

    const names = ({nodes}: NodeRegistry): string[] => nodes.map(({name}: NodeRecord): string => name)

    beforeEach((): void => void (directory = mkdtempSync(path.join(tmpdir(), 'k3n-'))))

    afterEach(async (): Promise<void> => {
        for (const container of containers.splice(0)) await container.destroy()
        rmSync(directory, {recursive: true})
    })

    it('begins empty, and keeps what people put in it', async (): Promise<void> => {
        const first: NodeRegistry = await registry({nodeMemory: 3072})
        assert.strictEqual(first.exists, false)
        await first.create()
        assert.deepStrictEqual([first.exists, first.nodes, first.server], [true, [], undefined])
        for (const role of ['server', 'agent', 'agent'] as const) await first.add({...SIZE, memory: 3072}, role, 'aarch64', BY, none)
        assert.deepStrictEqual(first.vms.map(({name, role, installation, vm}: VmNode): unknown[] => [name, role, installation, vm.memory]), [
            ['node1', 'server', 'pending', 3072], ['node2', 'agent', 'pending', 3072], ['node3', 'agent', 'pending', 3072]
        ])
        //The options are for new nodes: they change none that is there
        const second: NodeRegistry = await registry({nodeMemory: 1024})
        assert.deepStrictEqual(second.nodes, first.nodes)
    })

    it('never gives a name twice, but an address', async (): Promise<void> => {
        const list: NodeRegistry = await registry()
        await populate(list, 2)
        assert.strictEqual((await list.add(SIZE, 'agent', 'aarch64', BY, none)).name, 'node3')
        await list.forget('node3')
        const node: VmNode = await list.add(SIZE, 'agent', 'aarch64', BY, none)
        assert.deepStrictEqual([node.name, node.vm.slot], ['node4', 4])
        //Also after a restart, when the last one is gone
        await list.forget('node4')
        const again: NodeRegistry = await registry()
        assert.deepStrictEqual(again.nextNames(2, none), ['node5', 'node6'])
        assert.strictEqual((await again.add(SIZE, 'agent', 'aarch64', BY, none)).name, 'node5')
        //Somebody has made a Node by the next name
        assert.deepStrictEqual(again.nextNames(2, new Set(['node6', 'node8'])), ['node7', 'node9'])
        assert.strictEqual((await again.add(SIZE, 'agent', 'aarch64', BY, new Set(['node6']))).name, 'node7')
    })

    it('uses the addresses again only when the numbers run out', (): void => {
        const at = (slot: number): NodeRecord => ({kind: 'vm', vm: {slot: slot}} as NodeRecord)
        assert.strictEqual(freeSlot(7, [at(1), at(2)]), 7)
        assert.strictEqual(freeSlot(190, [at(1), at(2)]), 3)
        assert.strictEqual(freeSlot(7, [at(1), at(7)]), 2)
        assert.strictEqual(freeSlot(500, Array.from({length: 189}, (_: unknown, position: number): NodeRecord => at(position + 1))), undefined)
    })

    it('makes the changes one after the other, and keeps the former file', async (): Promise<void> => {
        const list: NodeRegistry = await registry()
        await populate(list, 2)
        const added: NodeRecord[] = await Promise.all([1, 2, 3].map((): Promise<NodeRecord> => list.add(SIZE, 'agent', 'aarch64', BY, none)))
        assert.deepStrictEqual(added.map(({name}: NodeRecord): string => name), ['node3', 'node4', 'node5'])
        const written = (file: string): ClusterRecord => JSON.parse(readFileSync(file, 'utf8')) as ClusterRecord
        assert.deepStrictEqual(written(list.file).nodes, list.nodes)
        assert.strictEqual(written(`${list.file}.bak`).nodes.length, 4)
    })

    it('keeps what was there when a change cannot be written', async (): Promise<void> => {
        const list: NodeRegistry = await registry()
        await populate(list, 2)
        rmSync(`${directory}/cluster`, {recursive: true})
        await assert.rejects(list.forget('node2'))
        assert.deepStrictEqual(names(list), ['node1', 'node2'])
        mkdirSync(`${directory}/cluster`)
        await list.forget('node2')
        assert.deepStrictEqual(names(await registry()), ['node1'])
    })

    it('records how far an installation is', async (): Promise<void> => {
        const list: NodeRegistry = await registry()
        await populate(list, 2)
        await list.recordInstallation('node2', 'pending', {code: 'E_COPY', raw: 'no space left'})
        assert.deepStrictEqual((await registry()).get('node2').failure, {code: 'E_COPY', raw: 'no space left'})
        await list.recordInstallation('node2', 'complete')
        const {installation, failure} = (await registry()).get('node2')
        assert.deepStrictEqual([installation, failure], ['complete', undefined])
        assert.throws((): unknown => list.get('node7'), {errno: 'E_NODE_UNKNOWN'})
    })

    it('refuses another network than the one the cluster was made with, and names the option', async (): Promise<void> => {
        await populate(await registry({netPrefix: '10.99.7'}), 2)
        await assert.rejects(registry({netPrefix: '10.89.0'}), {errno: 'E_SETUP', message: /NET_PREFIX=10\.99\.7, which cannot be changed, and NET_PREFIX is 10\.89\.0 now/})
        //Where nobody says it, the cluster knows
        assert.strictEqual((await registry()).addressOf((await registry()).get('node1')), '10.99.7.11')
        await assert.rejects(registry({netPrefix: '10.99.7', podRange: '10.50.0.0/16'}), /POD_CIDR=10\.42\.0\.0\/16/)
        await assert.rejects(registry({netPrefix: '10.99.7', serviceRange: '10.51.0.0/16'}), /SERVICE_CIDR/)
        await assert.rejects(registry({netPrefix: '10.99.7', netDomain: 'lab.example'}), /NET_DOMAIN/)
        await registry({netPrefix: '10.99.7'})
    })

    it('takes other addresses as long as there is no node, from the options or a person', async (): Promise<void> => {
        await (await registry()).create()
        const list: NodeRegistry = await registry({podRange: '10.50.0.0/16'})
        assert.strictEqual(list.network.pods, '10.50.0.0/16')
        await list.setNetwork({...list.network, services: '10.60.0.0/16'})
        await assert.rejects(list.setNetwork({...list.network, services: '10.50.0.0/16'}), {errno: 'E_SETUP', message: /addresses in common/})
        assert.deepStrictEqual((await registry()).network, {prefix: '10.89.0', domain: 'k3nest.internal', pods: '10.50.0.0/16', services: '10.60.0.0/16'})
        await list.add(SIZE, 'server', 'aarch64', BY, none)
        await assert.rejects(list.setNetwork({...list.network, pods: '10.70.0.0/16'}), {errno: 'E_REFUSED'})
        await list.setNetwork(list.network)
    })

    it('guesses nothing when the list is gone or damaged', async (): Promise<void> => {
        mkdirSync(`${directory}/nodes/node2`, {recursive: true})
        writeFileSync(`${directory}/nodes/node2/disk.qcow2`, '')
        await assert.rejects(registry(), {errno: 'E_SETUP', message: /nodes\.json is missing, but there are disks of nodes: node2/})
        rmSync(`${directory}/nodes`, {recursive: true})
        const list: NodeRegistry = await registry()
        await populate(list, 2)
        for (const content of ['', '{"version": 1', '{"version": 2}', '{"version": 1, "nextIndex": 3, "created": {}, "network": {}, "nodes": [{"name": "../x"}]}']) {
            writeFileSync(list.file, content)
            await assert.rejects(registry(), {errno: 'E_SETUP', message: /cannot be used: .*The former version is in .*\.bak/})
            assert.strictEqual(readFileSync(list.file, 'utf8'), content)
        }
        assert.ok(!existsSync(`${list.file}.tmp`))
    })
})
