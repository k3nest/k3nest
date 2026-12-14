import type {KubeObject} from 'shared/health'

export const ports = [{name: 'dns', containerPort: 53, protocol: 'UDP'}, {name: 'dns-tcp', containerPort: 53, protocol: 'TCP'}]

export const object = (kind: string, spec: object, metadata: object = {}, rest: object = {}): KubeObject => ({
    apiVersion: kind === 'CronJob' || kind === 'Job' ? 'batch/v1' : 'apps/v1', kind, metadata: {name: 'web', namespace: 'shop', uid: 'u1', resourceVersion: '7', generation: 3, ...metadata} as KubeObject['metadata'], spec, ...rest
})

export const template = (spec: object, metadata: object = {labels: {app: 'web'}}): object => ({metadata, spec})

export const web = {name: 'web', image: 'registry.example/web:1.0.0'}

/**
 * Workloads as people really have them: the traps of other consoles among them
 */
export const FIXTURES: Record<string, KubeObject> = {
    plain: object('Deployment', {replicas: 2, selector: {matchLabels: {app: 'web'}}, template: template({containers: [web]})}, {annotations: {'deployment.kubernetes.io/revision': '3'}}),
    'a side container in front': object('Deployment', {replicas: 1, template: template({containers: [{name: 'proxy', image: 'envoy:1.30'}, web]})}),
    'the same port twice': object('Deployment', {replicas: 1, template: template({containers: [{...web, ports}]})}),
    'environment from everywhere': object('Deployment', {
        replicas: 3, template: template({
            containers: [{
                ...web, env: [{name: 'A', value: ''}, {name: 'B', valueFrom: {secretKeyRef: {name: 'db', key: 'password'}}}, {name: 'C', valueFrom: {configMapKeyRef: {name: 'c', key: 'k', optional: true}}}, {name: 'D', valueFrom: {fieldRef: {fieldPath: 'status.podIP'}}}],
                envFrom: [{prefix: 'X_', secretRef: {name: 'more'}}]
            }]
        })
    }),
    'annotations in the template': object('Deployment', {replicas: 1, template: template({containers: [web]}, {labels: {app: 'web'}, annotations: {'prometheus.io/scrape': 'true', 'a/b~c': 'd'}})}),
    'a field nobody knows yet': object('Deployment', {replicas: 1, fromTheFuture: {deep: [1, {x: null}]}, template: template({containers: [{...web, quantum: true}], futureList: [[1], [2]]})}),
    'claim templates': object('StatefulSet', {replicas: 3, serviceName: 'web', volumeClaimTemplates: [{metadata: {name: 'data'}, spec: {resources: {requests: {storage: '1Gi'}}}}], template: template({containers: [{...web, volumeMounts: [{name: 'data', mountPath: '/data'}]}]})}),
    'on the network of the host': object('DaemonSet', {template: template({hostNetwork: true, containers: [web], initContainers: [{name: 'web', image: 'busybox:1'}]})}),
    'a schedule': object('CronJob', {schedule: '0 3 * * *', jobTemplate: {spec: {template: template({restartPolicy: 'Never', containers: [web]})}}}),
    'without labels and annotations': object('Deployment', {replicas: 1, template: {spec: {containers: [web]}}}),
    'from a chart': object('Deployment', {replicas: 1, template: template({containers: [web]})}, {labels: {'app.kubernetes.io/managed-by': 'Helm'}, annotations: {'meta.helm.sh/release-name': 'shop'}}),
    'owned by an operator': object('StatefulSet', {replicas: 1, template: template({containers: [web]})}, {ownerReferences: [{kind: 'Postgres', name: 'main', controller: true}]})
}
