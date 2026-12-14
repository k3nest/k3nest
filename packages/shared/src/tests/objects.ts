import type {KubeObject} from '../health/index.js'

/**
 * The time of the tests
 */
export const NOW: Date = new Date('2026-12-14T10:00:00Z')

/**
 * The time so many seconds ago, as Kubernetes writes it
 * @param seconds
 */
export function ago(seconds: number): string {
    return new Date(NOW.getTime() - seconds * 1000).toISOString().replace('.000Z', 'Z')
}

export const HOUR: number = 3600

export const DAY: number = 24 * HOUR

type Shape = Record<string, any>

/**
 * A container that runs and is ready
 * @param more
 */
export function container(more: Shape = {}): Shape {
    return {name: 'main', image: 'app:1', ready: true, started: true, restartCount: 0, state: {running: {startedAt: ago(DAY)}}, lastState: {}, ...more}
}

/**
 * A container that waits
 * @param reason
 * @param message
 * @param more
 */
export function waiting(reason: string, message?: string, more: Shape = {}): Shape {
    return container({ready: false, started: false, state: {waiting: {reason: reason, message: message}}, ...more})
}

/**
 * A container that ended so long ago, and how
 * @param seconds
 * @param exitCode
 * @param reason
 */
export function ended(seconds: number, exitCode: number = 1, reason: string = 'Error'): Shape {
    return {terminated: {exitCode: exitCode, reason: reason, startedAt: ago(seconds + 60), finishedAt: ago(seconds)}}
}

/**
 * A pod of the Deployment app: on node1, running and ready
 * @param more
 */
export function pod(more: { name?: string, owner?: Shape | null, labels?: Shape, metadata?: Shape, spec?: Shape, status?: Shape, ready?: string, readySince?: number } = {}): KubeObject {
    const labels: Record<string, string> = {app: 'app', 'pod-template-hash': 'abc', ...more.labels}
    return {
        metadata: {
            name: more.name ?? 'app-abc-1', namespace: 'shop', creationTimestamp: ago(DAY), labels: labels,
            ...(more.owner === null ? {} : {ownerReferences: [{kind: 'ReplicaSet', name: 'app-abc', controller: true, ...more.owner}]}), ...more.metadata
        },
        spec: {nodeName: 'node1', containers: [{name: 'main', image: 'app:1', resources: {limits: {memory: '100Mi'}}}], ...more.spec},
        status: {
            phase: 'Running', startTime: ago(DAY), containerStatuses: [container()],
            conditions: [
                {type: 'PodScheduled', status: 'True', lastTransitionTime: more.metadata?.creationTimestamp ?? ago(DAY)},
                {type: 'PodReadyToStartContainers', status: 'True', lastTransitionTime: ago(DAY)},
                {type: 'Ready', status: more.ready ?? 'True', lastTransitionTime: ago(more.readySince ?? DAY)}
            ],
            ...more.status
        }
    }
}

/**
 * A pod that has no node
 * @param seconds since when
 * @param message of the scheduler
 * @param more
 */
export function unscheduled(seconds: number, message?: string, more: Parameters<typeof pod>[0] = {}): KubeObject {
    return pod({
        ...more, metadata: {creationTimestamp: ago(seconds), ...more.metadata}, spec: {nodeName: undefined, ...more.spec},
        status: {phase: 'Pending', containerStatuses: undefined, conditions: [{type: 'PodScheduled', status: 'False', lastTransitionTime: ago(seconds), ...(message ? {reason: 'Unschedulable', message: message} : {})}]}
    })
}

/**
 * The Deployment app: as many pods as wanted are there, and the last rollout was finished
 * @param more ready is also how many are available
 */
export function deployment(more: { name?: string, wanted?: number, ready?: number, updated?: number, total?: number, metadata?: Shape, spec?: Shape, status?: Shape, available?: Shape, progress?: Shape, others?: Shape[] } = {}): KubeObject {
    const {name = 'app', wanted = 3, ready = wanted, updated = wanted, total = updated} = more
    return {
        metadata: {name: name, namespace: 'shop', generation: 5, creationTimestamp: ago(30 * DAY), annotations: {'deployment.kubernetes.io/revision': '5'}, ...more.metadata},
        spec: {
            replicas: wanted, selector: {matchLabels: {app: name}}, strategy: {type: 'RollingUpdate'},
            template: {metadata: {labels: {app: name}}, spec: {containers: [{name: 'main', image: 'registry.example:5000/team/app:1.2.3'}]}}, ...more.spec
        },
        status: {
            observedGeneration: 5, replicas: total, updatedReplicas: updated, readyReplicas: ready, availableReplicas: ready,
            conditions: [
                {type: 'Available', status: ready >= wanted ? 'True' : 'False', lastTransitionTime: ago(ready >= wanted ? 30 * DAY : HOUR), ...more.available},
                {type: 'Progressing', status: 'True', reason: 'NewReplicaSetAvailable', lastUpdateTime: ago(2 * DAY), lastTransitionTime: ago(30 * DAY), ...more.progress},
                ...more.others ?? []
            ],
            ...more.status
        }
    }
}

/**
 * The StatefulSet db
 * @param more
 */
