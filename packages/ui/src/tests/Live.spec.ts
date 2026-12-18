import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {judgePod, namespaceOverview, surroundings, type ClusterData, type KubeObject} from 'shared/health'
import {sampleCluster, type SampleOptions} from 'shared/samples'
import {ApiError, ask, kubeJson, sessionKey, whenSignedOut} from '../api/http.ts'
import {keyOfKind, KINDS, kindOfKey, kindsOfDiscovery, kindsOfVersion, pathOfKind} from '../data/kinds.ts'
import {CODES_EN, CODES_ZH} from '../i18n/codes.ts'
import {FORMATS} from '../i18n/format.ts'
import {aboutWorkload} from '../lists/about.ts'
import {merged} from '../live/merged.ts'
import {madeAt, node, plain, pod, workload} from '../live/project.ts'
import {Turns} from '../live/turns.ts'

const NOW: Date = new Date('2026-12-14T08:00:00Z')

const LISTS: [keyof ClusterData, (object: KubeObject) => KubeObject][] = [
    ['pods', pod], ['nodes', node], ['deployments', workload], ['statefulSets', workload], ['daemonSets', workload], ['jobs', workload], ['cronJobs', workload],
    ['services', plain], ['ingresses', plain], ['claims', plain], ['warnings', plain], ['quotas', plain], ['namespaces', plain]
]

describe('the age in a table', () => {
    it('says when something was made', () => {
        const now: number = Date.parse('2026-12-14T10:00:00Z')
        const CASES: [unknown, string | undefined][] = [['45s', '2026-12-14T09:59:15.000Z'], ['2m3s', '2026-12-14T09:57:57.000Z'], ['26h', '2026-12-13T08:00:00.000Z'], ['3d4h', '2026-12-11T06:00:00.000Z'], ['1y', '2025-12-14T10:00:00.000Z'], ['<unknown>', undefined], ['', undefined], [undefined, undefined]]
        for (const [age, at] of CASES) assert.equal(madeAt(age, now), at, String(age))
    })
})

describe('what is kept of the objects', () => {
    for (const scene of ['calm', 'usual', 'everything', 'lostNode'] as SampleOptions['scene'][]) {
        for (const layers of [true, false]) {
            it(`judges the scene ${scene} ${layers ? 'with' : 'without'} layers as the whole objects do`, () => {
                const whole: ClusterData = sampleCluster({now: NOW, workloads: 50, scene, layers})
                const kept: ClusterData = {...whole}
                for (const [list, project] of LISTS) kept[list] = whole[list]?.map(project)
                for (const grouping of ['layer', 'application', 'kind'] as const) assert.deepEqual(namespaceOverview(kept, 'shop', {now: NOW, grouping}), namespaceOverview(whole, 'shop', {now: NOW, grouping}))
            })
        }
    }

    it('tells of a pod that waits for a key what the whole object tells', () => {
        const stuck: KubeObject = {
            metadata: {name: 'web-1', namespace: 'shop', creationTimestamp: '2026-12-14T07:59:00Z'},
            spec: {nodeName: 'node1', containers: [{name: 'main', image: 'web:1'}], volumes: [
                {name: 'kube-api-access-x2c4v', projected: {sources: [{configMap: {name: 'kube-root-ca.crt', items: [{key: 'ca.crt', path: 'ca.crt'}]}}]}},
                {name: 'whole', configMap: {name: 'whole'}}, {name: 'data', configMap: {name: 'settings', items: [{key: 'lacking', path: 'x'}]}}
            ]},
            status: {phase: 'Pending', conditions: [{type: 'PodScheduled', status: 'True', lastTransitionTime: '2026-12-14T07:59:00Z'}], containerStatuses: [{name: 'main', ready: false, restartCount: 0, state: {waiting: {reason: 'ContainerCreating'}}}]}
        }
        const around = surroundings({warnings: [{
            metadata: {name: 'web-1.x', namespace: 'shop'}, type: 'Warning', reason: 'FailedMount', involvedObject: {kind: 'Pod', namespace: 'shop', name: 'web-1'}, lastTimestamp: '2026-12-14T07:59:30Z',
            message: 'MountVolume.SetUp failed for volume "data" : configmap references non-existent config key: lacking'
        }]}, NOW)
        assert.deepEqual(judgePod(pod(stuck), around), judgePod(stuck, around))
        assert.equal(judgePod(pod(stuck), around).reason?.params?.name, 'settings')
        assert.deepEqual(pod(stuck).spec!.volumes.map(({name}: { name: string }) => name), ['data'])
    })

    it('drops what only the API server has a use for', () => {
        const object: KubeObject = {metadata: {name: 'a', managedFields: [{}], annotations: {'kubectl.kubernetes.io/last-applied-configuration': '{"data":"a value"}', mine: 'yes'}} as KubeObject['metadata']}
        assert.deepEqual(plain(object).metadata, {name: 'a', annotations: {mine: 'yes'}})
    })
})

