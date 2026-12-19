import {describe, it} from 'node:test'
import assert from 'node:assert'
import {
    clusterOverview, columnOf, DEFAULT_LAYER, LAYER_LABEL, LAYERS, MARKS, namespaceOverview, nextRun, quantityOf, reasonOfWarning,
    tagOf, type ClusterData, type ClusterOverview, type Attention, type Grouping, type InstanceView, type KubeObject, type LayerSpec, type Mark, type NamespaceOverview, type NamespaceSummary, type WorkloadGroup, type WorkloadView, layoutOf, LAYOUT_HOME, LAYOUT_KEY, LAYOUT_NAME
} from '../health/index.js'
import {sampleCluster, type SampleOptions} from '../samples/index.js'
import {ago, claim, cronJob, daemonSet, DAY, deployment, ended, HOUR, ingress, job, node, NOW, pod, service, statefulSet, unscheduled, waiting, warning} from './objects.js'

const SCENES: SampleOptions['scene'][] = ['calm', 'usual', 'everything', 'lostNode']

/**
 * Whatever is written to is a mistake: the objects belong to the one who asks
 */
function frozen<T>(value: T): T {
    if (value && typeof value === 'object' && !Object.isFrozen(value)) {
        Object.freeze(value)
        for (const inner of Object.values(value)) frozen(inner)
    }
    return value
}

function reversed(data: ClusterData): ClusterData {
    return Object.fromEntries(Object.entries(data).map(([key, list]: [string, KubeObject[]]): [string, KubeObject[]] => [key, [...list].reverse()]))
}

function workloadsOf(overview: NamespaceOverview): WorkloadView[] {
    return overview.groups.flatMap(({workloads}: WorkloadGroup): WorkloadView[] => workloads)
}

function sum(counts: Record<Mark, number>): number {
    return Object.values(counts).reduce((total: number, count: number): number => total + count, 0)
}

const layered = (name: string, layer?: string, labels: object = {}): KubeObject => deployment({name: name, metadata: {labels: {...(layer ? {[LAYER_LABEL]: layer} : {}), ...labels}}})

