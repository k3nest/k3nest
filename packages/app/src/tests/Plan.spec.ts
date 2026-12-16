import {describe, it} from 'node:test'
import assert from 'node:assert'
import type {Finding, Plan} from 'shared'
import type {KubeObject} from 'shared/health'
import {assessCapacity, bytesOf, type HostFacts} from '../lib/capacity.js'
import {livesOn, quantity, selects, sortPods, withoutRoom} from '../lib/drain.js'
import type {NodeRecord, VmNode} from '../lib/nodes.js'
import {planRemoval, type RemovalFacts} from '../lib/plan.js'
import {budget, localVolume, pod} from './fixtures/FakeKubernetes.js'

const record = (name: string, changes: Partial<VmNode> = {}): VmNode => ({
    name: name,
    kind: 'vm',
    role: 'agent',
    architecture: 'aarch64',
    installation: 'complete',
    vm: {index: 2, slot: 2, cpus: 2, memory: 2048, disk: '20G'},
    added: {at: '2026-12-14T00:00:00Z', by: {kind: 'supervisor'}},
    ...changes
})

const node = (name: string, changes: { unschedulable?: boolean, ready?: boolean, memory?: string, labels?: Record<string, string>, taints?: object[] } = {}): KubeObject => ({
    metadata: {name: name, labels: changes.labels ?? {}},
    spec: {...(changes.unschedulable ? {unschedulable: true} : {}), ...(changes.taints ? {taints: changes.taints} : {})},
    status: {allocatable: {cpu: '2', memory: changes.memory ?? '1Gi'}, conditions: [{type: 'Ready', status: changes.ready === false ? 'Unknown' : 'True'}]}
})

const names = (pods: KubeObject[]): string[] => pods.map(({metadata}: KubeObject): string => metadata.name)

describe('What is drained', (): void => {
    it('sorts the pods as kubectl drain does', (): void => {
        const mirror: KubeObject = pod({name: 'static', node: 'node2', owner: 'Node/node2'})
        mirror.metadata.annotations = {'kubernetes.io/config.mirror': 'x'}
        const {move, unmanaged, stay} = sortPods([
            pod({name: 'web-1', node: 'node2', owner: 'ReplicaSet/web'}),
            pod({name: 'svclb', node: 'node2', owner: 'DaemonSet/svclb'}),
            pod({name: 'lonely', node: 'node2'}),
            pod({name: 'helm-install', node: 'node2', owner: 'Job/helm', phase: 'Succeeded'}),
            mirror
        ])
        assert.deepStrictEqual([names(move), names(unmanaged), names(stay)], [['web-1'], ['lonely'], ['svclb', 'static']])
    })

    it('knows the volumes that are on one node only', (): void => {
        const volume: KubeObject = localVolume('pvc-1', 'node2', 'data')
        assert.deepStrictEqual([livesOn(volume, 'node2'), livesOn(volume, 'node1')], [true, false])
        //One that another node can have too, and one of the network
        const terms = volume.spec!.nodeAffinity.required.nodeSelectorTerms
        terms[0].matchExpressions[0].values = ['node2', 'node3']
        assert.strictEqual(livesOn(volume, 'node2'), false)
        terms[0].matchExpressions[0].values = ['node2']
        terms.push({matchExpressions: [{key: 'kubernetes.io/hostname', operator: 'In', values: ['node3']}]})
        assert.strictEqual(livesOn(volume, 'node2'), false)
        assert.strictEqual(livesOn({metadata: {name: 'nfs'}, spec: {nfs: {}}}, 'node2'), false)
    })

    it('reads label selectors and quantities', (): void => {
        const labels: Record<string, string> = {app: 'web', tier: 'front'}
        assert.ok(selects({matchLabels: {app: 'web'}}, labels))
        assert.ok(!selects({matchLabels: {app: 'web', x: 'y'}}, labels))
        assert.ok(selects({matchExpressions: [{key: 'tier', operator: 'In', values: ['front']}, {key: 'x', operator: 'DoesNotExist'}, {key: 'app', operator: 'NotIn', values: ['db']}]}, labels))
        assert.ok(selects({}, labels))
        assert.ok(!selects(undefined, labels))
        assert.deepStrictEqual(['100m', '2', '64Mi', '1G', undefined].map(quantity), [0.1, 2, 67108864, 1e9, 0])
    })

    it('finds the pods that no other node has room for', (): void => {
        const moving: KubeObject[] = [
            pod({name: 'big', node: 'node2', memory: '600Mi'}),
            pod({name: 'big-too', node: 'node2', memory: '600Mi'}),
            pod({name: 'small', node: 'node2', memory: '10Mi'}),
            pod({name: 'bound', node: 'node2', nodeSelector: {disk: 'ssd'}})
        ]
        const there: KubeObject[] = [pod({name: 'there', node: 'node1', memory: '100Mi'}), pod({name: 'over', node: 'node1', memory: '900Mi', phase: 'Succeeded'})]
        assert.deepStrictEqual(names(withoutRoom(moving, [node('node1')], [...moving, ...there])), ['big-too', 'bound'])
        assert.deepStrictEqual(names(withoutRoom(moving, [node('node1', {memory: '4Gi', labels: {disk: 'ssd'}})], there)), [])
        assert.deepStrictEqual(names(withoutRoom([moving[2]], [node('node1', {taints: [{key: 'a', effect: 'NoSchedule'}]})], [])), ['small'])
        assert.deepStrictEqual(names(withoutRoom([moving[2]], [], [])), ['small'])
    })
})

