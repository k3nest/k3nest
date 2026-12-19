import {describe, it} from 'node:test'
import assert from 'node:assert'
import {
    dutiesOf, judgeClaim, judgeNode, judgePod, namespaceOverview, podView, surroundings, type ClaimView, type ClusterData, type EntryView, type Judgement, type KubeObject, type Mark, type NamespaceOverview, type WorkloadView
} from '../health/index.js'
import {ago, claim, container, cronJob, daemonSet, DAY, deployment, ended, HOUR, ingress, job, node, NOW, owner, pod, service, statefulSet, unscheduled, waiting, warning} from './objects.js'

/**
 * What is found, as "mark code"
 */
function found(judgement: { mark: Mark, reason?: { code: string } }): string {
    return judgement.reason ? `${judgement.mark} ${judgement.reason.code}` : judgement.mark
}

function page(data: ClusterData): NamespaceOverview {
    return namespaceOverview(data, 'shop', {now: NOW, grouping: 'kind'})
}

function workloadIn(data: ClusterData): WorkloadView {
    const [workload, ...others]: WorkloadView[] = page(data).groups.flatMap(({workloads}: { workloads: WorkloadView[] }): WorkloadView[] => workloads)
    assert.strictEqual(others.length, 0)
    return workload
}

type Case<T> = [name: string, given: T, expected: string, params?: Record<string, string | number>]

function table<T>(cases: Case<T>[], judge: (given: T) => { mark: Mark, reason?: { code: string, params?: Record<string, string | number> } }): void {
    for (const [name, given, expected, params] of cases) it(`${name}: ${expected}`, (): void => {
        const judgement: ReturnType<typeof judge> = judge(given)
        assert.strictEqual(found(judgement), expected)
        for (const [key, value] of Object.entries(params ?? {})) assert.strictEqual(judgement.reason!.params![key], value, key)
    })
}