describe('the overviews', (): void => {
    for (const scene of SCENES) it(`give the same for the same objects in any order, change nothing, and the counts add up: ${scene}`, (): void => {
        const data: ClusterData = frozen(sampleCluster({now: NOW, workloads: 50, scene: scene, layers: true}))
        const overview: NamespaceOverview = namespaceOverview(data, 'shop', {now: NOW})
        assert.deepStrictEqual(namespaceOverview(reversed(data), 'shop', {now: NOW}), overview)
        //Where something is wrong there is the database of an operator, and a pod of nobody
        const others: number = overview.instances?.length ?? 0
        assert.deepStrictEqual([overview.total, sum(overview.counts)], [50 + others, 50 + others])
        assert.strictEqual(others, {calm: 0, usual: 1, everything: 2, lostNode: 0}[scene])
        assert.strictEqual(workloadsOf(overview).length, 50)
        for (const mark of MARKS) assert.strictEqual(overview.groups.reduce((count: number, group: WorkloadGroup): number => count + group.counts[mark], 0), overview.counts[mark])

        const cluster: ClusterOverview = clusterOverview(data, {now: NOW})
        assert.deepStrictEqual(clusterOverview(reversed(data), {now: NOW}), cluster)
        assert.strictEqual(sum(cluster.counts), cluster.total)
        assert.strictEqual(cluster.namespaces.reduce((total: number, namespace: NamespaceSummary): number => total + namespace.total + (namespace.instances ?? 0), 0), cluster.total)
        assert.deepStrictEqual(cluster.namespaces.find(({name}: NamespaceSummary): boolean => name === 'shop')!.counts, overview.counts)
    })

    it('find nothing wrong where nothing is', (): void => {
        const data: ClusterData = sampleCluster({now: NOW, workloads: 300, scene: 'calm', layers: true})
        for (const namespace of data.namespaces!) {
            const open: ClusterData = sampleCluster({now: NOW, workloads: 50, scene: 'calm', layers: true, open: namespace.metadata.name})
            const {attention, elsewhere}: NamespaceOverview = namespaceOverview(open, namespace.metadata.name, {now: NOW})
            assert.deepStrictEqual([attention, elsewhere], [[], []], namespace.metadata.name)
        }
        const {counts}: NamespaceOverview = namespaceOverview(data, 'shop', {now: NOW})
        assert.deepStrictEqual([counts.ok, counts.idle], [299, 1])
    })

    for (const scene of SCENES) it(`are right, if poorer, from the workloads alone: ${scene}`, (): void => {
        const full: ClusterData = sampleCluster({now: NOW, workloads: 50, scene: scene, layers: true})
        const {deployments, statefulSets, daemonSets, cronJobs, jobs}: ClusterData = full
        const first: ClusterData = {deployments: deployments, statefulSets: statefulSets, daemonSets: daemonSets, cronJobs: cronJobs, jobs: jobs}
        const early: NamespaceOverview = namespaceOverview(first, 'shop', {now: NOW})
        const late: NamespaceOverview = namespaceOverview(full, 'shop', {now: NOW})
        assert.deepStrictEqual(early.missing, ['namespaces', 'nodes', 'pods', 'services', 'ingresses', 'claims', 'warnings', 'podMetrics', 'quotas'])
        assert.strictEqual(late.missing, undefined)
        //All that the workloads tell by themselves
        const known: (string | undefined)[] = [
            undefined, 'stopped', 'fitsNoNode', 'suspended', 'completed', 'starting', 'updating', 'running', 'retrying', 'noneRunning', 'partlyRunning', 'rolloutStuck', 'quotaReached', 'podsForbidden', 'podsRefused', 'noStatus', 'jobFailed',
            'lastRunFailed'
        ]
        const hidden: string[] = []
        for (const [index, view] of workloadsOf(early).entries()) {
            const full: WorkloadView = workloadsOf(late)[index]
            assert.strictEqual(view.name, full.name)
            assert.ok(known.includes(view.reason?.code), view.reason?.code)
            assert.deepStrictEqual([view.ready, view.wanted, view.tag, view.pods, view.nodes, view.service, view.entry], [full.ready, full.wanted, full.tag, [], [], false, false])
            //No alarm that the pods take back
            if (view.mark === 'failed') assert.strictEqual(full.mark, 'failed', view.name)
            if (full.mark === 'ok') assert.strictEqual(view.mark, 'ok', view.name)
            if (full.ready === 0 && full.mark === 'failed' && view.mark !== 'failed') hidden.push(view.name)
        }
        //An outage is told, but for a rollout that takes all pods away first: that one has until Kubernetes gives it up
        assert.deepStrictEqual(hidden, scene === 'everything' ? ['media-library'] : [])
        assert.deepStrictEqual([early.entries, early.claims, early.warnings, early.usage], [[], [], [], undefined])
    })

    it('say that nothing is there only when it was loaded', (): void => {
        const empty: ClusterData = Object.fromEntries(Object.keys(sampleCluster({now: NOW, workloads: 5, scene: 'calm', layers: true})).map((key: string): [string, KubeObject[]] => [key, []]))
        const overview: NamespaceOverview = namespaceOverview(empty, 'shop', {now: NOW})
        assert.deepStrictEqual([overview.total, overview.missing, overview.groups, overview.attention, overview.usage], [0, undefined, [], [], undefined])
        assert.strictEqual(clusterOverview({}, {now: NOW}).missing!.length, 7)
    })

    it('leave out the runs of the CronJobs and the load balancers of k3s, and show the pods nobody looks after', (): void => {
        const data: ClusterData = {
            cronJobs: [cronJob()], jobs: [job(), job({name: 'report-1', metadata: {ownerReferences: [{kind: 'CronJob', name: 'report', controller: true}]}})],
            daemonSets: [daemonSet({metadata: {labels: {'svccontroller.k3s.cattle.io/svcname': 'x'}}})], pods: [pod({name: 'by-hand', owner: null}), pod({name: 'db-1', owner: {apiVersion: 'postgresql.cnpg.io/v1', kind: 'Cluster', name: 'db'}}), pod()]
        }
        const overview: NamespaceOverview = namespaceOverview(data, 'shop', {now: NOW})
        assert.deepStrictEqual(workloadsOf(overview).map(({name}: WorkloadView): string => name), ['migrate', 'report'])
        assert.deepStrictEqual(overview.instances!.map(({apiVersion, kind, name}: InstanceView): string[] => [apiVersion, kind, name]), [['v1', 'Pod', 'by-hand'], ['postgresql.cnpg.io/v1', 'Cluster', 'db']])
        assert.strictEqual(overview.total, 4)
    })

    describe('what an operator looks after', (): void => {
        const owner = {apiVersion: 'postgresql.cnpg.io/v1', kind: 'Cluster', name: 'db', uid: 'one'}
        const resource = (uid: string): KubeObject => ({metadata: {name: 'db', namespace: 'shop', uid: uid, labels: {'k3nest.dev/layer': 'persistence', app: 'db'}, annotations: {'k3nest.dev/description': ' Orders '}}})
        const broken: KubeObject = pod({name: 'db-2', owner: owner, ready: 'False', status: {containerStatuses: [waiting('CrashLoopBackOff', '', {restartCount: 7, lastState: ended(60)})]}})
        const data: ClusterData = {deployments: [deployment()], pods: [pod(), pod({name: 'db-1', owner: owner}), broken], owners: [resource('one')]}

        it('is one thing, as bad as its worst pod, in the layer of its resource', (): void => {
            const overview: NamespaceOverview = namespaceOverview(data, 'shop', {now: NOW})
            const [one]: InstanceView[] = overview.instances!
            assert.deepStrictEqual([one.name, one.layer, one.description, one.ready, one.wanted, one.mark, one.reason!.code, one.tag], ['db', 'persistence', 'Orders', 1, 2, 'failed', 'crashLoop', '1'])
            assert.deepStrictEqual(overview.groups.map(({key, workloads, instances}: WorkloadGroup): unknown[] => [key, workloads.length, instances?.length]), [['persistence', 0, 1], ['other', 1, undefined]])
            assert.deepStrictEqual([overview.total, overview.counts.failed, overview.counts.ok], [2, 1, 1])
            //By kind it comes after the workloads
            assert.deepStrictEqual(namespaceOverview(data, 'shop', {now: NOW, grouping: 'kind'}).groups.map(({key}: WorkloadGroup): string => key), ['Deployment', 'Cluster'])
        })

        it('needs a person like a workload, but cannot be started again or rolled back', (): void => {
            const [row]: Attention[] = namespaceOverview(data, 'shop', {now: NOW}).attention
            assert.deepStrictEqual([row.subject, row.mark, row.reason.code, row.reason.params!.ready], [{kind: 'Cluster', namespace: 'shop', name: 'db', apiVersion: owner.apiVersion}, 'failed', 'crashLoop', 1])
            assert.ok(!row.actions.includes('restart') && !row.actions.includes('rollback'))
            const cluster: ClusterOverview = clusterOverview(data, {now: NOW})
            assert.deepStrictEqual([cluster.total, cluster.namespaces[0].total, cluster.namespaces[0].instances, cluster.namespaces[0].needy, cluster.namespaces[0].mark], [2, 1, 1, 1, 'failed'])
            assert.deepStrictEqual(['shop', 'another'].map((name: string): unknown => clusterOverview(data, {now: NOW, podsOf: new Set([name])}).namespaces[0].instances), [1, undefined])
            //0 is a number, and not the same as not known
            assert.deepStrictEqual([clusterOverview({...data, pods: []}, {now: NOW}), clusterOverview({...data, pods: undefined}, {now: NOW})].map(({namespaces}: ClusterOverview): unknown => namespaces[0].instances), [0, undefined])
        })

        it('has no layer until its resource is loaded, and none of another one that had its name', (): void => {
            for (const owners of [undefined, [resource('another')]]) {
                const [one]: InstanceView[] = namespaceOverview({...data, owners: owners}, 'shop', {now: NOW}).instances!
                assert.deepStrictEqual([one.layer, one.description, one.labels], [undefined, undefined, undefined])
            }
        })

        it('is explained by its node or its claim, when that is the cause', (): void => {
            const rows = (data: ClusterData): unknown[] => namespaceOverview(data, 'shop', {now: NOW}).attention.map(({subject, affected, reason}: Attention): unknown[] => [subject.kind, subject.name, reason.code, affected])
            const lost: KubeObject = node('node1', 'Unknown', {since: 400})
            assert.deepStrictEqual(rows({nodes: [lost], pods: [pod({name: 'db-1', owner: owner})]}), [['Node', 'node1', 'nodeLost', 1]])
            const volumes: object = {volumes: [{name: 'data', persistentVolumeClaim: {claimName: 'data'}}]}
            const waits: KubeObject = unscheduled(900, '0/1 nodes are available: pod has unbound immediate PersistentVolumeClaims.', {name: 'db-1', owner: owner, spec: volumes})
            const found: unknown[] = rows({pods: [waits], claims: [claim('Pending', {created: 900})], warnings: [warning('PersistentVolumeClaim', 'data', 'ProvisioningFailed', 'storageclass "fast" not found')]})
            assert.deepStrictEqual(found.map((row: unknown): unknown => (row as unknown[]).filter((_: unknown, i: number): boolean => i !== 2)), [['PersistentVolumeClaim', 'data', 1]])
        })
    })

    it('tell when each was changed last, also of the kinds that keep no note of it', (): void => {
        const of = (name: string, version: string, seconds: number): KubeObject => pod({name: name, owner: {kind: 'StatefulSet', name: 'db'}, labels: {'controller-revision-hash': version}, metadata: {creationTimestamp: ago(seconds)}})
        const data: ClusterData = {
            deployments: [deployment({progress: {lastUpdateTime: ago(HOUR)}}), deployment({name: 'old', progress: {lastUpdateTime: ago(2 * DAY)}}), deployment({
                name: 'stuck', progress: {status: 'False', reason: 'ProgressDeadlineExceeded', lastUpdateTime: ago(HOUR)}
            })],
            //db-0 was only moved a moment ago: the rollout began with db-2
            statefulSets: [statefulSet({wanted: 3})], pods: [of('db-0', 'new', 60), of('db-1', 'new', 7200), of('db-2', 'new', 7300), of('db-3', 'old', 10 * DAY)]
        }
        assert.deepStrictEqual(Object.fromEntries(workloadsOf(namespaceOverview(data, 'shop', {now: NOW})).map(({name, changedAt}: WorkloadView): [string, string | undefined] => [name, changedAt])), {
            app: ago(HOUR), old: ago(2 * DAY), stuck: ago(HOUR + 600), db: ago(7300)
        })
    })

    it('put warnings that say the same together, under the workload they are about', (): void => {
        const pull = (name: string, count: number, message: string): KubeObject => warning('Pod', name, 'Failed', message, {count: count, lastTimestamp: ago(count)})
        const data: ClusterData = {
            deployments: [deployment()], pods: [pod(), pod({name: 'app-abc-2'})], warnings: [
                pull('app-abc-1', 4, 'Failed to pull image "app:1": app:1: not found'), pull('app-abc-2', 5, 'Failed to pull image "app:1": app:1: not found'),
                warning('Pod', 'app-abc-1', 'BackOff', 'Back-off pulling image "app:1"', {count: 9, lastTimestamp: ago(1)}), warning('ReplicaSet', 'app-abc', 'FailedCreate', 'exceeded quota: team, requested: pods=1'),
                warning('Pod', 'gone-1', 'Strange', 'something', {lastTimestamp: null, eventTime: ago(90)}), {...warning('Pod', 'app-abc-1', 'Pulled', 'fine'), type: 'Normal'}
            ]
        }
        const found: unknown[][] = namespaceOverview(data, 'shop', {now: NOW}).warnings.map(({at, object, reason, count}: NamespaceOverview['warnings'][number]): unknown[] => [at, `${object.kind} ${object.name}`, reason.code, count])
        assert.deepStrictEqual(found, [[ago(1), 'Deployment app', 'imagePullFailed', 18], [ago(30), 'Deployment app', 'quotaReached', 1], [ago(90), 'Pod gone-1', 'event', 1]])
        assert.strictEqual(namespaceOverview(data, 'shop', {now: NOW}).warnings[0].reason.params!.cause, 'notFound')
        assert.deepStrictEqual(reasonOfWarning(warning('Pod', 'x', 'Strange', 'something')), {code: 'event', params: {reason: 'Strange'}, raw: 'something'})
    })

    it('understand what Kubernetes really writes', (): void => {
        const said = (reason: string, message: string, path: string = 'spec.containers{main}'): string => {
            const {code, params} = reasonOfWarning(warning('Pod', 'x', reason, message, {involvedObject: {kind: 'Pod', name: 'x', fieldPath: path}}))
            return `${code} ${JSON.stringify(params ?? {})}`
        }
        const pull = (image: string, why: string): string => `Failed to pull image "${image}": failed to pull and unpack image "${image}": failed to resolve reference "${image}": ${why}`
        assert.deepStrictEqual([
            said('Failed', pull('docker.io/library/app:no', 'docker.io/library/app:no: not found')),
            said('Failed', pull('docker.io/nobody/app:1', 'pull access denied, repository does not exist or may require authorization: server message: insufficient_scope: authorization failed')),
            said('Failed', pull('registry.invalid/app:1', 'failed to do request: Head "https://registry.invalid/v2/app/manifests/1": dial tcp: lookup registry.invalid: no such host')),
            said('ErrImageNeverPull', 'Container image "app:1" is not present with pull policy of Never'),
            said('Failed', 'Error: ErrImageNeverPull'), said('Failed', 'Error: ImagePullBackOff')
        ], [
            'imagePullFailed {"image":"docker.io/library/app:no","cause":"notFound"}', 'imagePullFailed {"image":"docker.io/nobody/app:1","cause":"denied"}',
            'imagePullFailed {"image":"registry.invalid/app:1","cause":"unreachable"}', 'imagePullFailed {"image":"app:1","container":"main","cause":"notPresent"}',
            'imagePullFailed {"container":"main","cause":"notPresent"}', 'imagePullFailed {"container":"main","cause":"other"}'
        ])
        assert.deepStrictEqual([
            said('InspectFailed', 'Failed to apply default image tag "Not a Name": couldn\'t parse image name "Not a Name": invalid reference format: repository name (library/Not a Name) must be lowercase'),
            said('Failed', 'Error: InvalidImageName'),
            said('Failed', 'Error: failed to create containerd task: failed to create shim task: OCI runtime create failed: runc create failed: unable to start container process: error during container init: exec: "/no/such/command": stat /no/such/command: no such file or directory', 'spec.initContainers{first}'),
            said('Failed', 'Error: couldn\'t find key lacking in ConfigMap shop/settings'),
            said('FailedMount', 'MountVolume.SetUp failed for volume "data" : configmap references non-existent config key: lacking'),
            said('FailedScheduling', '0/2 nodes are available: pod has unbound immediate PersistentVolumeClaims. not found'),
            said('FailedScheduling', '0/2 nodes are available: 2 node(s) didn\'t have free ports for the requested pod ports. preemption: 0/2 nodes are available: 2 No preemption victims found for incoming pod.'),
            said('FailedCreate', '(combined from similar events): Error creating: pods "app-f57684484-2tbh4" is forbidden: exceeded quota: little, requested: pods=1, used: pods=26, limited: pods=1'),
            said('Unhealthy', 'Liveness probe failed: Get "http://10.42.0.2:8080/health": context deadline exceeded (Client.Timeout exceeded while awaiting headers)')
        ], [
            'imageNameInvalid {"image":"Not a Name","container":"main"}', 'imageNameInvalid {"container":"main"}', 'containerNotStarted {"container":"first"}',
            'configMissing {"kind":"ConfigMap","name":"settings","key":"lacking"}', 'configMissing {"kind":"ConfigMap","name":"","key":"lacking"}', 'claimNotBound {}', 'unschedulable {"cause":"ports","nodes":2}',
            'quotaReached {"quota":"little","resource":"pods"}', 'probeFailing {"container":"main","probe":"liveness"}'
        ])
    })

    it('leave out what the scheduler says of pods that are being deleted, and prefer the warning that tells the image', (): void => {
        const {warnings} = namespaceOverview({deployments: [deployment()], pods: [pod()], warnings: [
            warning('Pod', 'x', 'FailedScheduling', 'skip schedule deleting pod: shop/x'),
            warning('Pod', 'y', 'FailedScheduling', 'running Bind plugin "DefaultBinder": Operation cannot be fulfilled on pods/binding "y": pod y is being deleted, cannot be assigned to a host'),
            warning('Pod', 'app-abc-1', 'Failed', 'Error: ErrImageNeverPull', {lastTimestamp: ago(1)}),
            warning('Pod', 'app-abc-1', 'ErrImageNeverPull', 'Container image "app:1" is not present with pull policy of Never', {lastTimestamp: ago(2)})
        ]}, 'shop', {now: NOW})
        assert.deepStrictEqual(warnings.map(({at, reason, count}: NamespaceOverview['warnings'][number]): unknown[] => [at, reason.params!.image, reason.params!.cause, count]), [[ago(1), 'app:1', 'notPresent', 2]])
    })

    it('add up what is used, and nothing when there is no sample', (): void => {
        const sample = (cpu: string, memory: string): KubeObject => ({metadata: {name: cpu, namespace: 'shop'}, containers: [{name: 'main', usage: {cpu: cpu, memory: memory}}]})
        const quota = (hard: object): KubeObject => ({metadata: {name: 'q', namespace: 'shop'}, status: {hard: hard}})
        const usage = (data: ClusterData): unknown => namespaceOverview(data, 'shop', {now: NOW}).usage
        assert.deepStrictEqual(usage({podMetrics: [sample('250000000n', '1024Ki'), sample('250m', '1Mi')], quotas: [quota({'limits.memory': '8Gi', 'requests.memory': '1Gi'}), quota({'limits.memory': '4Gi', cpu: '2'})]}), {
            cpu: 0.5, memory: 2 * 2 ** 20, cpuLimit: 2, memoryLimit: 4 * 2 ** 30
        })
        assert.strictEqual(usage({podMetrics: [], pods: [pod()]}), undefined)
    })
})