describe('a list of which one thing has changed', () => {
    const id = (value: { id: string }): string => value.id

    it('keeps its order, and takes what is new where it belongs', () => {
        const list: { id: string, state?: string }[] = [{id: 'b'}, {id: 'a'}]
        assert.deepEqual(merged(list, {id: 'a', state: 'failed'}, id, 'first'), [{id: 'b'}, {id: 'a', state: 'failed'}])
        assert.deepEqual(merged(list, {id: 'c'}, id, 'first').map(id), ['c', 'b', 'a'])
        assert.deepEqual(merged(list, {id: 'c'}, id, 'last').map(id), ['b', 'a', 'c'])
        assert.deepEqual(merged(undefined, {id: 'c'}, id, 'last').map(id), ['c'])
    })
})

describe('the kinds of a cluster', () => {
    it('have addresses in the UI and in the API', () => {
        for (const kind of Object.values(KINDS)) assert.deepEqual(kindOfKey(keyOfKind(kind)), {group: kind.group, version: kind.version, resource: kind.resource})
        assert.equal(pathOfKind(KINDS.deployments, 'shop', 'web'), '/apis/apps/v1/namespaces/shop/deployments/web')
        assert.equal(pathOfKind(KINDS.volumes, 'shop'), '/api/v1/persistentvolumes')
        assert.equal(kindOfKey('../secrets/x/y'), undefined)
    })

    it('are read from either form of the discovery', () => {
        assert.deepEqual(kindsOfDiscovery({items: [{metadata: {name: 'apps'}, versions: [
            {version: 'v1', resources: [{resource: 'deployments', responseKind: {kind: 'Deployment'}, scope: 'Namespaced', verbs: ['get', 'list']}]},
            {version: 'v1beta1', resources: [{resource: 'deployments', responseKind: {kind: 'Deployment'}, scope: 'Namespaced', verbs: ['get', 'list']}]}
        ]}]}), [{group: 'apps', version: 'v1', resource: 'deployments', kind: 'Deployment', namespaced: true}])
        assert.deepEqual(kindsOfVersion('', 'v1', {resources: [{name: 'pods', kind: 'Pod', namespaced: true, verbs: ['list']}, {name: 'pods/log', kind: 'Pod', namespaced: true, verbs: ['get']}, {name: 'bindings', kind: 'Binding', namespaced: true, verbs: ['create']}]}), [{group: '', version: 'v1', resource: 'pods', kind: 'Pod', namespaced: true}])
    })
})

describe('the events of a workload', () => {
    it('are those of itself and of what was made of it', () => {
        const about = aboutWorkload('Deployment', 'web')
        assert.deepEqual([about('Deployment', 'web'), about('ReplicaSet', 'web-5d9c7b6f4'), about('Pod', 'web-5d9c7b6f4-x8k2p')], [true, true, true])
        assert.deepEqual([about('Service', 'web'), about('Pod', 'web-admin-5d9c7b6f4-x8k2p'), about('Deployment', 'web-admin')], [false, false, false])
        assert.ok(aboutWorkload('StatefulSet', 'db')('Pod', 'db-0') && aboutWorkload('CronJob', 'backup')('Job', 'backup-29012345'))
    })
})