describe('the mark of a pod', (): void => {
    const pulling = (seconds: number): KubeObject => pod({
        ready: 'False', metadata: {creationTimestamp: ago(seconds)}, status: {phase: 'Pending', containerStatuses: [waiting('ContainerCreating')], conditions: [
            {type: 'PodScheduled', status: 'True', lastTransitionTime: ago(seconds)}, {type: 'PodReadyToStartContainers', status: 'True'}, {type: 'Ready', status: 'False', lastTransitionTime: ago(seconds)}
        ]}
    })
    const mounting = (seconds: number): KubeObject => {
        const waits: KubeObject = pulling(seconds)
        waits.status.conditions[1].status = 'False'
        return waits
    }
    const failing = (reason: string, message?: string): KubeObject => pod({ready: 'False', status: {phase: 'Pending', containerStatuses: [waiting(reason, message)]}})
    const crashed = (last: object): KubeObject => pod({ready: 'False', status: {containerStatuses: [waiting('CrashLoopBackOff', 'back-off 5m0s', {restartCount: 7, lastState: last})]}})
    //The node came back 60 s ago, and with it a new sandbox
    const rebooted = (endedAgo: number): KubeObject => {
        const back: KubeObject = pod({status: {containerStatuses: [container({restartCount: 3, lastState: ended(endedAgo, 255, 'Unknown')})]}})
        back.status.conditions[1].lastTransitionTime = ago(60)
        return back
    }
    const initial = (status: object): KubeObject => pod({
        ready: 'False', spec: {initContainers: [{name: 'prepare', image: 'tool:1'}, {name: 'second', image: 'tool:1'}]},
        status: {phase: 'Pending', initContainerStatuses: [container({name: 'prepare', ...status}), waiting('PodInitializing', undefined, {name: 'second'})], containerStatuses: [waiting('PodInitializing')]}
    })
    const missing: string = '0/3 nodes are available: 1 node(s) had untolerated taint {a: b}, 2 Insufficient memory. preemption: 0/3 nodes are available: 3 No preemption victims found for incoming pod.'

    table<KubeObject>([
        ['running and ready', pod(), 'ok'],
        ['running, not ready for 59 s', pod({ready: 'False', readySince: 59, status: {containerStatuses: [container({ready: false, state: {running: {startedAt: ago(59)}}})]}}), 'progress starting'],
        ['running, not ready while the startup probe runs', pod({
            ready: 'False', readySince: 900, spec: {containers: [{name: 'main', image: 'app:1', startupProbe: {}}]}, status: {containerStatuses: [container({ready: false, started: false})]}
        }), 'progress starting'],
        ['running, not ready for 60 s', pod({ready: 'False', readySince: 60, status: {containerStatuses: [container({ready: false})]}}), 'warning probeFailing', {container: 'main'}],
        ['ready for a day, and not since 10 s', pod({ready: 'False', readySince: 10, status: {containerStatuses: [container({ready: false})]}}), 'progress probeFailing'],
        ['without a node for 59 s', unscheduled(59, missing), 'progress scheduling'],
        ['no node takes it for 60 s', unscheduled(60, missing), 'failed unschedulable', {cause: 'memory', nodes: 3}],
        ['without a node for 60 s, and nobody says why', unscheduled(60), 'warning scheduling'],
        ['a claim it needs is not there', unscheduled(90, '0/3 nodes are available: persistentvolumeclaim "data" not found.'), 'failed configMissing', {kind: 'PersistentVolumeClaim', name: 'data'}],
        ['a claim it needs has no volume', unscheduled(90, '0/3 nodes are available: pod has unbound immediate PersistentVolumeClaims.'), 'failed claimNotBound'],
        ['pulling its image for 299 s', pulling(299), 'progress pulling', {image: 'app:1'}],
        ['pulling its image for 5 min', pulling(300), 'warning pulling'],
        ['making its volumes ready for 299 s', mounting(299), 'progress preparing'],
        ['making its volumes ready for 5 min', mounting(300), 'warning preparing'],
        ['CrashLoopBackOff', crashed(ended(30, 1)), 'failed crashLoop', {container: 'main', exitCode: 1, restarts: 7}],
        ['CrashLoopBackOff, killed for its memory', crashed(ended(30, 137, 'OOMKilled')), 'failed outOfMemory', {limit: '100Mi', restarts: 7}],
        ['ErrImagePull', failing('ErrImagePull', 'failed to resolve reference "app:1": app:1: not found'), 'failed imagePullFailed', {image: 'app:1', cause: 'notFound'}],
        ['ImagePullBackOff', failing('ImagePullBackOff', 'Back-off pulling image "app:1": ErrImagePull: 401 Unauthorized'), 'failed imagePullFailed', {cause: 'denied'}],
        ['an image behind a name that is not known', failing('ErrImagePull', 'dial tcp: lookup registry.example on 10.89.0.1:53: no such host'), 'failed imagePullFailed', {cause: 'unreachable'}],
        ['an image for another architecture', failing('ErrImagePull', 'no match for platform in manifest: not found'), 'failed imagePullFailed', {cause: 'platform'}],
        ['InvalidImageName', failing('InvalidImageName'), 'failed imageNameInvalid'],
        ['CreateContainerConfigError, a ConfigMap', failing('CreateContainerConfigError', 'configmap "app-config" not found'), 'failed configMissing', {kind: 'ConfigMap', name: 'app-config'}],
        ['CreateContainerConfigError, a key', failing('CreateContainerConfigError', 'couldn\'t find key TOKEN in Secret shop/app-keys'), 'failed configMissing', {kind: 'Secret', name: 'app-keys', key: 'TOKEN'}],
        ['CreateContainerConfigError, something else', failing('CreateContainerConfigError', 'container has runAsNonRoot and image will run as root'), 'failed containerNotCreated'],
        ['CreateContainerError', failing('CreateContainerError'), 'failed containerNotCreated'],
        ['RunContainerError', failing('RunContainerError'), 'failed containerNotStarted'],
        ['ready again, a container ended 599 s ago', pod({status: {containerStatuses: [container({restartCount: 7, lastState: ended(599, 2)})]}}), 'ok restarted', {restarts: 7, exitCode: 2, at: ago(599)}],
        ['ready again, killed for its memory', pod({status: {containerStatuses: [container({restartCount: 2, lastState: ended(30, 137, 'OOMKilled')})]}}), 'ok outOfMemory', {restarts: 2}],
        ['ready again, a container ended 10 min ago', pod({status: {containerStatuses: [container({restartCount: 7, lastState: ended(600)})]}}), 'ok'],
        ['started again with its node, 60 s ago', rebooted(90), 'ok'],
        ['started again with its node, and ended by itself since', rebooted(30), 'ok restarted'],
        ['starting again after it ended', pod({ready: 'False', readySince: 5, status: {containerStatuses: [container({ready: false, restartCount: 2, lastState: ended(5)})]}}), 'warning restarted'],
        ['between the end and the next start', pod({ready: 'False', readySince: 5, status: {containerStatuses: [container({ready: false, state: ended(5, 3)})]}}), 'warning restarted', {exitCode: 3}],
        ['ended again, and not yet held back', pod({ready: 'False', readySince: 900, status: {containerStatuses: [container({ready: false, restartCount: 7, state: ended(1, 3), lastState: ended(300, 3)})]}}), 'failed crashLoop', {exitCode: 3, restarts: 7}],
        ['ended again, after it ran for a day', pod({ready: 'False', readySince: 1, status: {containerStatuses: [container({ready: false, restartCount: 1, state: {terminated: {exitCode: 3, startedAt: ago(DAY), finishedAt: ago(1)}}})]}}), 'warning restarted'],
        ['an init container runs', initial({state: {running: {startedAt: ago(5)}}, ready: false}), 'warning initializing', {container: 'prepare', step: 1, steps: 2}],
        ['an init container fails', initial({state: {waiting: {reason: 'CrashLoopBackOff'}}, lastState: ended(20, 2), restartCount: 4, ready: false}), 'failed initFailed', {container: 'prepare', exitCode: 2, restarts: 4}],
        ['an init container failed once', initial({state: ended(3, 2), ready: false}), 'warning initFailed'],
        ['an init container failed again', initial({state: ended(3, 2), restartCount: 4, ready: false}), 'failed initFailed'],
        ['completed', pod({status: {phase: 'Succeeded'}}), 'ok completed'],
        ['evicted', pod({status: {phase: 'Failed', reason: 'Evicted', containerStatuses: undefined}}), 'failed evicted'],
        ['failed', pod({status: {phase: 'Failed', containerStatuses: [container({state: ended(5, 4)})]}}), 'failed podFailed', {exitCode: 4}],
        ['ending, 59 s over its time', pod({metadata: {deletionTimestamp: ago(59)}}), 'progress terminating'],
        ['ending, a minute over its time', pod({metadata: {deletionTimestamp: ago(60)}}), 'warning cannotEnd', {node: 'node1'}],
        ['ready, on a node that is lost', pod({spec: {nodeName: 'node2'}}), 'unknown nodeLost', {node: 'node2'}],
        ['ending since an hour, on a node that is lost', pod({spec: {nodeName: 'node2'}, metadata: {deletionTimestamp: ago(HOUR)}}), 'unknown nodeLost'],
        ['on a node that says it is not ready', pod({spec: {nodeName: 'node3'}}), 'unknown nodeNotReady']
    ], (given: KubeObject): Judgement => judgePod(given, surroundings({nodes: [node('node1'), node('node2', 'Unknown'), node('node3', 'False')]}, NOW)))

    it('finds the cause in the warnings where the pod does not tell it', (): void => {
        const judge = (given: KubeObject, ...warnings: KubeObject[]): Judgement => judgePod(given, surroundings({warnings: warnings}, NOW))
        const back: Judgement = judge(failing('ImagePullBackOff', 'Back-off pulling image "app:1"'), warning('Pod', 'app-abc-1', 'Failed', 'Failed to pull image "app:1": 429 Too Many Requests'))
        assert.strictEqual(back.reason!.params!.cause, 'rateLimited')
        const mount: KubeObject = warning('Pod', 'app-abc-1', 'FailedMount', 'MountVolume.SetUp failed for volume "data" : timed out')
        assert.strictEqual(found(judge(mounting(59), mount)), 'progress mountFailed')
        assert.strictEqual(found(judge(mounting(60), mount)), 'warning mountFailed')
        assert.strictEqual(found(judge(mounting(5), warning('Pod', 'app-abc-1', 'FailedMount', 'MountVolume.SetUp failed for volume "tls" : secret "tls" not found'))), 'failed configMissing')
        //Such a warning stays for an hour, also when the volume was there at the second try
        assert.strictEqual(found(judge(pulling(120), mount)), 'progress pulling')
        const probe: Judgement = judge(pod({ready: 'False', readySince: 90, status: {containerStatuses: [container({ready: false})]}}), warning('Pod', 'app-abc-1', 'Unhealthy', 'Readiness probe failed: 503'))
        assert.deepStrictEqual([probe.reason!.params!.probe, probe.reason!.raw], ['readiness', 'Readiness probe failed: 503'])
    })

    it('says that a health check is why a container ends again and again', (): void => {
        const check: KubeObject = warning('Pod', 'app-abc-1', 'Unhealthy', 'Liveness probe failed: cat: can\'t open \'/no/such/file\': No such file or directory\n', {
            lastTimestamp: ago(200), involvedObject: {kind: 'Pod', namespace: 'shop', name: 'app-abc-1', fieldPath: 'spec.containers{main}'}
        })
        const judge = (last: object, ...warnings: KubeObject[]): string => {
            const {mark, reason}: Judgement = judgePod(crashed(last), surroundings({warnings: warnings}, NOW))
            return `${mark} ${reason!.code} ${reason!.params!.probe ?? reason!.params!.exitCode} ${reason!.params!.restarts}`
        }
        for (const code of [0, 137, 143]) assert.strictEqual(judge(ended(20, code), check), 'failed probeFailing liveness 7')
        assert.strictEqual(judge(ended(20, 1), check), 'failed crashLoop 1 7', 'it fails by itself')
        assert.strictEqual(judge(ended(20, 0)), 'failed crashLoop 0 7')
        assert.strictEqual(judge(ended(20, 0), {...check, lastTimestamp: ago(900)}), 'failed crashLoop 0 7', 'that was long ago')
        assert.strictEqual(judge(ended(20, 0), {...check, message: 'Readiness probe failed: 503'}), 'failed crashLoop 0 7', 'nothing is ended because of that one')
        assert.strictEqual(judge(ended(20, 0), {...check, involvedObject: {...check.involvedObject, fieldPath: 'spec.containers{other}'}}), 'failed crashLoop 0 7')
        assert.strictEqual(found(judgePod(pod({status: {containerStatuses: [container({restartCount: 1, lastState: ended(60, 137)})]}}), surroundings({warnings: [check]}, NOW))), 'ok restarted', 'it passes again')
    })

    it('finds the ConfigMap or Secret in which a volume lacks a key', (): void => {
        const judge = (type: string, volumes: object[]): Judgement => judgePod({...mounting(5), spec: {...mounting(5).spec, volumes: volumes}}, surroundings({
            warnings: [warning('Pod', 'app-abc-1', 'FailedMount', `MountVolume.SetUp failed for volume "data" : ${type} references non-existent ${type === 'secret' ? 'secret' : 'config'} key: lacking`)]
        }, NOW))
        const items: object = {items: [{key: 'lacking', path: 'x'}]}
        assert.deepStrictEqual(judge('configmap', [{name: 'other', configMap: {name: 'whole'}}, {name: 'data', configMap: {name: 'settings', ...items}}]).reason!.params, {kind: 'ConfigMap', name: 'settings', key: 'lacking'})
        assert.strictEqual(judge('secret', [{name: 'data', secret: {secretName: 'keys', ...items}}]).reason!.params!.name, 'keys')
        assert.strictEqual(judge('configmap', [{name: 'data', projected: {sources: [{secret: {name: 'keys', ...items}}, {configMap: {name: 'both', ...items}}]}}]).reason!.params!.name, 'both')
        assert.strictEqual(judge('configmap', []).reason!.params!.name, '')
    })

    it('does not take the beginning of a namespace for a trouble', (): void => {
        const early = (seconds: number): string => found(judgePod(mounting(seconds), surroundings({warnings: [
            warning('Pod', 'app-abc-1', 'FailedMount', 'MountVolume.SetUp failed for volume "kube-api-access-2sv58" : configmap "kube-root-ca.crt" not found')
        ]}, NOW)))
        assert.deepStrictEqual([early(5), early(60)], ['progress configMissing', 'warning configMissing'])
    })

    it('sees a container that needs nearly all its memory', (): void => {
        const using = (memory: string): string => found(judgePod(pod(), surroundings({podMetrics: [{metadata: {name: 'app-abc-1', namespace: 'shop'}, containers: [{name: 'main', usage: {cpu: '12345678n', memory: memory}}]}]}, NOW)))
        assert.strictEqual(using('92159Ki'), 'ok')
        assert.strictEqual(using('92160Ki'), 'warning memoryNearLimit')
    })
})