describe('the groups', (): void => {
    const keys = (data: ClusterData, grouping?: Grouping): string[] => namespaceOverview(data, 'shop', {now: NOW, grouping: grouping}).groups.map(({key}: WorkloadGroup): string => key)

    const layout = (namespace: string, layers: unknown): KubeObject => ({kind: 'ConfigMap', metadata: {name: LAYOUT_NAME, namespace: namespace, resourceVersion: `of ${namespace}`}, data: {[LAYOUT_KEY]: typeof layers === 'string' ? layers : JSON.stringify({layers: layers})}} as KubeObject)

    it('are layers unless others are asked for, from the people down to the data', (): void => {
        const data: ClusterData = {
            deployments: [layered('a', 'persistence'), layered('b'), layered('c', 'billing'), layered('d', undefined, {'k8s.kuboard.cn/layer': 'gateway'}), layered('e', 'web')], statefulSets: [statefulSet({metadata: {labels: {'k8s.kuboard.cn/layer': 'cloud'}}})],
            jobs: [job()], cronJobs: [cronJob()]
        }
        //What only a label knows comes after what is known
        assert.deepStrictEqual(keys(data), ['web', 'gateway', 'middleware', 'persistence', 'billing', 'other'])
        assert.deepStrictEqual(keys(data, 'kind'), ['Deployment', 'StatefulSet', 'CronJob', 'Job'])
        const of = (name: string, application?: string): KubeObject => layered(name, undefined, application ? {'app.kubernetes.io/part-of': application} : {})
        assert.deepStrictEqual(keys({deployments: [of('a', 'shop'), of('b', 'blog'), of('c')]}, 'application'), ['blog', 'shop', ''])
    })

    it('are the layers somebody has chosen: for the namespace, else for all', (): void => {
        const deployments: KubeObject[] = [layered('a', 'persistence'), layered('b'), layered('c', 'billing')]
        const common: KubeObject = layout(LAYOUT_HOME, [{id: 'persistence'}, {id: 'service', name: ' Core '}])
        const own: KubeObject = layout('shop', [{id: 'billing', name: '计费'}, {id: 'persistence'}, {id: 'task'}])
        const page = (layouts: KubeObject[]): NamespaceOverview => namespaceOverview({deployments: deployments, cronJobs: [cronJob()], layouts: layouts}, 'shop', {now: NOW})
        const keysOf = (layouts: KubeObject[]): string[] => page(layouts).groups.map(({key}: WorkloadGroup): string => key)
        assert.deepStrictEqual(keysOf([common]), ['persistence', 'billing', 'other'])
        assert.deepStrictEqual(page([common]).layout, {layers: [{id: 'persistence'}, {id: 'service', name: 'Core'}, {id: 'other'}], from: 'cluster', common: `of ${LAYOUT_HOME}`})
        assert.deepStrictEqual(keysOf([common, own]), ['billing', 'persistence', 'other'])
        assert.strictEqual(page([common, own]).layout.from, 'namespace')
//The default layer stands where somebody has put it, and layers that only a label knows behind all
        assert.deepStrictEqual(keysOf([layout('shop', [{id: 'other', name: '其余'}, {id: 'persistence'}])]), ['other', 'persistence', 'billing'])
        assert.strictEqual(page([layout('blog', [{id: 'x'}])]).layout.from, 'default')
    })

    it('do without what is written down wrong', (): void => {
        for (const layers of ['', 'no json', '{}', [], [{id: ''}, {id: 'a b'}, {id: '支付'}, 'web', null, {name: 'x'}]]) assert.strictEqual(layoutOf([layout('shop', layers)], 'shop').from, 'default', JSON.stringify(layers))
        assert.deepStrictEqual(layoutOf([layout('shop', [{id: 'web', name: 5}, {id: 'web', name: 'twice'}, {id: 'a.b-c_d', name: 'n'.repeat(99)}])], 'shop').layers, [{id: 'web'}, {id: 'a.b-c_d', name: 'n'.repeat(40)}, {id: 'other'}])
        assert.deepStrictEqual(layoutOf([layout('shop', [{id: 'web', icon: 'shopping-cart'}, {id: 'gateway', icon: 'Not One'}, {id: 'other', icon: 'layers-2', column: 'right'}])], 'shop').layers, [{id: 'web', icon: 'shopping-cart'}, {id: 'gateway'}, {id: 'other', column: 'right', icon: 'layers-2'}])
        assert.deepStrictEqual(layoutOf([layout('shop', [{id: 'web', column: 'left'}, {id: 'middleware', column: 'up'}, {id: 'monitoring'}])], 'shop').layers.map((spec: LayerSpec): unknown[] => [spec.column, columnOf(spec)]), [['left', 'left'], [undefined, 'right'], [undefined, 'left'], [undefined, 'middle']])
        assert.strictEqual(layoutOf([layout('shop', Array.from({length: 99}, (_: unknown, i: number): object => ({id: `l${i}`})))], 'shop').layers.length, 41)
    })

    it('keep the order by name when a state changes', (): void => {
        const names = (ready: number): string[] => workloadsOf(namespaceOverview({deployments: [deployment({name: 'b', ready: ready}), deployment({name: 'a'}), deployment({name: 'c'})]}, 'shop', {now: NOW})).map(({name}: WorkloadView): string => name)
        assert.deepStrictEqual([names(0), names(3)], [['a', 'b', 'c'], ['a', 'b', 'c']])
    })

    it('are never made up: without a label it is the default one, whatever the image, the name, the kind or an Ingress says', (): void => {
        const image = (name: string, value: string, kind: object = {}): KubeObject => deployment({name: name, spec: {template: {metadata: {labels: {app: name}}, spec: {containers: [{image: value}]}}, ...kind}})
        const data: ClusterData = {
            deployments: [image('cache', 'docker.io/library/redis:8'), image('front', 'own/front:1'), image('edge-gateway', 'own/edge:1'), layered('done', 'web')],
            statefulSets: [{...image('files', 'own/files:1'), spec: {...image('files', 'own/files:1').spec, volumeClaimTemplates: [{metadata: {name: 'data'}}]}}], daemonSets: [daemonSet()], jobs: [job()], cronJobs: [cronJob()],
            services: [service('front', {app: 'front'})], ingresses: [ingress('main', [{service: 'front'}])]
        }
        const {groups} = namespaceOverview(data, 'shop', {now: NOW})
        assert.deepStrictEqual(groups.map(({key, workloads}: WorkloadGroup): unknown[] => [key, workloads.length]), [['web', 1], [DEFAULT_LAYER, 7]])
        assert.ok(groups[1].workloads.every(({layer}: WorkloadView): boolean => layer === undefined))
    })
})

