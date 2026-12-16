import {afterEach, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {Component, Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {ClusterSpec} from '../components/ClusterSpec.js'
import {ExternalMachines} from '../components/ExternalMachines.js'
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
        for (const name of ['registry', 'nodeAccess', 'provisioner', 'k3sReleases', 'kubernetes', 'clusterNodes', 'operations', 'tailnet', 'tailnetRouter']) await container.registerNamed(name, Quiet)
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