describe('the containers of a pod', (): void => {
    const seen = (more: Parameters<typeof pod>[0]): object => podView(pod(more), surroundings({}, NOW)).containers
    const two: object[] = [{name: 'main', image: 'app:1'}, {name: 'side', image: 'tool:1'}]

    it('are counted as kubectl counts them', (): void => {
        assert.deepStrictEqual(seen({}), {ready: 1, total: 1})
        assert.deepStrictEqual(seen({spec: {containers: two}, status: {containerStatuses: [container(), waiting('CrashLoopBackOff', undefined, {name: 'side'})]}}), {ready: 1, total: 2})
    })

    it('count before any was created', (): void => assert.deepStrictEqual(seen({spec: {containers: two}, status: {phase: 'Pending', containerStatuses: undefined}}), {ready: 0, total: 2}))

    it('count the sidecars, and not those that only prepare', (): void => {
        const initContainers: object[] = [{name: 'prepare', image: 'tool:1'}, {name: 'proxy', image: 'tool:1', restartPolicy: 'Always'}]
        const done: object = container({name: 'prepare', ready: true, state: ended(60, 0, 'Completed')})
        assert.deepStrictEqual(seen({spec: {initContainers}, status: {initContainerStatuses: [done, container({name: 'proxy'})]}}), {ready: 2, total: 2})
        assert.deepStrictEqual(seen({spec: {initContainers}, status: {initContainerStatuses: [done, waiting('ContainerCreating', undefined, {name: 'proxy'})]}}), {ready: 1, total: 2})
    })
})

