import type {ClusterData, WorkloadKind} from 'shared/health'
import {advanceSample, changeSample, SAMPLE_NAMESPACE, sampleCluster, type SampleOptions, versionOf, versionsOf} from 'shared/samples'
import type {FakeKube} from './FakeKube.js'
import type {Change, KubeObject, ResourceType} from './objects.js'

/**
 * What the lists of the sample cluster are in Kubernetes
 */
const LISTS: Record<keyof ClusterData, [group: string, version: string, resource: string]> = {
    namespaces: ['', 'v1', 'namespaces'],
    nodes: ['', 'v1', 'nodes'], layouts: ['', 'v1', 'configmaps'], classes: ['networking.k8s.io', 'v1', 'ingressclasses'],
    deployments: ['apps', 'v1', 'deployments'],
    statefulSets: ['apps', 'v1', 'statefulsets'],
    daemonSets: ['apps', 'v1', 'daemonsets'],
    cronJobs: ['batch', 'v1', 'cronjobs'],
    jobs: ['batch', 'v1', 'jobs'],
    pods: ['', 'v1', 'pods'],
    services: ['', 'v1', 'services'],
    ingresses: ['networking.k8s.io', 'v1', 'ingresses'],
    routes: ['gateway.networking.k8s.io', 'v1', 'httproutes'], gateways: ['gateway.networking.k8s.io', 'v1', 'gateways'], gatewayClasses: ['gateway.networking.k8s.io', 'v1', 'gatewayclasses'], redirectors: ['traefik.io', 'v1alpha1', 'middlewares'],
    grpcRoutes: ['gateway.networking.k8s.io', 'v1', 'grpcroutes'],
    tlsRoutes: ['gateway.networking.k8s.io', 'v1', 'tlsroutes'],
    tcpRoutes: ['gateway.networking.k8s.io', 'v1', 'tcproutes'],
    udpRoutes: ['gateway.networking.k8s.io', 'v1', 'udproutes'],
    claims: ['', 'v1', 'persistentvolumeclaims'],
    warnings: ['', 'v1', 'events'],
    podMetrics: ['metrics.k8s.io', 'v1beta1', 'pods'],
    quotas: ['', 'v1', 'resourcequotas'],
    owners: ['postgresql.cnpg.io', 'v1', 'clusters']
}

/**
 * A node of k3nest
 */
export function sampleNode(name: string, index: number): KubeObject {
    return {
        apiVersion: 'v1',
        kind: 'Node',
        metadata: {name: name, labels: {'kubernetes.io/hostname': name, ...(index === 1 ? {'node-role.kubernetes.io/control-plane': 'true'} : {})}},
        spec: {podCIDR: `10.42.${index - 1}.0/24`},
        status: {
            conditions: [{type: 'MemoryPressure', status: 'False'}, {type: 'Ready', status: 'True'}],
            addresses: [{type: 'InternalIP', address: `10.89.0.${10 + index}`}, {type: 'Hostname', address: name}],
            nodeInfo: {kubeletVersion: 'v1.37.3+k3s1'}
        }
    }
}

/**
 * A Deployment with its pods and its Service
 */
export function sampleWorkload(namespace: string, name: string, replicas: number = 2, broken: boolean = false): KubeObject[] {
    const labels: Record<string, string> = {app: name}
    const container: object = {name: name, image: `registry.example/${name}:1.4.2`}
    const ready: number = broken ? replicas - 1 : replicas
    return [
        {
            apiVersion: 'apps/v1',
            kind: 'Deployment',
            metadata: {name: name, namespace: namespace, labels: labels, generation: 3},
            spec: {replicas: replicas, selector: {matchLabels: labels}, template: {metadata: {labels: labels}, spec: {containers: [container]}}},
            status: {observedGeneration: 3, replicas: replicas, updatedReplicas: replicas, readyReplicas: ready, availableReplicas: ready, conditions: [{type: 'Available', status: ready ? 'True' : 'False'}]}
        },
        ...Array.from({length: replicas}, (_: unknown, index: number): KubeObject => {
            const bad: boolean = broken && index === 0
            return {
                apiVersion: 'v1',
                kind: 'Pod',
                metadata: {name: `${name}-5d9c7b6f4-${'abcdefgh'[index % 8]}x${index}k2`, namespace: namespace, labels: {...labels, 'pod-template-hash': '5d9c7b6f4'}, ownerReferences: [{kind: 'ReplicaSet', name: `${name}-5d9c7b6f4`, controller: true}]},
                spec: {nodeName: `node${1 + index % 2}`, containers: [container]},
                status: {
                    phase: 'Running',
                    conditions: [{type: 'Ready', status: bad ? 'False' : 'True'}],
                    containerStatuses: [bad
                        ? {name: name, ready: false, restartCount: 7, state: {waiting: {reason: 'CrashLoopBackOff', message: 'back-off 5m0s restarting failed container'}}, lastState: {terminated: {exitCode: 1, finishedAt: new Date(Date.now() - 60000).toISOString()}}}
                        : {name: name, ready: true, restartCount: 0, state: {running: {startedAt: new Date(Date.now() - 3600000).toISOString()}}}]
                }
            }
        }),
        {
            apiVersion: 'v1',
            kind: 'Service',
            metadata: {name: name, namespace: namespace, labels: labels},
            spec: {type: 'ClusterIP', clusterIP: '10.43.0.80', selector: labels, ports: [{name: 'http', port: 80, targetPort: 8080, protocol: 'TCP'}]}
        }
    ]
}

/**
 * A few objects whose names and numbers the tests know: the namespaces shop and blog, two nodes, four workloads, one of them
 * with a pod that does not start, a ConfigMap and a Secret
 * @param kube
 */