describe('the codes', () => {
    it('have words in both languages, with and without their parameters', () => {
        for (const [language, codes] of [['en', CODES_EN], ['zh', CODES_ZH]] as const) {
            for (const [code, say] of Object.entries(codes)) for (const params of [{}, {limit: 3_000_000, what: 'logs', seconds: 90, name: 'web', reason: 'tooShort', status: 502, number: 'a1', verb: 'get', resource: 'pods', namespace: 'shop'}]) {
                const text: string = say(params, FORMATS[language])
                assert.ok(text && !/undefined|NaN|\[object/.test(text), `${code}: ${text}`)
            }
        }
    })
})

describe('a refusal of Kubernetes', () => {
    const refused = async (status: number, body: string): Promise<[string, string | undefined, number]> => {
        const [before, storage] = [globalThis.fetch, Object.getOwnPropertyDescriptor(globalThis, 'localStorage')]
        Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: {getItem: () => null, setItem: () => undefined, removeItem: () => undefined}})
        globalThis.fetch = async () => new Response(body, {status, headers: {'X-K3nest': '1'}})
        try {
            return await kubeJson('/apis/snapshot.storage.k8s.io/v1/volumesnapshots').then(() => assert.fail('taken'), (error: ApiError) => [error.reason.code, error.reason.raw, error.status])
        } finally {
            globalThis.fetch = before
            if (storage) Object.defineProperty(globalThis, 'localStorage', storage)
            else Reflect.deleteProperty(globalThis, 'localStorage')
        }
    }

    it('is told by its reason, and by what it says where it has none', async () => {
        assert.deepEqual(await refused(403, JSON.stringify({kind: 'Status', code: 403, reason: 'Forbidden', message: 'no'})), ['K8S_Forbidden', 'no', 403])
        //As the API answers to everything of a group that nobody has added (seen, 2026-12-18)
        assert.deepEqual(await refused(404, '404 page not found\n'), ['K8S_NotFound', '404 page not found', 404])
        assert.deepEqual(await refused(503, 'service unavailable\n'), ['K8S_Unknown', 'service unavailable', 503])
        assert.deepEqual(await refused(500, ''), ['K8S_Unknown', undefined, 500])
    })
})

describe('an answer that says that nobody is signed in', () => {
    it('counts only when it was asked with the key of now', async () => {
        const kept: Map<string, string> = new Map()
        const [before, storage] = [globalThis.fetch, Object.getOwnPropertyDescriptor(globalThis, 'localStorage')]
        Object.defineProperty(globalThis, 'localStorage', {configurable: true, value: {getItem: (name: string) => kept.get(name) ?? null, setItem: (name: string, value: string) => void kept.set(name, value), removeItem: (name: string) => void kept.delete(name)}})
        let ended: number = 0
        whenSignedOut(() => ended++)
        try {
            sessionKey.set('old')
            globalThis.fetch = async () => {
                //The password is changed while the request is on its way
                sessionKey.set('new')
                return new Response('{}', {status: 401, headers: {'X-K3nest': '1'}})
            }
            await assert.rejects(ask('/api/nodes'), (error: ApiError) => error.reason.code === 'E_SIGN_IN')
            assert.equal(ended, 0)
            await assert.rejects(ask('/api/nodes'))
            assert.equal(ended, 1)
        } finally {
            globalThis.fetch = before
            if (storage) Object.defineProperty(globalThis, 'localStorage', storage)
            else Reflect.deleteProperty(globalThis, 'localStorage')
        }
    })
})

describe('turns', () => {
    it('let only so many at once, the urgent ones first', async () => {
        const turns: Turns = new Turns(2)
        const order: string[] = []
        let now: number = 0
        const act = (name: string) => async (): Promise<void> => {
            assert.ok(++now <= 2)
            order.push(name)
            await new Promise((resolve) => setTimeout(resolve, 5))
            now--
        }
        await Promise.all([turns.take(1, act('a')), turns.take(1, act('b')), turns.take(3, act('late')), turns.take(0, act('first'))])
        assert.deepEqual(order, ['a', 'b', 'first', 'late'])
    })
})