describe('the mark of a workload', (): void => {
    const pods = (...some: KubeObject[]): KubeObject[] => some.map((one: KubeObject, index: number): KubeObject => ({...one, metadata: {...one.metadata, name: `app-abc-${index}`}}))
    const crashing: KubeObject = pod({ready: 'False', status: {containerStatuses: [waiting('CrashLoopBackOff', '', {restartCount: 4, lastState: ended(20)})]}})
    const restarted: KubeObject = pod({status: {containerStatuses: [container({restartCount: 1, lastState: ended(20)})]}})
    const starting: KubeObject = pod({ready: 'False', readySince: 20, metadata: {creationTimestamp: ago(25)}, status: {containerStatuses: [container({ready: false, state: {running: {startedAt: ago(20)}}})]}})
    const unready: KubeObject = pod({ready: 'False', readySince: 200, status: {containerStatuses: [container({ready: false})]}})
    const lost: KubeObject = pod({spec: {nodeName: 'node2'}})
    const rolling: object = {status: 'True', reason: 'ReplicaSetUpdated'}
    const fresh: { metadata: object, available: object, progress: object } = {
        metadata: {creationTimestamp: ago(90), generation: 1}, available: {status: 'False', lastTransitionTime: ago(90)}, progress: rolling
    }
    const nodes: KubeObject[] = [node('node1'), node('node2', 'Unknown')]
    const shop = (object: KubeObject, some?: KubeObject[]): ClusterData => ({deployments: [object], nodes: nodes, ...(some ? {pods: some} : {})})

    table<ClusterData>([
        ['all is there', shop(deployment(), pods(pod(), pod(), pod())), 'ok'],
        ['all is there, pods not loaded', shop(deployment()), 'ok'],
        ['replicas: 0', shop(deployment({wanted: 0})), 'idle stopped'],
        ['none available for an hour', shop(deployment({ready: 0})), 'failed noneRunning', {ready: 0, wanted: 3}],
        ['none available, and why', shop(deployment({ready: 0}), pods(unready, unready, unready)), 'failed probeFailing', {ready: 0, wanted: 3}],
        ['none available for 59 s', shop(deployment({ready: 0, available: {lastTransitionTime: ago(59)}})), 'progress starting'],
        ['none available for 59 s, but crashing', shop(deployment({ready: 0, available: {lastTransitionTime: ago(59)}}), pods(crashing)), 'failed crashLoop'],
        ['a first start', shop(deployment({ready: 0, ...fresh})), 'progress starting'],
        ['a first start that pulls its image', shop(deployment({ready: 0, wanted: 1, ...fresh}), pods(unscheduled(20))), 'progress scheduling'],
        ['a first start with a health check that does not pass', shop(deployment({ready: 0, wanted: 1, ...fresh}), pods(unready)), 'warning probeFailing', {ready: 0, wanted: 1}],
        ['Progressing=False', shop(deployment({updated: 1, total: 4, progress: {status: 'False', reason: 'ProgressDeadlineExceeded'}})), 'failed rolloutStuck', {ready: 3, wanted: 3, updated: 1}],
        ['Progressing=False, and why', shop(deployment({updated: 1, total: 4, progress: {status: 'False', reason: 'ProgressDeadlineExceeded'}}), pods(pod(), pod(), pod(), unready)), 'failed probeFailing'],
        ['ReplicaFailure=True, a quota', shop(deployment({ready: 2, updated: 2, others: [{
            type: 'ReplicaFailure', status: 'True', message: 'pods "app-1" is forbidden: exceeded quota: team, requested: limits.memory=1Gi, used: limits.memory=8Gi, limited: limits.memory=8Gi'
        }]})), 'failed quotaReached', {quota: 'team', resource: 'limits.memory', ready: 2, wanted: 3}],
        ['ReplicaFailure=True, something else, and the rollout given up', shop(deployment({
            ready: 2, updated: 2, progress: {status: 'False'}, others: [{type: 'ReplicaFailure', status: 'True', message: 'serviceaccount "app" not found'}]
        })), 'failed podsRefused'],
        ['ReplicaFailure=True, more of the node than the namespace allows', shop(deployment({
            ready: 2, updated: 2, others: [{type: 'ReplicaFailure', status: 'True', message: 'pods "app-1" is forbidden: violates PodSecurity "baseline:latest": hostPath volumes (volume "h")'}]
        })), 'failed podsForbidden', {what: 'hostPath volumes', ready: 2, wanted: 3}],
        ['a failed pod, the others serve', shop(deployment({ready: 2}), pods(pod(), pod(), crashing)), 'failed crashLoop', {ready: 2, wanted: 3}],
        ['a pod that is well again', shop(deployment(), pods(pod(), pod(), restarted)), 'ok restarted', {ready: 3, wanted: 3}],
        ['a pod to look at', shop(deployment({ready: 2}), pods(pod(), pod(), unready)), 'warning probeFailing', {ready: 2, wanted: 3}],
        ['a pod on a lost node', shop(deployment({ready: 2}), pods(pod(), pod(), lost)), 'warning nodeLost', {node: 'node2', ready: 2, wanted: 3}],
        ['all pods on a lost node', shop(deployment({ready: 0, wanted: 1}), pods(lost)), 'failed nodeLost', {ready: 0}],
        ['too few, and nobody knows why', shop(deployment({ready: 2})), 'warning partlyRunning', {ready: 2, wanted: 3}],
        ['too few, and the missing one starts', shop(deployment({ready: 2}), pods(pod(), pod(), starting)), 'progress starting', {ready: 2, wanted: 3}],
        ['a generation nobody looked at', shop(deployment({metadata: {generation: 6}})), 'progress updating'],
        ['updated < wanted', shop(deployment({updated: 1, progress: rolling})), 'progress updating', {updated: 1, ready: 3, wanted: 3}],
        ['old pods left', shop(deployment({total: 4})), 'progress updating'],
        ['a rollout that takes all pods away first', shop(deployment({ready: 0, wanted: 1, spec: {strategy: {type: 'Recreate'}}, available: {lastTransitionTime: ago(100)}, progress: rolling})), 'progress updating', {ready: 0}],
        ['paused, with an update that has not arrived', shop(deployment({updated: 0, total: 3, spec: {paused: true}, progress: {status: 'Unknown', reason: 'DeploymentPaused'}})), 'ok'],
        ['paused, with a failed pod', shop(deployment({ready: 2, spec: {paused: true}}), pods(pod(), pod(), crashing)), 'failed crashLoop'],
        ['evicted leftovers do not count', shop(deployment(), pods(pod(), pod(), pod(), pod({status: {phase: 'Failed', reason: 'Evicted'}}))), 'ok'],
        ['what is ending does not count', shop(deployment(), pods(pod(), pod(), pod(), pod({metadata: {deletionTimestamp: ago(-20)}}))), 'ok'],
        ['left on a lost node after it was replaced', shop(deployment(), pods(pod(), pod(), pod(), pod({spec: {nodeName: 'node2'}, metadata: {deletionTimestamp: ago(300)}}))), 'ok'],
        ['made 59 s ago, without a status', shop({...deployment(), metadata: {name: 'app', namespace: 'shop', creationTimestamp: ago(59)}, status: {}}), 'progress starting'],
        ['made a minute ago, without a status', shop({...deployment(), metadata: {name: 'app', namespace: 'shop', creationTimestamp: ago(60)}, status: {}}), 'unknown noStatus'],

        ['a StatefulSet that serves', {statefulSets: [statefulSet()]}, 'ok'],
        ['a StatefulSet with replicas: 0', {statefulSets: [statefulSet({wanted: 0})]}, 'idle stopped'],
        ['a StatefulSet with nothing running', {statefulSets: [statefulSet({ready: 0})]}, 'failed noneRunning'],
        ['a StatefulSet whose only pod is replaced by a rollout', {
            statefulSets: [statefulSet({ready: 0, status: {updateRevision: 'db-2', updatedReplicas: 1}})], pods: [{...starting, metadata: {...starting.metadata, ownerReferences: [owner('StatefulSet', 'db')] as never}}]
        }, 'progress updating', {ready: 0, wanted: 1}],
        ['a StatefulSet whose only pod was just asked to end', {
            statefulSets: [statefulSet({ready: 0})], pods: [pod({name: 'db-0', owner: owner('StatefulSet', 'db'), metadata: {deletionTimestamp: ago(-25)}})]
        }, 'progress starting', {ready: 0, wanted: 1}],
        ['a StatefulSet whose pod is ready, and its status not up to date', {
            statefulSets: [statefulSet({ready: 0})], pods: [pod({name: 'db-0', owner: owner('StatefulSet', 'db'), readySince: 1})]
        }, 'progress starting'],
        ['a StatefulSet that is being updated', {statefulSets: [statefulSet({wanted: 3, status: {updateRevision: 'db-2', updatedReplicas: 1}})]}, 'progress updating'],
        ['a StatefulSet updated up to its partition', {statefulSets: [statefulSet({wanted: 3, spec: {updateStrategy: {rollingUpdate: {partition: 2}}}, status: {updateRevision: 'db-2', updatedReplicas: 1}})]}, 'ok'],

        ['a DaemonSet on all nodes', {daemonSets: [daemonSet()]}, 'ok'],
        ['a DaemonSet that fits no node', {daemonSets: [daemonSet({wanted: 0})]}, 'idle fitsNoNode'],
        ['a DaemonSet, its node is gone', {daemonSets: [daemonSet({ready: 2})], nodes: nodes, pods: [pod({owner: owner('DaemonSet', 'agent'), spec: {nodeName: 'node2'}})]}, 'warning nodeLost', {node: 'node2'}],
        ['a DaemonSet, its node is gone, pods not loaded', {daemonSets: [daemonSet({ready: 2})], nodes: nodes}, 'warning nodeLost', {node: 'node2'}],
        ['a DaemonSet that misses one pod while two nodes are gone', {daemonSets: [daemonSet({ready: 2})], nodes: [...nodes, node('node3', 'Unknown')]}, 'warning partlyRunning'],
        ['a DaemonSet, because of its pods', {daemonSets: [daemonSet({ready: 2})], nodes: nodes, pods: [{...unready, metadata: {...unready.metadata, ownerReferences: [owner('DaemonSet', 'agent')] as never}}]}, 'failed probeFailing'],
        ['a DaemonSet on a node that just joined', {daemonSets: [daemonSet({ready: 2})], nodes: [node('node1'), node('node3', 'False', {created: 60})]}, 'progress starting'],
        ['a DaemonSet that is being updated', {daemonSets: [daemonSet({ready: 2, status: {updatedNumberScheduled: 1}})]}, 'progress updating'],

        ['a Job that runs', {jobs: [job()]}, 'progress running'],
        ['a Job at its third try', {jobs: [job({status: {failed: 2, active: 1}})]}, 'warning retrying', {failed: 2}],
        ['a Job that failed', {jobs: [job({conditions: ['Failed'], reason: 'BackoffLimitExceeded'})]}, 'failed jobFailed', {cause: 'tries'}],
        ['a Job that is done', {jobs: [job({conditions: ['Complete']})]}, 'ok completed'],
        ['a Job that is suspended', {jobs: [job({spec: {suspend: true}})]}, 'idle suspended'],
        ['a Job whose image is not there', {jobs: [job()], pods: [pod({owner: owner('Job', 'migrate'), ready: 'False', status: {containerStatuses: [waiting('ImagePullBackOff')]}})]}, 'failed imagePullFailed'],

        ['a CronJob that is suspended', {cronJobs: [cronJob({spec: {suspend: true}})]}, 'idle suspended'],
        ['a CronJob that runs, after a run that failed', {cronJobs: [cronJob({status: {active: [{name: 'report-1'}], lastSuccessfulTime: undefined}})]}, 'progress running'],
        ['a CronJob whose last run failed', {cronJobs: [cronJob({status: {lastSuccessfulTime: '2026-12-13T03:01:00Z'}})]}, 'failed lastRunFailed', {at: '2026-12-14T03:00:00Z'}],
        ['a CronJob that never succeeded', {cronJobs: [cronJob({status: {lastSuccessfulTime: undefined}})]}, 'failed lastRunFailed'],
        ['a CronJob that waits for its next time', {cronJobs: [cronJob()]}, 'ok'],
        ['a CronJob that never ran', {cronJobs: [cronJob({status: {lastScheduleTime: undefined, lastSuccessfulTime: undefined}})]}, 'ok']
    ], workloadIn)

    it('tells the rollouts that are paused', (): void => {
        assert.strictEqual(workloadIn(shop(deployment({spec: {paused: true}}))).paused, true)
        assert.strictEqual(workloadIn(shop(deployment())).paused, undefined)
    })

    it('tells since when too few serve, not when a container ended the last time', (): void => {
        assert.strictEqual(workloadIn(shop(deployment({ready: 2}), pods(pod(), pod(), crashing))).since, ago(HOUR))
    })

    it('tells the cause of most pods, and of the one that has it longest', (): void => {
        const pulling = (seconds: number): KubeObject => pod({ready: 'False', metadata: {creationTimestamp: ago(seconds)}, status: {containerStatuses: [waiting('ImagePullBackOff', `for ${seconds}`)]}})
        const view: WorkloadView = workloadIn(shop(deployment({ready: 0, available: {lastTransitionTime: ago(30)}}), pods(crashing, pulling(400), pulling(500))))
        assert.deepStrictEqual([view.reason!.code, view.reason!.raw, view.since], ['imagePullFailed', 'for 500', ago(500)])
    })

    it('tells when a CronJob runs next only where the time zone is certain', (): void => {
        const schedule = (more: Parameters<typeof cronJob>[0]): WorkloadView['schedule'] => workloadIn({cronJobs: [cronJob(more)]}).schedule
        assert.deepStrictEqual(schedule({}), {expression: '0 3 * * *', last: '2026-12-14T03:00:00Z', next: '2026-12-15T03:00:00Z'})
        assert.strictEqual(schedule({spec: {timeZone: 'Asia/Shanghai'}})!.next, '2026-12-14T19:00:00Z')
        //Due at 3, and it ran at 2 of UTC: the clock of the server is another one
        assert.strictEqual(schedule({status: {lastScheduleTime: '2026-12-14T02:00:00Z'}})!.next, undefined)
    })
})

