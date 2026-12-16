import {after, before, describe, it} from 'node:test'
import assert from 'node:assert'
import {Component, Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {mkdtempSync, rmSync, statSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {parse, stringify} from 'yaml'
import {ClusterApi} from '../components/ClusterApi.js'
import {ClusterRoles} from '../components/ClusterRoles.js'
import {Rights} from '../components/Rights.js'
import {ClusterSpec} from '../components/ClusterSpec.js'
import {NodeRegistry} from '../components/NodeRegistry.js'
import {OutsideConnection} from '../components/OutsideConnection.js'
import {readOutsideKubeconfig} from '../lib/kube/kubeconfig.js'
import {FakeKube} from './fixtures/kube/FakeKube.js'
import {fillSmall} from './fixtures/kube/samples.js'

const signal: AbortSignal = new AbortController().signal

/**
 * An empty k3nest that is connected to a cluster it did not make
 */
describe('A cluster that k3nest did not make', {timeout: 60000}, (): void => {
    let kube: FakeKube
    let kubeconfig: string
    let storage: string
    const containers: Container[] = []

    const changed = (change: (file: { clusters: { cluster: Record<string, unknown> }[], users: { user: Record<string, unknown> }[] }) => void): string => {
        const file = parse(kubeconfig)
        change(file)
        return stringify(file)
    }

    const open = async (): Promise<{ connection: OutsideConnection, api: ClusterApi, registry: NodeRegistry, front: { outside?: string } }> => {
        const container: Container = new Container()
        containers.push(container)
        class Shutdown extends Component {
            public readonly stopping: boolean = false
        }
        class Front extends Component {
            public outside: string | undefined
        }
        await container.registerNamed('log', Logger, {level: 'silent'})
        await container.registerNamed('spec', ClusterSpec, {storage: storage})
        await container.registerNamed('shutdown', Shutdown)
        await container.registerNamed('front', Front)
        await container.registerNamed('registry', NodeRegistry)
        await container.registerNamed('rights', Rights, {file: `${storage}/ui/rights.json`})
        await container.registerNamed('clusterRoles', ClusterRoles)
        await container.registerNamed('clusterApi', ClusterApi, {address: '10.89.0.11', kubeconfig: `${storage}/cluster/kubeconfig`, retryInterval: 20, checkInterval: 50})
        await container.registerNamed('connection', OutsideConnection, {timeout: 2000})
        return {connection: await container.get('connection'), api: await container.get('clusterApi'), registry: await container.get('registry'), front: await container.get('front') as unknown as { outside?: string }}
    }

    before(async (): Promise<void> => {
        storage = mkdtempSync(path.join(tmpdir(), 'k3n-'))
        kube = await new FakeKube().start()
        fillSmall(kube)
        const file = parse(kube.kubeconfig)
        file.clusters[0].cluster.server = `https://127.0.0.1:${kube.port}`
        kubeconfig = stringify(file)
    })

    after(async (): Promise<void> => {
        for (const container of containers) await container.destroy()
        await kube.stop()
        rmSync(storage, {recursive: true})
    })

    it('is connected with its kubeconfig, and stays so after a start', async (): Promise<void> => {
        const {connection, api, registry, front} = await open()
        const address: string = await connection.connect(kubeconfig, signal)
        assert.strictEqual(address, `127.0.0.1:${kube.port}`)
        await api.ready(AbortSignal.timeout(5000))
        assert.deepStrictEqual([registry.outside, front.outside, api.outsideAddress], [true, address, address])
        assert.ok((await api.asSupervisor().list('/api/v1/nodes')).items.length)
        assert.strictEqual(statSync(`${storage}/cluster/connection.json`).mode & 0o777, 0o600)
        await assert.rejects(connection.connect(kubeconfig, signal), {errno: 'E_REFUSED'}, 'a container is for one cluster')
        const later = await open()
        await later.connection.load()
        await later.api.ready(AbortSignal.timeout(5000))
        assert.strictEqual(later.registry.outside, true)
    })

    it('is refused with what cannot work, and without a word of what is in it', (): void => {
        const cases: [string, Parameters<typeof changed>[0]][] = [
            ['insecure', ({clusters}): void => void (clusters[0].cluster['insecure-skip-tls-verify'] = true)],
            ['program', ({users}): void => void (users[0].user = {exec: {command: 'aws'}})],
            ['files', ({users}): void => void (users[0].user = {'client-certificate': '/home/me/crt', 'client-key': '/home/me/key'})],
            ['credentials', ({users}): void => void (users[0].user = {})],
            ['server', ({clusters}): void => void (clusters[0].cluster.server = 'http://x:8080')],
            ['damaged', ({users}): void => void (users[0].user['client-key-data'] = 'aGVsbG8=')]
        ]
        for (const [what, change] of cases) assert.throws((): unknown => readOutsideKubeconfig(changed(change)), (error: Error & { errno?: string }): boolean => error.errno === 'E_KUBECONFIG' && error.message.endsWith(what), what)
        assert.throws((): unknown => readOutsideKubeconfig('a: [secret'), (error: Error): boolean => !error.message.includes('secret'))
        const {token, host, port} = readOutsideKubeconfig(changed(({clusters, users}): void => {
            users[0].user = {token: 'abc.def'}
            clusters[0].cluster.server = 'https://k8s.example.org'
        }))
        assert.deepStrictEqual([token, host, port], ['abc.def', 'k8s.example.org', 443])
    })
})