describe('The plan of a removal', (): void => {
    const facts = (changes: Partial<RemovalFacts> = {}, content: Partial<RemovalFacts['kubernetes']> = {}): RemovalFacts => ({
        kind: 'node.remove',
        node: record('node2'),
        cluster: true,
        alive: true,
        kubernetes: {nodes: [node('node1', {memory: '4Gi'}), node('node2')], pods: [], volumes: [], budgets: [], ...content},
        ...changes
    })

    const codes = ({findings}: Plan, ...levels: Finding['level'][]): string[] => findings.filter(({level}: Finding): boolean => !levels.length || levels.includes(level)).map(({code}: Finding): string => code)

    it('is simple when nothing is lost', (): void => {
        const plan: Plan = planRemoval(facts({}, {pods: [pod({name: 'web-1', node: 'node2', owner: 'ReplicaSet/web'}), pod({name: 'other', node: 'node1'})]}))
        assert.deepStrictEqual([plan.startable, plan.confirm, codes(plan)], [true, 'simple', ['PODS_MOVE']])
        assert.deepStrictEqual(plan.steps, ['cordon', 'drain', 'powerOff', 'leaveCluster', 'deleteDisk', 'forget'])
    })

    it('names what would be lost, with a key for each', (): void => {
        const plan: Plan = planRemoval(facts({}, {
            pods: [
                pod({name: 'db-0', node: 'node2', owner: 'StatefulSet/db', claim: 'data'}),
                pod({name: 'lonely', node: 'node2'}),
                pod({name: 'web-1', node: 'node2', owner: 'ReplicaSet/web', emptyDir: true, labels: {app: 'web'}}),
                pod({name: 'web-2', node: 'node1', owner: 'ReplicaSet/web', labels: {app: 'web'}})
            ],
            volumes: [localVolume('pvc-1', 'node2', 'data'), localVolume('pvc-2', 'node1', 'elsewhere')],
            budgets: [budget('web', 'web', 0), budget('idle', 'idle', 0)]
        }))
        const found = (code: string): Finding => plan.findings.find((finding: Finding): boolean => finding.code === code)!
        assert.deepStrictEqual(plan.findings.filter(({level}: Finding): boolean => level === 'loss').map(({code, allow}: Finding): unknown[] => [code, allow]), [['PODS_UNMANAGED', 'unmanaged'], ['VOLUMES_LOST', 'localVolumes']])
        assert.deepStrictEqual(found('VOLUMES_LOST').items, [{name: 'data', namespace: 'shop', detail: {code: 'VOLUME', params: {volume: 'pvc-1', size: '64Mi', usedBy: 'db'}}}])
        //emptyDir is said, and needs no tick
        assert.deepStrictEqual([found('PODS_SCRATCH').level, found('PODS_SCRATCH').allow, found('PODS_SCRATCH').items], ['warning', undefined, [{name: 'web-1', namespace: 'shop'}]])
        assert.deepStrictEqual(found('BUDGET_BLOCKS').items?.map(({name}): string => name), ['web'])
        assert.strictEqual(plan.confirm, 'typed')
    })

    it('never removes the only server, nor rebuilds it once it is installed', (): void => {
        for (const kind of ['node.remove', 'node.rebuild'] as const) {
            const plan: Plan = planRemoval(facts({kind: kind, node: record('node1', {role: 'server'}), lastServer: true, others: true}))
            assert.deepStrictEqual([plan.startable, codes(plan)], [false, ['ONLY_SERVER']])
        }
        //A server leaves etcd while it runs, an agent goes off first: its kubelet would come back by itself
        const leaving: Plan = planRemoval(facts({node: record('node2', {role: 'server'}), lastServer: false, others: true}))
        assert.ok(leaving.steps.indexOf('leaveEtcd') >= 0 && leaving.steps.indexOf('leaveEtcd') < leaving.steps.indexOf('powerOff'), leaving.steps.join())
        const agent: Plan = planRemoval(facts({node: record('node2')}))
        assert.ok(agent.steps.indexOf('powerOff') < agent.steps.indexOf('leaveCluster') && !agent.steps.includes('leaveEtcd'), agent.steps.join())
        const failed: NodeRecord = record('node1', {role: 'server', installation: 'pending'})
        assert.strictEqual(planRemoval(facts({node: failed, cluster: false, lastServer: true, others: true})).startable, false)
        //As the last node it may go, and with another server it is a node like any
        assert.deepStrictEqual(codes(planRemoval(facts({node: record('node1', {role: 'server'}), lastServer: true, others: false}))), ['CLUSTER_LOST'])
        assert.ok(!codes(planRemoval(facts({node: record('node1', {role: 'server'}), lastServer: false, others: true}))).includes('ONLY_SERVER'))
        const rebuild: Plan = planRemoval(facts({kind: 'node.rebuild', node: failed, cluster: false, kubernetes: undefined, lastServer: true, others: true}))
        assert.deepStrictEqual([rebuild.startable, rebuild.confirm, rebuild.steps], [true, 'simple', ['powerOff', 'deleteDisk', 'prepare', 'start', 'reach', 'copy', 'install', 'waitReady', 'sync']])
    })

    it('counts what Kubernetes says of a node whose installation has failed', (): void => {
        const failed: NodeRecord = record('node2', {installation: 'pending'})
        const never: Plan = planRemoval(facts({node: failed}, {nodes: [node('node1')]}))
        assert.deepStrictEqual([codes(never), never.steps, never.confirm], [['NOT_IN_CLUSTER'], ['powerOff', 'deleteDisk', 'forget'], 'simple'])
        const later: Plan = planRemoval(facts({node: failed}, {pods: [pod({name: 'lonely', node: 'node2'})]}))
        assert.deepStrictEqual([codes(later), later.steps[1]], [['JOINED_LATER', 'PODS_UNMANAGED'], 'drain'])
    })

    it('says that nothing can be moved when the node or the API does not answer', (): void => {
        const silent: Plan = planRemoval(facts({alive: false}))
        assert.deepStrictEqual([codes(silent, 'loss'), silent.steps, silent.confirm], [['NODE_SILENT'], ['cordon', 'powerOff', 'leaveCluster', 'deleteDisk', 'forget'], 'typed'])
        const down: Plan = planRemoval(facts({kubernetes: undefined}))
        assert.deepStrictEqual([codes(down, 'loss'), down.steps, down.findings[0].allow], [['API_DOWN'], ['powerOff', 'leaveCluster', 'deleteDisk', 'forget'], 'clusterDown'])
    })

    it('changes its hash with what is lost, not with what goes on', (): void => {
        const lonely: KubeObject = pod({name: 'lonely', node: 'node2'})
        const hash = (pods: KubeObject[], changes: Partial<RemovalFacts> = {}): string => planRemoval(facts(changes, {pods: pods})).hash
        const before: string = hash([lonely])
        assert.strictEqual(hash([lonely, pod({name: 'web-1', node: 'node2', owner: 'ReplicaSet/web'})]), before)
        assert.notStrictEqual(hash([lonely, pod({name: 'another', node: 'node2'})]), before)
        assert.notStrictEqual(hash([]), before)
        assert.notStrictEqual(hash([lonely], {kind: 'node.rebuild'}), before)
        assert.notStrictEqual(hash([lonely], {alive: false}), before)
    })
})