describe('the mark of a claim', (): void => {
    const asked: object = {'volume.kubernetes.io/storage-provisioner': 'rancher.io/local-path'}
    table<[KubeObject, { wanted: boolean, since?: string }, KubeObject[]?]>([
        ['bound', [claim('Bound'), {wanted: true}], 'ok'],
        ['pending without a user', [claim('Pending'), {wanted: false}], 'idle waitingForConsumer'],
        ['pending without a class, so that nothing will make it', [claim('Pending', {spec: {storageClassName: undefined}}), {wanted: false}], 'warning claimPending'],
        ['pending for 59 s', [claim('Pending', {created: 59, annotations: asked}), {wanted: true}], 'progress claimPending'],
        ['pending for a minute', [claim('Pending', {created: 60, annotations: asked}), {wanted: true}], 'warning claimPending'],
        ['pending for a day, its first user came 20 s ago', [claim('Pending'), {wanted: true, since: ago(20)}], 'progress claimPending'],
        ['its volume cannot be made', [claim('Pending', {annotations: asked}), {wanted: false}, [warning('PersistentVolumeClaim', 'data', 'ProvisioningFailed', 'no space')]], 'failed provisioningFailed'],
        ['lost', [claim('Lost'), {wanted: true}], 'failed claimLost']
    ], ([given, use, warnings]: [KubeObject, { wanted: boolean, since?: string }, KubeObject[]?]): Judgement => judgeClaim(given, use, surroundings({warnings: warnings}, NOW)))

    it('knows who uses it, and on which node it is', (): void => {
        const data: ClusterData = {
            statefulSets: [statefulSet({spec: {volumeClaimTemplates: [{metadata: {name: 'data'}}]}})],
            deployments: [deployment({spec: {template: {metadata: {}, spec: {containers: [], volumes: [{persistentVolumeClaim: {claimName: 'shared'}}]}}}})],
            pods: [pod({name: 'debug', owner: null, spec: {volumes: [{persistentVolumeClaim: {claimName: 'shared'}}]}})],
            claims: [claim('Bound', {name: 'shared', annotations: {'volume.kubernetes.io/selected-node': 'node3'}}), claim('Bound', {name: 'data-db-0'}), claim('Bound', {name: 'data-db-old'})]
        }
        assert.deepStrictEqual(page(data).claims.map(({name, usedBy, node: place}: ClaimView): unknown[] => [name, usedBy, place]), [
            ['data-db-0', ['db'], undefined], ['data-db-old', [], undefined], ['shared', ['app', 'debug'], 'node3']
        ])
    })
})

