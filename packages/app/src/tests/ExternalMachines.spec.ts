import {afterEach, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {mkdtempSync, rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {Component, Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import type {MachineOrder, NodeRole, Operation, Plan} from 'shared'
import {ClusterSpec} from '../components/ClusterSpec.js'
import {ExternalMachines, joinSteps} from '../components/ExternalMachines.js'
import {NodeRegistry} from '../components/NodeRegistry.js'
import {Operations} from '../components/Operations.js'
import type {MachineFacts} from '../lib/external.js'
import type {NodeRecord} from '../lib/nodes.js'
import type {StepContext} from '../lib/operations.js'

describe('Removing a machine of somebody from the network', (): void => {
    let container: Container
    let machines: ExternalMachines
    let tailnet: object | undefined
    let deleted: string[]
    let admitted: number
    let control: () => void
    let said: string[]

    beforeEach(async (): Promise<void> => {
        tailnet = {address: '100.64.0.3', nodeKey: 'nodekey:x'}
        deleted = []
        admitted = 0
        said = []
        control = (): void => undefined
        class Quiet extends Component {
            public define = (): void => undefined

            public admit = async (): Promise<void> => void admitted++

            public run = (): never => assert.fail('the machine is not touched')

            public runAsRoot = this.run

            public get = (): object => ({name: 'lan-box', kind: 'external', role: 'agent', external: {host: '192.168.1.20', port: 22, ...tailnet ? {tailnet: tailnet} : {}}})

            public recordTailnet = async (_name: string, value: object | undefined): Promise<void> => void (tailnet = value)

            public readonly settings: object = {url: 'https://hs.example', name: 'k3nest'}

            public server = async (): Promise<object> => ({
                memberWithKey: async (key: string): Promise<object> => {
                    control()
                    return {id: key}
                },
                remove: async (id: string): Promise<void> => void deleted.push(id)
            })
        }
        container = new Container()
        await container.registerNamed('log', Logger, {level: 'silent'})
        await container.registerNamed('spec', ClusterSpec, {storage: '/nowhere'})
        for (const name of ['registry', 'nodeAccess', 'provisioner', 'k3sReleases', 'kubernetes', 'kubeconfig', 'clusterNodes', 'operations', 'secrets', 'tailnet', 'tailnetRouter']) await container.registerNamed(name, Quiet)
        machines = await container.set(ExternalMachines, {})
    })

    afterEach(async (): Promise<void> => container.destroy())

    const context = (): StepContext => ({node: 'lan-box', signal: new AbortController().signal, log: (line: string): void => void said.push(line)}) as unknown as StepContext

    it('lets it pass no more, and deletes the member', async (): Promise<void> => {
        await machines.leaveTailnet(context())
        assert.deepStrictEqual([deleted, tailnet, admitted, said], [['nodekey:x'], undefined, 1, []])
    })

    it('is not held up by a control server that does not answer', async (): Promise<void> => {
        control = (): void => {
            throw new Error('no answer in 15 seconds')
        }
        await machines.leaveTailnet(context())
        assert.deepStrictEqual([deleted, tailnet, admitted], [[], undefined, 1], 'it passes no more all the same')
        assert.match(said[0]!, /the control server still knows it: no answer in 15 seconds/)
    })
})

/**
 * A set of changes adds several machines of somebody: what becomes of the others when one of them cannot be added
 */
describe('Adding several machines of somebody', (): void => {
    const BY: Operation['by'] = {kind: 'user', name: 'ada'}
    let directory: string
    let container: Container
    let machines: Machines
    let registry: NodeRegistry
    let operations: Operations

    class Machines extends ExternalMachines {
        public add(name: string, role: NodeRole, founds: boolean, after: string[] = []): Promise<Operation> {
            const order: MachineOrder = {name: name, role: role, host: '192.0.2.7', port: 22, hostKey: 'AAAA', user: 'root', password: 'p'}
            return this.enlist(order, {steps: joinSteps(founds)} as Plan, {arch: ['x86_64'], machine_id: [name]} as unknown as MachineFacts, BY, after)
        }
    }

    const names = (): string[] => registry.nodes.map(({name}: NodeRecord): string => name)

    beforeEach(async (): Promise<void> => {
        directory = mkdtempSync(path.join(tmpdir(), 'k3n-'))
        container = new Container()
        class Quiet extends Component {
            public ensure = async (): Promise<void> => undefined

            public version = async (): Promise<string> => 'v1'

            public visit = async (): Promise<never> => {
                throw new Error('connection refused')
            }

            public redact = (text: string): string => text

            public refresh = async (): Promise<void> => undefined
        }
        await container.registerNamed('log', Logger, {level: 'silent'})
        await container.registerNamed('spec', ClusterSpec, {storage: directory})
        for (const name of ['nodeAccess', 'provisioner', 'k3sReleases', 'kubernetes', 'kubeconfig', 'clusterNodes', 'secrets', 'tailnet', 'tailnetRouter']) await container.registerNamed(name, Quiet)
        await container.registerNamed('registry', NodeRegistry)
        await container.registerNamed('operations', Operations, {progressInterval: 1})
        registry = await container.get<NodeRegistry>('registry')
        operations = await container.get<Operations>('operations')
        await registry.create()
        await operations.load()
        machines = await container.set(Machines, {})
    })

    afterEach(async (): Promise<void> => {
        await operations.stop()
        await container.destroy()
        rmSync(directory, {recursive: true})
    })

    it('lets go of the ones that wait when the first one cannot be added', async (): Promise<void> => {
        const first: Operation = await machines.add('one', 'server', true)
        const second: Operation = await machines.add('two', 'agent', false, [first.id])
        assert.strictEqual((await operations.settled(first.id)).state, 'failed')
        for (let i: number = 0; i < 100 && second.state === 'queued'; i++) await new Promise((resolve): unknown => setTimeout(resolve, 5))
        assert.deepStrictEqual([second.state, second.waitingFor?.code, second.cancellable], ['interrupted', 'WAIT_BEFORE', true])
        await operations.decide(second.id, 'cancel')
        assert.strictEqual((await operations.settled(second.id)).state, 'cancelled')
        //Nothing was done to it: it is as if it had never been named. The one that failed stays, for a person to remove
        assert.deepStrictEqual([names(), operations.of('two'), registry.get('one').failure?.code !== undefined], [['one'], undefined, true])
    })
})