export function statefulSet(more: { wanted?: number, ready?: number, metadata?: Shape, spec?: Shape, status?: Shape } = {}): KubeObject {
    const {wanted = 1, ready = wanted} = more
    return {
        metadata: {name: 'db', namespace: 'shop', generation: 1, creationTimestamp: ago(30 * DAY), ...more.metadata},
        spec: {replicas: wanted, template: {metadata: {labels: {app: 'db'}}, spec: {containers: [{name: 'main', image: 'mysql:8'}]}}, updateStrategy: {type: 'RollingUpdate', rollingUpdate: {partition: 0}}, ...more.spec},
        status: {observedGeneration: 1, replicas: wanted, updatedReplicas: wanted, readyReplicas: ready, availableReplicas: ready, currentRevision: 'db-1', updateRevision: 'db-1', ...more.status}
    }
}

/**
 * The DaemonSet agent
 * @param more
 */
export function daemonSet(more: { wanted?: number, ready?: number, metadata?: Shape, spec?: Shape, status?: Shape } = {}): KubeObject {
    const {wanted = 3, ready = wanted} = more
    return {
        metadata: {name: 'agent', namespace: 'shop', generation: 1, creationTimestamp: ago(30 * DAY), ...more.metadata},
        spec: {template: {metadata: {labels: {app: 'agent'}}, spec: {containers: [{name: 'main', image: 'agent:1'}]}}, updateStrategy: {type: 'RollingUpdate'}, ...more.spec},
        status: {observedGeneration: 1, desiredNumberScheduled: wanted, currentNumberScheduled: wanted, updatedNumberScheduled: wanted, numberReady: ready, numberAvailable: ready, ...more.status}
    }
}

/**
 * The owner of a pod that is not one of a Deployment
 * @param kind
 * @param name
 */
export function owner(kind: string, name: string): Shape {
    return {kind: kind, name: name}
}

export function job(more: { name?: string, metadata?: Shape, spec?: Shape, status?: Shape, conditions?: string[], reason?: string } = {}): KubeObject {
    return {
        metadata: {name: more.name ?? 'migrate', namespace: 'shop', creationTimestamp: ago(300), ...more.metadata},
        spec: {completions: 1, parallelism: 1, template: {spec: {containers: [{name: 'main', image: 'app:1'}]}}, ...more.spec},
        status: {
            startTime: ago(300),
            conditions: (more.conditions ?? []).map((type: string): Shape => ({type: type, status: 'True', reason: more.reason, message: 'given up', lastTransitionTime: ago(60)})), ...more.status
        }
    }
}

export function cronJob(more: { spec?: Shape, status?: Shape } = {}): KubeObject {
    return {
        metadata: {name: 'report', namespace: 'shop', creationTimestamp: ago(30 * DAY)},
        spec: {schedule: '0 3 * * *', jobTemplate: {spec: {template: {spec: {containers: [{name: 'main', image: 'report:1'}]}}}}, ...more.spec},
        status: {lastScheduleTime: '2026-12-14T03:00:00Z', lastSuccessfulTime: '2026-12-14T03:01:00Z', ...more.status}
    }
}

export function node(name: string, ready: 'True' | 'False' | 'Unknown' = 'True', more: { created?: number, since?: number, spec?: Shape, conditions?: Shape[] } = {}): KubeObject {
    return {
        metadata: {name: name, creationTimestamp: ago(more.created ?? 30 * DAY)},
        spec: more.spec ?? {},
        status: {conditions: [...more.conditions ?? [], {type: 'Ready', status: ready, lastTransitionTime: ago(more.since ?? 600), message: 'Kubelet stopped posting node status.'}]}
    }
}

export function claim(phase: 'Bound' | 'Pending' | 'Lost', more: { name?: string, created?: number, annotations?: Shape, spec?: Shape } = {}): KubeObject {
    return {
        metadata: {name: more.name ?? 'data', namespace: 'shop', creationTimestamp: ago(more.created ?? DAY), annotations: more.annotations ?? {}},
        spec: {storageClassName: 'local-path', resources: {requests: {storage: '5Gi'}}, ...more.spec},
        status: {phase: phase}
    }
}

export function service(name: string, selector: Shape | undefined, more: Shape = {}, status: Shape = {}): KubeObject {
    return {metadata: {name: name, namespace: 'shop'}, spec: {type: 'ClusterIP', selector: selector, ports: [{name: 'http', port: 80}], ...more}, status: status}
}

export function ingress(name: string, routes: { host?: string, path?: string, service: string, port?: Shape }[], more: Shape = {}): KubeObject {
    return {
        metadata: {name: name, namespace: 'shop'},
        spec: {rules: routes.map(({host, path, service: target, port}: typeof routes[number]): Shape => ({host: host, http: {paths: [{path: path ?? '/', backend: {service: {name: target, port: port ?? {number: 80}}}}]}})), ...more}
    }
}

export function warning(kind: string, name: string, reason: string, message: string, more: Shape = {}): KubeObject {
    return {metadata: {name: `${name}.${reason}`, namespace: 'shop'}, type: 'Warning', involvedObject: {kind: kind, namespace: 'shop', name: name}, reason: reason, message: message, count: 1, lastTimestamp: ago(30), ...more}
}