describe('the mark of an entry', (): void => {
    const ready: KubeObject = pod()
    const route = (more: Partial<ClusterData>, target: string = 'app', port?: object): ClusterData => ({
        deployments: [deployment({wanted: 1})], pods: [ready], services: [service('app', {app: 'app'})], ingresses: [ingress('main', [{host: 'shop.example', service: target, port: port}])], ...more
    })
    const TRAEFIK: KubeObject[] = [{metadata: {name: 'traefik', annotations: {'ingressclass.kubernetes.io/is-default-class': 'true'}}, spec: {controller: 'traefik.io/ingress-controller'}}]
    const redirector = (namespace: string): KubeObject => ({metadata: {name: 'k3nest-redirect', namespace: namespace}})
    const sentOn = (namespace: string): KubeObject => {
        const made: KubeObject = ingress('main', [{host: 'shop.example', service: 'app'}])
        return {...made, metadata: {...made.metadata, annotations: {'traefik.ingress.kubernetes.io/router.middlewares': `shop-limit@kubernetescrd, ${namespace}-k3nest-redirect@kubernetescrd`}}}
    }
    table<ClusterData>([
        ['to a workload that serves', route({}), 'ok'],
        ['to a Service that does not exist', route({}, 'gone'), 'failed serviceMissing', {service: 'gone'}],
        ['to a port the Service does not have', route({}, 'app', {number: 81}), 'failed portMissing', {port: 81}],
        ['of a class that is not there', route({classes: []}), 'warning noIngressClass'],
        ['of a class that is there', route({classes: [{kind: 'IngressClass', metadata: {name: 'traefik', annotations: {'ingressclass.kubernetes.io/is-default-class': 'true'}}}]}), 'ok'],
        ['of no class, and none is the default', route({classes: [{kind: 'IngressClass', metadata: {name: 'traefik'}}], ingresses: [{...ingress('main', [{host: 'shop.example', service: 'app'}]), spec: {...ingress('main', [{host: 'shop.example', service: 'app'}]).spec, ingressClassName: undefined}}]}), 'warning noIngressClass'],
        ['sent on to HTTPS by a Middleware that is there', route({classes: TRAEFIK, ingresses: [sentOn('traefik')], redirectors: [redirector('traefik')]}), 'ok'],
        ['sent on by one that is not there', route({classes: TRAEFIK, ingresses: [sentOn('edge')], redirectors: [redirector('traefik')]}), 'failed redirectMissing', {namespace: 'edge'}],
        ['sent on by one nobody knows of', route({classes: TRAEFIK, ingresses: [sentOn('edge')]}), 'ok'],
        ['sent on by one that is not there, but of another controller, which does not care', route({classes: [{...TRAEFIK[0], spec: {controller: 'k8s.io/ingress-nginx'}}], ingresses: [sentOn('edge')], redirectors: []}), 'ok'],
        ['to nowhere, of a class that is not there', route({classes: []}, 'gone'), 'failed serviceMissing', {service: 'gone'}],
        ['to a Service that matches nothing', route({services: [service('app', {app: 'other'})]}), 'warning serviceMatchesNothing', {service: 'app'}],
        ['to a workload that is stopped', route({deployments: [deployment({wanted: 0})], pods: []}), 'idle stopped'],
        ['to a workload with nothing running', route({deployments: [deployment({wanted: 1, ready: 0})], pods: []}), 'failed noneRunning'],
        ['to a Service without a selector', route({services: [service('app', undefined)]}), 'unknown backendsUnknown'],
        ['to one pod of a StatefulSet', route({
            statefulSets: [statefulSet()], services: [service('app', {'statefulset.kubernetes.io/pod-name': 'db-0'})], pods: [pod({name: 'db-0', owner: owner('StatefulSet', 'db'), labels: {'statefulset.kubernetes.io/pod-name': 'db-0'}})]
        }), 'ok'],
        ['to a pod made by hand', route({deployments: [], pods: [pod({owner: null})]}), 'ok'],
        ['the Services are not loaded', route({services: undefined}), 'unknown backendsUnknown'],
        ['nothing matches, but the pods are not loaded', route({deployments: [], pods: undefined}), 'unknown backendsUnknown']
    ], (data: ClusterData): EntryView => page(data).entries[0])

    const through = (more: object = {}, accepted: object[] = [{type: 'Accepted', status: 'True', reason: 'Accepted'}]): KubeObject => ({
        kind: 'HTTPRoute', metadata: {name: 'main', namespace: 'shop'},
        spec: {parentRefs: [{name: 'web', namespace: 'traefik'}], hostnames: ['shop.example'], rules: [{backendRefs: [{name: 'app', port: 80}]}], ...more},
        status: {parents: accepted.length ? [{conditions: accepted}] : []}
    }) as unknown as KubeObject
    const no = (reason: string): object[] => [{type: 'Accepted', status: 'False', reason: reason, message: 'no'}]
    const gateway = (listener: object, kinds: string[]): KubeObject => ({
        metadata: {name: 'web', namespace: 'traefik'}, spec: {gatewayClassName: 'traefik', listeners: [{name: 'one', port: 8443, allowedRoutes: {namespaces: {from: 'All'}}, ...listener}]},
        status: {listeners: [{name: 'one', supportedKinds: kinds.map((kind: string): object => ({kind: kind}))}]}
    }) as unknown as KubeObject
    table<ClusterData>([
        ['of a route that is taken', route({ingresses: [], routes: [through()]}), 'ok'],
        ['of a route nobody has looked at', route({ingresses: [], routes: [through({}, [])]}), 'warning routeUntaken', {gateway: 'web'}],
        ['of a route whose Gateway is gone', route({ingresses: [], routes: [{...through(), status: {parents: [{parentRef: {name: 'web', namespace: 'traefik'}, conditions: [{type: 'Accepted', status: 'True'}]}]}} as KubeObject], gateways: []}), 'warning routeUntaken', {gateway: 'web'}],
        ['of a route whose controller is gone', route({ingresses: [], routes: [{...through(), status: {parents: [{parentRef: {name: 'web', namespace: 'traefik'}, conditions: [{type: 'Accepted', status: 'True'}]}]}} as KubeObject], gateways: [{metadata: {name: 'web', namespace: 'traefik'}, spec: {gatewayClassName: 'traefik'}} as KubeObject], gatewayClasses: []}), 'warning routeUntaken'],
        ['of a route for a host without a listener', route({ingresses: [], routes: [through({}, no('NoMatchingListenerHostname'))]}), 'failed routeRefused', {cause: 'host'}],
        ['of a route from a namespace that may not', route({ingresses: [], routes: [through({}, no('NotAllowedByListeners'))]}), 'failed routeRefused', {cause: 'notAllowed'}],
        ['of a route that one of two Gateways takes', route({ingresses: [], routes: [through({}, [...no('NoMatchingParent'), {type: 'Accepted', status: 'True'}])]}), 'ok'],
        ['of a route to a Service that does not exist', route({ingresses: [], routes: [through({rules: [{backendRefs: [{name: 'gone', port: 80}]}]}, [])]}), 'failed serviceMissing', {service: 'gone'}],
        ['of a route to a port the Service does not have', route({ingresses: [], routes: [through({rules: [{backendRefs: [{name: 'app', port: 81}]}]})]}), 'failed portMissing', {port: 81}],
        ['of a TLS route without a listener for it, which Traefik calls not allowed', route({ingresses: [], tlsRoutes: [through({}, no('NotAllowedByListeners'))], gateways: [gateway({protocol: 'HTTPS'}, ['HTTPRoute', 'GRPCRoute'])]}), 'warning routeKindUntaken', {kind: 'TLSRoute', gateway: 'web'}],
        ['of a TCP route nobody has written into', route({ingresses: [], tcpRoutes: [through({}, [])], gateways: [gateway({protocol: 'TCP'}, ['HTTPRoute'])]}), 'warning routeKindUntaken', {kind: 'TCPRoute'}],
        ['of a TCP route that is taken', route({ingresses: [], tcpRoutes: [through()], gateways: [gateway({protocol: 'TCP'}, ['TCPRoute'])]}), 'ok'],
        ['of a TLS route for a host no listener has', route({ingresses: [], tlsRoutes: [through({}, no('NotAllowedByListeners'))], gateways: [gateway({protocol: 'TLS', hostname: 'other.example'}, ['TLSRoute'])]}), 'failed routeRefused', {cause: 'host'}],
        ['of a TLS route from a namespace that may not', route({ingresses: [], tlsRoutes: [through({}, no('NotAllowedByListeners'))], gateways: [gateway({protocol: 'TLS', allowedRoutes: {}}, ['TLSRoute'])]}), 'failed routeRefused', {cause: 'notAllowed'}],
        ['of an HTTP route whose own listener takes none from here, while another one does', route({ingresses: [], routes: [through({parentRefs: [{name: 'web', namespace: 'traefik', sectionName: 'inner'}]}, no('NotAllowedByListeners'))], gateways: [gateway({protocol: 'HTTP'}, ['HTTPRoute'])]}), 'failed routeRefused', {cause: 'notAllowed'}],
        ['of a Gateway that has said nothing yet', route({ingresses: [], tlsRoutes: [through({}, [])], gateways: [gateway({protocol: 'TLS'}, [])]}), 'warning routeUntaken', {gateway: 'web'}],
        ['of a route to another namespace', route({ingresses: [], routes: [through({rules: [{backendRefs: [{name: 'app', namespace: 'other', port: 80}]}]})]}), 'unknown backendsUnknown']
    ], (data: ClusterData): EntryView => page(data).entries[0])

    it('tells each host and path of a route, and which of them are secured', (): void => {
        const gateway = {metadata: {name: 'web', namespace: 'traefik'}, spec: {listeners: [{name: 'http', protocol: 'HTTP'}, {name: 'wild', protocol: 'HTTPS', hostname: '*.shop.example'}, {name: 'own', protocol: 'HTTPS', hostname: 'own.example'}]}} as unknown as KubeObject
        const entries = (routes: KubeObject[], gateways?: KubeObject[]): unknown[] => page(route({ingresses: [], routes, gateways})).entries.map(({host, path, tls, service}: EntryView): unknown[] => [host, path, tls, service])
        const rules: object[] = [{matches: [{path: {value: '/'}}, {path: {value: '/api'}}], backendRefs: [{name: 'app', port: 80}]}]
        assert.deepStrictEqual(entries([through({hostnames: ['a.shop.example', 'shop.example'], rules})], [gateway]), [['a.shop.example', '/', true, 'app'], ['a.shop.example', '/api', true, 'app'], ['shop.example', '/', false, 'app'], ['shop.example', '/api', false, 'app']])
        //Bound to one listener, it is not reached through the others
        assert.deepStrictEqual(entries([through({hostnames: ['own.example'], parentRefs: [{name: 'web', namespace: 'traefik', sectionName: 'http'}]})], [gateway]), [['own.example', '/', false, 'app']])
        //One that listens on the port for HTTP only is not either
        const doors = {...gateway, spec: {listeners: [{name: 'http', protocol: 'HTTP', port: 8000}, {name: 'own', protocol: 'HTTPS', port: 8443, hostname: 'own.example'}]}} as unknown as KubeObject
        assert.deepStrictEqual([8000, 8443].map((port: number): unknown[] => entries([through({hostnames: ['own.example'], parentRefs: [{name: 'web', namespace: 'traefik', port: port}]})], [doors])), [[['own.example', '/', false, 'app']], [['own.example', '/', true, 'app']]])
        assert.deepStrictEqual(entries([through({hostnames: undefined})]), [['*', '/', false, 'app']])
        //In a mesh a route is for who calls a Service from within, and another object than a Gateway may take it
        assert.deepStrictEqual(entries([through({parentRefs: [{group: '', kind: 'Service', name: 'app'}]})], []), [])
        const bySet: KubeObject = {...through({parentRefs: [{kind: 'ListenerSet', name: 'own'}]}), status: {parents: [{parentRef: {kind: 'ListenerSet', name: 'own'}, conditions: [{type: 'Accepted', status: 'True'}]}]}} as KubeObject
        assert.strictEqual(page(route({ingresses: [], routes: [bySet], gateways: []})).entries[0].mark, 'ok')
        //One that only redirects leads to nobody
        assert.deepStrictEqual(entries([through({rules: [{filters: [{type: 'RequestRedirect'}]}]})], [gateway]), [])
        assert.ok(workloadIn(route({ingresses: [], routes: [through()]})).entry)
    })

    it('tells what the other routes are for', (): void => {
        const of = (data: Partial<ClusterData>): string[] => page(route({ingresses: [], ...data})).entries.map(({host, path, tls, by}: EntryView): string => `${by?.kind} ${host}${path}${tls ? ' secured' : ''}`)
        const calls = (...methods: object[]): object => ({rules: [{matches: methods.map((method: object): object => ({method: method})), backendRefs: [{name: 'app', port: 80}]}]})
        assert.deepStrictEqual(of({grpcRoutes: [through(calls({service: 'shop.Cart', method: 'Add'}, {service: 'shop.Cart'}, {method: 'Check'}))]}), ['GRPCRoute shop.example/*/Check', 'GRPCRoute shop.example/shop.Cart', 'GRPCRoute shop.example/shop.Cart/Add'])
        assert.deepStrictEqual([...of({grpcRoutes: [through()]}), ...of({tlsRoutes: [through()]}), ...of({tcpRoutes: [through({hostnames: undefined})]})], ['GRPCRoute shop.example/', 'TLSRoute shop.example secured', 'TCPRoute *'])
    })

    it('tells the ports of the Services that are open by themselves', (): void => {
        const balancer = (ready: number): KubeObject => ({
            ...daemonSet({wanted: 3, ready: ready}), metadata: {name: 'svclb-app-1', namespace: 'kube-system', labels: {'svccontroller.k3s.cattle.io/svcname': 'app', 'svccontroller.k3s.cattle.io/svcnamespace': 'shop'}}
        })
        const open = (count: number): NamespaceOverview => page(route({
            ingresses: [], services: [service('app', {app: 'app'}, {type: 'LoadBalancer'}, {loadBalancer: {ingress: [{ip: '10.89.0.11'}]}})], daemonSets: [balancer(count)]
        }))
        assert.deepStrictEqual(open(3).entries, [{host: '10.89.0.11', path: '', port: 80, service: 'app', workload: 'app', tls: false, mark: 'ok'}])
        assert.deepStrictEqual([0, 2].map((count: number): string => found(open(count).entries[0])), ['failed balancerDown', 'warning balancerDown'])
        //It belongs to its Service, and is no application
        assert.strictEqual(open(3).total, 1)
    })

    it('knows which entries are secured, and which workloads have one', (): void => {
        const data: ClusterData = route({ingresses: [ingress('main', [{host: 'a.shop.example', service: 'app'}, {host: 'a.b.shop.example', service: 'app'}, {service: 'app'}], {tls: [{hosts: ['*.shop.example']}]})]})
        assert.deepStrictEqual(page(data).entries.map(({host, tls}: EntryView): unknown[] => [host, tls]), [['*', false], ['a.b.shop.example', false], ['a.shop.example', true]])
        const view: WorkloadView = workloadIn(data)
        assert.deepStrictEqual([view.service, view.entry, view.tag, view.nodes], [true, true, '1.2.3', ['node1']])
    })
})