export function fillSmall(kube: FakeKube): void {
    for (const name of ['shop', 'blog']) kube.objects.put({apiVersion: 'v1', kind: 'Namespace', metadata: {name: name}, status: {phase: 'Active'}})
    for (const index of [1, 2]) kube.objects.put(sampleNode(`node${index}`, index))
    for (const [namespace, name, replicas, broken] of [['shop', 'web', 3, false], ['shop', 'orders', 2, true], ['shop', 'cache', 1, false], ['blog', 'ghost', 1, false]] as [string, string, number, boolean][]) {
        sampleWorkload(namespace, name, replicas, broken).forEach((object: KubeObject): unknown => kube.objects.put(object))
    }
    fillConfiguration(kube, 'shop')
}

/**
 * What the sample cluster does not have, as no page of the health rules reads it
 */
function fillConfiguration(kube: FakeKube, namespace: string): void {
    kube.objects.put({apiVersion: 'v1', kind: 'ConfigMap', metadata: {name: 'web-config', namespace: namespace}, data: {'app.conf': 'workers = 4\n'}})
    kube.objects.put({
        apiVersion: 'v1',
        kind: 'Secret',
        metadata: {name: 'db', namespace: namespace, annotations: {'kubectl.kubernetes.io/last-applied-configuration': '{"stringData":{"password":"sample-value"}}'}},
        type: 'Opaque',
        data: {password: Buffer.from('sample-value').toString('base64')}
    })
}

/**
 * Bring the lists of the fake cluster to what the sample says. Only what is another object than before is put: that is what a
 * watch tells of
 */
function bring(kube: FakeKube, data: ClusterData, before: ClusterData = {}): void {
    for (const [list, place] of Object.entries(LISTS) as [keyof ClusterData, [string, string, string]][]) {
        const type: ResourceType = kube.objects.type(...place)!
        const former: Map<string, KubeObject> = new Map((before[list] ?? []).map((object: KubeObject): [string, KubeObject] => [`${object.metadata.namespace}/${object.metadata.name}`, object]))
        for (const object of data[list] ?? []) {
            const key: string = `${object.metadata.namespace}/${object.metadata.name}`
            if (former.get(key) !== object) kube.objects.put(object, type)
            former.delete(key)
        }
        for (const {metadata} of former.values()) kube.objects.remove(type, metadata.namespace, metadata.name)
    }
}

const WORKLOADS: [WorkloadKind, 'deployments' | 'statefulSets' | 'daemonSets'][] = [['Deployment', 'deployments'], ['StatefulSet', 'statefulSets'], ['DaemonSet', 'daemonSets']]

/**
 * Fill the fake cluster with the sample cluster of the health rules, every namespace with its pods. What somebody changes in
 * the workloads of SAMPLE_NAMESPACE is carried out, as their controllers do: their pods follow with the next ticks, and their
 * versions are kept
 * @param kube
 * @param options
 * @returns moves the namespace SAMPLE_NAMESPACE on by one tick
 */
export function fillSample(kube: FakeKube, options: Partial<SampleOptions> = {}): () => void {
    const all: SampleOptions = {now: new Date(), workloads: 50, scene: 'usual', layers: true, ...options}
    for (const {metadata} of sampleCluster({...all, open: null}).namespaces ?? []) {
        if (metadata.name !== SAMPLE_NAMESPACE) bring(kube, sampleCluster({...all, open: metadata.name}))
    }
    let data: ClusterData = sampleCluster({...all, open: SAMPLE_NAMESPACE})
    let tick: number = 0
    let own: boolean = true
    const versions: Map<string, number> = new Map()
    const keep = (kind: WorkloadKind, version: KubeObject, number: number): void => {
        const key: string = `${kind}/${version.metadata.name}`
        if (versions.get(key) === number) return
        versions.set(key, number)
        kube.objects.put(version, kube.objects.type('apps', 'v1', kind === 'Deployment' ? 'replicasets' : 'controllerrevisions'))
    }
    const show = (next: ClusterData, before?: ClusterData): void => {
        own = true
        bring(kube, next, before)
        for (const [kind, list] of WORKLOADS) for (const object of next[list] ?? []) {
            if (object.metadata.namespace !== SAMPLE_NAMESPACE) continue
            const [newest, older] = versionsOf(kind, object, next.pods)
            const known: boolean = versions.has(`${kind}/${newest.metadata.name}`)
            const number: number = kind === 'Deployment' ? Number(object.metadata.annotations?.['deployment.kubernetes.io/revision'] ?? 2) : object.metadata.generation ?? 2
            if (!before) keep(kind, older, number - 1)
            if (kind === 'Deployment' || !known) keep(kind, versionOf(kind, object, number, newest.metadata.creationTimestamp!), number)
        }
        data = next
        own = false
    }
    show(data)
    data.nodes?.forEach(({metadata}: KubeObject, index: number): unknown => kube.objects.put({metadata: {name: metadata.name}, usage: {cpu: `${240 + 170 * index}m`, memory: `${900 + 260 * index}Mi`}}, kube.objects.type('metrics.k8s.io', 'v1beta1', 'nodes')))
    fillConfiguration(kube, SAMPLE_NAMESPACE)
    kube.objects.follow(Number(kube.objects.version), ({type, kind: what, object}: Change): void => {
        const kind: WorkloadKind | undefined = WORKLOADS.find(([one]): boolean => one === type.kind)?.[0]
        if (own || !kind || what !== 'MODIFIED' || object.metadata.namespace !== SAMPLE_NAMESPACE) return
        //The answer to the change comes first
        setImmediate((): void => show(changeSample(data, kind, object, new Date()), data))
    })
    return (): void => show(advanceSample(data, ++tick, new Date()), data)
}