describe('The room on the host', (): void => {
    const size = {cpus: 2, memory: 2048, disk: '20G'}

    const facts = (changes: Partial<HostFacts> = {}): HostFacts => ({
        cpus: 4, memoryAvailable: 12000, memoryTotal: 16000, memoryPromised: 1000, cpusGiven: 2, diskFree: 200 * 1024 ** 3, diskPromised: 0, kvm: true, ...changes
    })

    const codes = (changes: Partial<HostFacts>, count: number = 1, wanted = size): string[] => assessCapacity(facts(changes), wanted, count).map(({level, code}: Finding): string => `${level} ${code}`)

    it('is enough, little, or too small', (): void => {
        assert.deepStrictEqual(codes({}), ['ok MEMORY_OK', 'ok DISK_OK', 'ok CPU_OK'])
        //2048 for the guest and 256 for QEMU, 1000 that the others may still take, 512 for the host
        assert.strictEqual(codes({memoryAvailable: 3815})[0], 'blocker MEMORY_SHORT')
        assert.strictEqual(codes({memoryAvailable: 3816})[0], 'warning MEMORY_TIGHT')
        //Software emulation needs a gigabyte more
        assert.deepStrictEqual(codes({memoryAvailable: 4500, kvm: false}), ['blocker MEMORY_SHORT', 'ok DISK_OK', 'ok CPU_OK', 'warning NO_KVM'])
        assert.strictEqual(codes({}, 5)[0], 'blocker MEMORY_SHORT')
        assert.strictEqual(codes({diskFree: 4 * 1024 ** 3})[1], 'blocker DISK_SHORT')
        assert.strictEqual(codes({diskFree: 30 * 1024 ** 3, diskPromised: 15 * 1024 ** 3})[1], 'warning DISK_TIGHT')
        assert.strictEqual(codes({cpusGiven: 7})[2], 'warning CPU_TIGHT')
        assert.strictEqual(codes({}, 1, {...size, cpus: 5})[2], 'blocker CPU_SHORT')
    })

    it('reads the sizes of qemu-img', (): void => {
        assert.deepStrictEqual(['20G', '512M', '1T', '100'].map(bytesOf), [20 * 1024 ** 3, 512 * 1024 ** 2, 1024 ** 4, 100])
    })
})