describe('the mark of a node', (): void => {
    table<KubeObject>([
        ['ready', node('node1'), 'ok'],
        ['silent', node('node2', 'Unknown'), 'failed nodeLost', {node: 'node2'}],
        ['not ready', node('node2', 'False'), 'failed nodeNotReady'],
        ['joined 299 s ago', node('node2', 'False', {created: 299}), 'progress nodeJoining'],
        ['joined 5 min ago', node('node2', 'False', {created: 300}), 'failed nodeNotReady'],
        ['short of disk', node('node2', 'True', {conditions: [{type: 'DiskPressure', status: 'True'}]}), 'warning nodePressure', {resource: 'disk'}],
        ['takes no pods, on purpose', node('node2', 'True', {created: DAY, spec: {unschedulable: true}}), 'idle cordoned']
    ], (given: KubeObject): Judgement => judgeNode(given, NOW.getTime()))

    it('is beside what it does in the cluster', (): void => {
        const duties = (roles: string[], spec: object = {}): string => {
            const given: KubeObject = node('node1')
            return dutiesOf({...given, metadata: {...given.metadata, labels: Object.fromEntries(roles.map((role: string): [string, string] => [`node-role.kubernetes.io/${role}`, 'true']))}, spec: spec}).join(' ')
        }
        const taint = (key: string, effect: string = 'NoSchedule'): object => ({taints: [{key: key, effect: effect}]})
        assert.deepStrictEqual([duties(['control-plane', 'etcd']), duties(['control-plane']), duties(['master']), duties([])], ['controlPlane etcd workloads', 'controlPlane workloads', 'controlPlane workloads', 'workloads'])
        //As kubeadm makes its servers, and a node for one purpose
        assert.deepStrictEqual([duties(['control-plane', 'etcd'], taint('node-role.kubernetes.io/control-plane')), duties([], taint('dedicated', 'NoExecute'))], ['controlPlane etcd tainted', 'tainted'])
        //A wish is none, and what Kubernetes says of a node that has trouble goes by
        assert.deepStrictEqual([duties([], taint('slow', 'PreferNoSchedule')), duties([], taint('node.kubernetes.io/unreachable')), duties(['etcd'], {unschedulable: true, ...taint('node.kubernetes.io/unschedulable')})], ['workloads', 'workloads', 'etcd'])
    })
})
