import {describe, it} from 'node:test'
import assert from 'node:assert'
import {clusterOverview, namespaceOverview, type Attention, type ClusterData, type KubeObject} from '../health/index.js'
import {ago, claim, container, daemonSet, DAY, deployment, ended, HOUR, ingress, node, NOW, owner, pod, service, statefulSet, unscheduled, waiting, warning} from './objects.js'

function attention(data: ClusterData, namespace: string = 'shop'): Attention[] {
    return namespaceOverview(data, namespace, {now: NOW}).attention
}

function rows(some: Attention[]): string[] {
    return some.map(({mark, subject, reason}: Attention): string => `${mark} ${subject.kind} ${subject.name} ${reason.code}`)
}

/**
 * The only pod of a Deployment
 */
function podFor(name: string, more: Parameters<typeof pod>[0]): KubeObject {
    return pod({name: `${name}-abc-1`, owner: {name: `${name}-abc`}, ...more})
}

const NODES: KubeObject[] = [node('node1'), node('node2', 'Unknown', {since: 400})]

describe('what needs a person', (): void => {
    it('is nothing when all is well, stopped, or on its way', (): void => {
        assert.deepStrictEqual(attention({deployments: [deployment(), deployment({name: 'off', wanted: 0}), deployment({name: 'new', metadata: {generation: 6}})]}), [])
    })

    it('is one row for a lost node, whatever it takes along', (): void => {
        const gone: object = {spec: {nodeName: 'node2'}}
        const names: string[] = ['a', 'b', 'c']
        const data: ClusterData = {
            nodes: NODES,
            deployments: names.map((name: string): KubeObject => deployment({name: name, wanted: 1, ready: 0, available: {lastTransitionTime: ago(399)}})),
            statefulSets: [statefulSet({ready: 0})],
            daemonSets: [daemonSet({wanted: 2, ready: 1})],
            pods: [...names.map((name: string): KubeObject => podFor(name, gone)), pod({name: 'db-0', owner: owner('StatefulSet', 'db'), ...gone}), pod({name: 'agent-1', owner: owner('DaemonSet', 'agent'), ...gone})]
        }
        const found: Attention[] = attention(data)
        assert.deepStrictEqual(rows(found), ['failed Node node2 nodeLost'])
        assert.deepStrictEqual([found[0].affected, found[0].since, found[0].actions, found[0].id], [5, ago(400), ['node'], 'Node//node2'])
    })

    it('puts a pod that cannot be replaced down to the node its volume is on', (): void => {
        const left: KubeObject = podFor('app', {spec: {nodeName: 'node2'}, metadata: {deletionTimestamp: ago(90)}})
        const waits: KubeObject = unscheduled(90, '0/2 nodes are available: 1 node(s) didn\'t match PersistentVolume\'s node affinity, 1 node(s) had untolerated taint {node.kubernetes.io/unreachable: }.')
        const data: ClusterData = {nodes: NODES, deployments: [deployment({wanted: 1, ready: 0})], pods: [left, {...waits, metadata: {...waits.metadata, name: 'app-abc-2'}}]}
        assert.deepStrictEqual(rows(attention(data)), ['failed Node node2 nodeLost'])
        //The same when the pod on the lost node is gone already
        assert.deepStrictEqual(rows(attention({...data, pods: [waits]})), ['failed Node node2 nodeLost'])
        //With both nodes there it is a trouble of its own
        assert.deepStrictEqual(rows(attention({...data, nodes: [node('node1'), node('node2')], pods: [waits]})), ['failed Deployment app unschedulable'])
    })

    it('tells a second cause on its own', (): void => {
        const crashing: KubeObject = podFor('app', {name: 'app-abc-2', ready: 'False', status: {containerStatuses: [waiting('CrashLoopBackOff', '', {restartCount: 3, lastState: ended(30)})]}})
        const found: Attention[] = attention({nodes: NODES, deployments: [deployment({ready: 1})], pods: [podFor('app', {}), crashing, podFor('app', {name: 'app-abc-3', spec: {nodeName: 'node2'}})]})
        assert.deepStrictEqual(rows(found), ['failed Node node2 nodeLost', 'failed Deployment app crashLoop'])
        assert.deepStrictEqual([found[0].affected, found[1].reason.params!.ready, found[1].reason.params!.wanted], [1, 1, 3])
    })

    it('does not tell a lost node on the page of a namespace it does not touch, but on the one of the cluster', (): void => {
        const data: ClusterData = {nodes: NODES, deployments: [deployment({wanted: 1})], pods: [pod()]}
        assert.deepStrictEqual(attention(data), [])
        const [row]: Attention[] = clusterOverview(data, {now: NOW}).attention
        assert.deepStrictEqual([row.subject.name, row.affected], ['node2', 0])
    })

    it('without pods counts a Deployment to a lost node only when it broke at that moment, and does not say how many', (): void => {
        const broken = (name: string, seconds: number): KubeObject => deployment({name: name, wanted: 1, ready: 0, available: {lastTransitionTime: ago(seconds)}})
        const found: Attention[] = attention({nodes: NODES, deployments: [broken('with', 399), broken('before', 4000), broken('after', 200)], statefulSets: [statefulSet({ready: 0})], daemonSets: [daemonSet({ready: 2})]})
        assert.deepStrictEqual(rows(found), ['failed Deployment after noneRunning', 'failed Node node2 nodeLost', 'failed Deployment before noneRunning', 'failed StatefulSet db noneRunning'])
        assert.strictEqual(found[1].affected, undefined)
    })

    it('is one row for a claim without a volume and the workload that waits for it', (): void => {
        const asked: object = {'volume.kubernetes.io/storage-provisioner': 'x'}
        const volumes: object = {volumes: [{name: 'data', persistentVolumeClaim: {claimName: 'data'}}]}
        const template: object = {template: {metadata: {labels: {app: 'app'}}, spec: {containers: [], ...volumes}}}
        const blocked = (message: string): ClusterData => ({
            deployments: [deployment({wanted: 1, ready: 0, spec: template})], pods: [unscheduled(600, message, {spec: volumes})],
            claims: [claim('Pending', {created: 600, annotations: asked})], warnings: [warning('PersistentVolumeClaim', 'data', 'ProvisioningFailed', 'no space')]
        })
        const found: Attention[] = attention(blocked('pod has unbound immediate PersistentVolumeClaims'))
        assert.deepStrictEqual(rows(found), ['failed PersistentVolumeClaim data provisioningFailed'])
        assert.deepStrictEqual([found[0].affected, found[0].actions], [1, ['storage', 'events']])
        //The claim waits because the pod finds no node: then the pod is the cause
        const waits: ClusterData = {...blocked('0/2 nodes are available: 2 Insufficient cpu.'), claims: [claim('Pending')], warnings: []}
        assert.deepStrictEqual(rows(attention(waits)), ['failed Deployment app unschedulable'])
    })

    it('blames the Ingress for a Service that is missing, and the Service for a selector that fits nothing', (): void => {
        const data: ClusterData = {
            pods: [], services: [service('lonely', {app: 'gone'}), service('outside', undefined)],
            ingresses: [ingress('main', [{host: 'a', service: 'missing'}, {host: 'b', service: 'missing'}, {host: 'c', service: 'lonely'}, {host: 'd', service: 'other'}, {host: 'e', service: 'outside'}])]
        }
        assert.deepStrictEqual(attention(data).map(({id}: Attention): string => id), ['Ingress/shop/main/missing', 'Ingress/shop/main/other', 'Service/shop/lonely/serviceMatchesNothing'])
        //Without the pods nobody can say that nothing fits
        assert.deepStrictEqual(rows(attention({...data, pods: undefined, ingresses: []})), [])
        const route = (name: string, reason: string | null, to: string): KubeObject => ({
            metadata: {name: name, namespace: 'shop'}, spec: {parentRefs: [{name: 'web'}], rules: [{backendRefs: [{name: to, port: 80}]}, {backendRefs: [{name: to, port: 80}]}]},
            status: {parents: reason === null ? [] : [{conditions: [{type: 'Accepted', status: reason ? 'False' : 'True', reason: reason}]}]}
        }) as unknown as KubeObject
        const routes: KubeObject[] = [route('one', '', 'missing'), route('two', 'NoMatchingParent', 'outside'), route('three', null, 'outside'), route('four', null, 'outside')]
        assert.deepStrictEqual(attention({...data, ingresses: [], routes}).map(({id}: Attention): string => id).filter((id: string): boolean => id.startsWith('HTTPRoute')), ['HTTPRoute/shop/one/missing', 'HTTPRoute/shop/two/refused', 'HTTPRoute/shop/four/class'])
    })

    it('does not blame a Service for having nobody when an operator looks after it', (): void => {
        const replicas: KubeObject = service('db-ro', {role: 'replica'})
        assert.deepStrictEqual(rows(attention({deployments: [deployment()], pods: [pod()], services: [replicas]})), ['warning Service db-ro serviceMatchesNothing'])
        const owned: KubeObject = {...replicas, metadata: {...replicas.metadata, ownerReferences: [{apiVersion: 'postgresql.cnpg.io/v1', kind: 'Cluster', name: 'db', controller: true}]}}
        assert.deepStrictEqual(attention({deployments: [deployment()], pods: [pod()], services: [owned]}), [])
    })

    it('puts what has nothing running first, then what failed, then the rest, and the newest of them first', (): void => {
        const restarted = (seconds: number): object => ({ready: 'False', readySince: seconds, status: {containerStatuses: [container({ready: false, restartCount: 1, lastState: ended(seconds)})]}})
        const down = (name: string, seconds: number): KubeObject => deployment({name: name, ready: 0, available: {lastTransitionTime: ago(seconds)}})
        const stuck = (name: string, seconds: number): KubeObject => deployment({name: name, progress: {status: 'False', reason: 'ProgressDeadlineExceeded', lastTransitionTime: ago(seconds)}})
        const data: ClusterData = {
            deployments: [
                deployment({name: 'late', wanted: 1}), deployment({name: 'early', wanted: 1}), deployment({name: 'same-b', wanted: 1}), deployment({name: 'same-a', wanted: 1}),
                stuck('stuck-old', 2 * DAY), stuck('stuck-new', HOUR), down('down-old', DAY), down('down-new', 300), {...deployment({name: 'new'}), status: {}}
            ],
            pods: [podFor('late', restarted(20)), podFor('early', restarted(500)), podFor('same-b', restarted(100)), podFor('same-a', restarted(100))]
        }
        assert.deepStrictEqual(attention(data).map(({subject}: Attention): string => subject.name), ['down-new', 'down-old', 'stuck-new', 'stuck-old', 'late', 'same-a', 'same-b', 'early', 'new'])
    })

    it('tells the change before it went wrong, and offers to take it back where there is something to go back to', (): void => {
        const broken = (more: Parameters<typeof deployment>[0]): Attention => attention({
            deployments: [deployment({ready: 2, ...more})], pods: [podFor('app', {ready: 'False', metadata: {creationTimestamp: ago(300)}, status: {containerStatuses: [waiting('ImagePullBackOff')]}})]
        })[0]
        const recent: object = {lastUpdateTime: ago(310)}
        const found: Attention = broken({progress: recent, available: {lastTransitionTime: ago(300)}})
        assert.deepStrictEqual([found.changedBefore, found.actions], [ago(310), ['rollback', 'events']])
        assert.deepStrictEqual(broken({progress: recent, available: {lastTransitionTime: ago(300)}, metadata: {annotations: {'deployment.kubernetes.io/revision': '1'}}}).actions, ['events'])
        const unchanged: Attention = broken({available: {lastTransitionTime: ago(300)}})
        assert.deepStrictEqual([unchanged.changedBefore, unchanged.actions], [undefined, ['events']])
    })

    it('tells in which other namespaces something is wrong', (): void => {
        const elsewhere = (name: string, namespace: string, ready: number): KubeObject => deployment({name: name, ready: ready, metadata: {namespace: namespace}})
        const data: ClusterData = {deployments: [deployment({ready: 0}), elsewhere('x', 'media', 2), elsewhere('y', 'blog', 3), elsewhere('z', 'backup', 0)], pods: []}
        assert.deepStrictEqual(namespaceOverview(data, 'shop', {now: NOW}).elsewhere, ['backup', 'media'])
        assert.deepStrictEqual(namespaceOverview(data, 'media', {now: NOW}).elsewhere, ['backup', 'shop'])
        //A node that is told here already is not told again by the namespaces it takes along
        const gone: ClusterData = {
            nodes: NODES, pods: [podFor('app', {spec: {nodeName: 'node2'}})],
            deployments: [deployment({wanted: 1, ready: 0}), deployment({name: 'x', ready: 2, metadata: {namespace: 'media'}, available: {lastTransitionTime: ago(395)}})]
        }
        assert.deepStrictEqual(namespaceOverview(gone, 'shop', {now: NOW}).elsewhere, [])
        assert.deepStrictEqual(namespaceOverview({...gone, deployments: gone.deployments!.slice(1), pods: []}, 'shop', {now: NOW}).elsewhere, ['media'])
    })
})
