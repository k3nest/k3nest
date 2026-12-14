import {afterEach, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {Component, Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {EventEmitter} from 'node:events'
import {setTimeout as sleep} from 'node:timers/promises'
import type {KubeObject} from 'shared/health'
import {ClusterNodes} from '../components/ClusterNodes.js'
import {NodeTopics} from '../web/NodeTopics.js'
import {Topics, type TopicSource} from '../web/Topics.js'
import {FakeKubernetes} from './fixtures/FakeKubernetes.js'

const kubernetes: FakeKubernetes = new FakeKubernetes()

class FakeApi extends Component {
    public state: object = {state: 'ready', since: ''}

    public readonly pendingRights: object[] = []
}

class FakeAccess extends Component {
    public list = (path: string): Promise<KubeObject[]> => kubernetes.list(path)
}

class FakeRegistry extends Component {
    public find = (): undefined => undefined
}

class FakeMachines extends Component {
    public startedAt = (): undefined => undefined
}

class FakeSource extends Component {
    public readonly events: EventEmitter = new EventEmitter()

    public phase: string = 'starting'

    public all: object[] = [{name: 'node1'}]
}

describe('What the browsers are told about the nodes', (): void => {
    let container: Container

    beforeEach(async (): Promise<void> => {
        container = new Container()
        await container.registerNamed('log', Logger, {level: 'silent'})
        await container.registerNamed('clusterApi', FakeApi)
    })

    afterEach((): Promise<void> => container.destroy())

    it('gives everything, then the changes, until nobody listens any more', async (): Promise<void> => {
        for (const name of ['nodeViews', 'operations', 'reconciler']) await container.registerNamed(name, FakeSource)
        await container.registerNamed('topics', Topics)
        await container.set(NodeTopics)
        const topics: Topics = await container.get<Topics>('topics')
        const told: unknown[] = []
        const follow = (name: string): () => void => (topics.get(name) as TopicSource).subscribe((change?: unknown): unknown => told.push([name, change ?? (topics.get(name) as TopicSource).all()]))
        const stops: (() => void)[] = ['nodes', 'operations', 'cluster'].map(follow)
        const [views, operations, reconciler, api] = [await container.get<FakeSource>('nodeViews'), await container.get<FakeSource>('operations'), await container.get<FakeSource>('reconciler'), await container.get<FakeApi>('clusterApi')]
        //The event carries what it carries: it is the nodes of the moment that are told
        views.all = [{name: 'node1'}, {name: 'node2'}]
        views.events.emit('changed', [])
        operations.events.emit('changed', {id: 'a'})
        reconciler.phase = 'running'
        reconciler.events.emit('phase', 'running')
        api.state = {state: 'down', since: ''}
        api.emit('state', api.state)
        //A component tells its events a moment later
        await sleep(10)
        assert.deepStrictEqual(told, [
            ['nodes', [{name: 'node1'}, {name: 'node2'}]],
            ['operations', {id: 'a'}],
            ['cluster', {api: {state: 'ready', since: ''}, phase: 'running'}],
            ['cluster', {api: {state: 'down', since: ''}, phase: 'running'}]
        ])
        for (const stop of stops) stop()
        assert.deepStrictEqual([views.events.listenerCount('changed'), operations.events.listenerCount('changed'), reconciler.events.listenerCount('phase'), api.listenerCount('state'), api.listenerCount('rights')], [0, 0, 0, 0, 0])
    })

    it('asks for the nodes when the watch on them tells a change', async (): Promise<void> => {
        await container.registerNamed('kubernetes', FakeAccess)
        await container.registerNamed('registry', FakeRegistry)
        await container.registerNamed('machines', FakeMachines)
        const nodes: ClusterNodes = await container.set(ClusterNodes, {interval: 600000})
        const api: FakeApi = await container.get<FakeApi>('clusterApi')
        const stop: AbortController = new AbortController()
        const watching: Promise<void> = nodes.watch(stop.signal)
        const until = async (names: string[]): Promise<void> => {
            for (const deadline: number = Date.now() + 3000; [...nodes.names ?? []].join() !== names.join(); await sleep(5)) assert.ok(Date.now() < deadline, [...nodes.names ?? []].join())
        }
        kubernetes.register('node1')
        api.emit('nodes')
        await until(['node1'])
        kubernetes.register('node2')
        api.emit('nodes')
        await until(['node1', 'node2'])
        kubernetes.down = true
        api.emit('state')
        await until([])
        assert.strictEqual(nodes.failure?.code, 'E_CLUSTER_DOWN')
        stop.abort()
        await watching
        assert.deepStrictEqual([api.listenerCount('nodes'), api.listenerCount('state')], [0, 0])
    })
})