describe('the small things', (): void => {
    it('read quantities', (): void => {
        const cases: [string, number | undefined][] = [['250m', 0.25], ['12345678n', 0.012345678], ['5u', 5e-6], ['1.5', 1.5], ['2k', 2000], ['129M', 129e6], ['128Mi', 2 ** 27], ['131072Ki', 2 ** 27], ['1Ti', 2 ** 40], ['1e3', 1000], ['', undefined], ['12X', undefined]]
        for (const [text, value] of cases) {
            const found: number | undefined = quantityOf(text)
            assert.ok(value === undefined ? found === undefined : Math.abs(found! - value) < 1e-9, text)
        }
    })

    it('shorten tags', (): void => {
        const cases: [string, string][] = [['nginx', 'latest'], ['host:5000/nginx', 'latest'], ['host:5000/nginx:1.2', '1.2'], [`nginx@sha256:${'ab12'.repeat(16)}`, 'ab12ab12ab12'], [`nginx:1.2@sha256:${'ab12'.repeat(16)}`, '1.2']]
        for (const [image, tag] of cases) assert.strictEqual(tagOf(image), tag)
    })

    it('know when a CronJob is due', (): void => {
        const cases: [string, string, string | undefined][] = [
            //NOW is a Monday, 10:00 UTC
            ['0 3 * * *', 'UTC', '2026-12-15T03:00:00.000Z'],
            ['*/15 * * * *', 'UTC', '2026-12-14T10:15:00.000Z'],
            ['0 10 * * *', 'UTC', '2026-12-15T10:00:00.000Z'],
            ['30 4 * * mon-fri', 'Europe/Berlin', '2026-12-15T03:30:00.000Z'],
            ['0 0 * * 7', 'UTC', '2026-12-20T00:00:00.000Z'],
            ['0 0 1 * 3', 'UTC', '2026-12-16T00:00:00.000Z'],
            ['0 0 29 2 *', 'UTC', '2028-02-29T00:00:00.000Z'],
            ['5/20 1,2 * jan *', 'UTC', '2027-01-01T01:05:00.000Z'],
            ['@monthly', 'Asia/Shanghai', '2026-12-31T16:00:00.000Z'],
            ['0 0 30 2 *', 'UTC', undefined], ['* * * *', 'UTC', undefined], ['61 * * * *', 'UTC', undefined], ['0 3 * * *', 'Nowhere/Else', undefined]
        ]
        for (const [expression, zone, expected] of cases) {
            const time: number | undefined = nextRun(expression, zone, NOW.getTime())
            assert.strictEqual(time === undefined ? undefined : new Date(time).toISOString(), expected, `${expression} ${zone}`)
        }
        //The night when the clock goes from 2 to 3: that run does not take place
        assert.strictEqual(new Date(nextRun('30 2 * * *', 'Europe/Berlin', Date.parse('2027-03-27T12:00:00Z'))!).toISOString(), '2027-03-29T00:30:00.000Z')
    })
})
