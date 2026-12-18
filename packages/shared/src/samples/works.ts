import {runsAt} from '../health/cron.js'
import {DESCRIPTION, LAYER_LABEL, type KubeObject} from '../health/index.js'
import type {Plan} from './catalogue.js'
import {chanceOf, codeOf, DAY, HOUR, iso, metricsOf, MINUTE, podOf, SECOND, settle, uidOf, type Rollout} from './objects.js'

/**
 * Where the sample is made: the time, and the nodes that take pods
 */
export interface Site {
    now: number
    nodes: string[]
    layers: boolean
    /**
     * How much memory the namespace may have as limits altogether, in GiB
     */
    quota: number
}

/**
 * A workload of the sample, with everything that belongs to it
 */
export interface Work {
    plan: Plan
    object: KubeObject
    pods: KubeObject[]
    /**
     * The runs of a CronJob
     */
    runs: KubeObject[]
    services: KubeObject[]
    ingresses: KubeObject[]
    claims: KubeObject[]
    warnings: KubeObject[]
    /**
     * The share of its memory limit a pod uses, where it matters
     */
    memory?: number
    rollout: Rollout
    /**
     * Whether no controller has looked at it yet
     */
    unseen?: true
    /**
     * How many nodes a DaemonSet is meant for
     */
    nodes: number
}

/**
 * The node for a pod: they are spread evenly, beginning with a different one for each workload
 * @param site
 * @param name
 * @param index
 */
export function nodeFor(site: Site, name: string, index: number): string {
    return site.nodes[(Math.floor(chanceOf(name) * site.nodes.length) + index) % site.nodes.length]
}

function templateOf(plan: Plan): KubeObject['spec'] {
    const variables: object[] = plan.port === 8080 ? [
        {name: 'LOG_LEVEL', valueFrom: {configMapKeyRef: {name: 'shop-config', key: 'LOG_LEVEL'}}},
        {name: 'DATABASE_PASSWORD', valueFrom: {secretKeyRef: {name: 'shop-database', key: 'password'}}}
    ] : []
    const probe: object = {httpGet: {path: '/ready', port: 'main', scheme: 'HTTP'}, timeoutSeconds: 1, periodSeconds: 10, successThreshold: 1, failureThreshold: 3}
    const container = (name: string, image: string, more: object): object => ({
        name: name, image: image, ...more, terminationMessagePath: '/dev/termination-log', terminationMessagePolicy: 'File', imagePullPolicy: 'IfNotPresent'
    })
    const served: boolean = plan.kind === 'Deployment' && plan.port !== undefined
    return {
        ...(plan.init ? {initContainers: [container('wait-for-database', plan.init, {command: ['sh', '-c', 'until nc -z mysql 3306; do sleep 1; done'], resources: {}})]} : {}),
        containers: [
            container(plan.name.length > 40 ? 'main' : plan.name, plan.image, {
                ...(plan.command ? {command: plan.command} : {}),
                ...(plan.port ? {ports: [{name: 'main', containerPort: plan.port, protocol: 'TCP'}]} : {}),
                ...(variables.length ? {env: variables} : {}),
                resources: {limits: {memory: `${plan.memory}Mi`}, requests: {cpu: '50m', memory: `${Math.floor(plan.memory / 2)}Mi`}},
                ...(served ? {readinessProbe: probe} : {}),
                ...(plan.claim ? {volumeMounts: [{name: 'data', mountPath: '/data'}]} : {})
            }),
            ...(plan.sidecar ? [container('proxy', plan.sidecar, {resources: {limits: {memory: '128Mi'}, requests: {cpu: '10m', memory: '32Mi'}}})] : [])
        ],
        ...(plan.claim && plan.kind !== 'StatefulSet' ? {volumes: [{name: 'data', persistentVolumeClaim: {claimName: `${plan.name}-data`}}]} : {}),
        ...(plan.nodeSelector ? {nodeSelector: plan.nodeSelector} : {}),
        restartPolicy: plan.kind === 'Job' || plan.kind === 'CronJob' ? 'Never' : 'Always',
        terminationGracePeriodSeconds: 30,
        dnsPolicy: 'ClusterFirst',
        schedulerName: 'default-scheduler',
        securityContext: {}
    }
}

function objectOf(plan: Plan, site: Site): KubeObject {
    const {kind, namespace, name} = plan
    const created: number = site.now - Math.max(plan.age * DAY, plan.changed * MINUTE)
    const selector: Record<string, string> = {'app.kubernetes.io/name': name}
    const labels: Record<string, string> = {...selector, ...(plan.application ? {'app.kubernetes.io/part-of': plan.application} : {})}
    const template: object = {metadata: {labels: labels}, spec: templateOf(plan)}
    const metadata: KubeObject['metadata'] = {
        name: name, namespace: namespace, uid: uidOf(`${kind}/${namespace}/${name}`), creationTimestamp: iso(created), generation: plan.revision,
        labels: {...labels, ...(site.layers && plan.layer ? {[LAYER_LABEL]: plan.layer} : {})}, ...(plan.description ? {annotations: {[DESCRIPTION]: plan.description}} : {})
    }
    const claims: object[] = plan.claim ? [{
        metadata: {name: 'data'}, spec: {accessModes: ['ReadWriteOnce'], resources: {requests: {storage: plan.claim}}, storageClassName: 'local-path', volumeMode: 'Filesystem'}
    }] : []
    switch (kind) {
        case 'Deployment':
            metadata.annotations = {...metadata.annotations, 'deployment.kubernetes.io/revision': String(plan.revision)}
            return {
                metadata: metadata,
                spec: {
                    replicas: plan.replicas, selector: {matchLabels: selector}, template: template, revisionHistoryLimit: 10, progressDeadlineSeconds: 600,
                    strategy: plan.strategy ? {type: plan.strategy} : {type: 'RollingUpdate', rollingUpdate: {maxUnavailable: '25%', maxSurge: '25%'}}
                }
            }
        case 'StatefulSet':
            return {
                metadata: metadata,
                spec: {
                    replicas: plan.replicas, serviceName: name, selector: {matchLabels: selector}, template: template, podManagementPolicy: 'OrderedReady',
                    updateStrategy: {type: 'RollingUpdate', rollingUpdate: {partition: 0}}, ...(claims.length ? {volumeClaimTemplates: claims} : {})
                }
            }
        case 'DaemonSet':
            return {metadata: metadata, spec: {selector: {matchLabels: selector}, template: template, updateStrategy: {type: 'RollingUpdate', rollingUpdate: {maxUnavailable: 1, maxSurge: 0}}, revisionHistoryLimit: 10}}
        case 'CronJob': {
            const due: number = dueBefore(plan, site.now - MINUTE)
            return {
                metadata: metadata,
                spec: {
                    schedule: plan.schedule, ...(plan.timeZone ? {timeZone: plan.timeZone} : {}), concurrencyPolicy: 'Forbid', suspend: false, successfulJobsHistoryLimit: 3, failedJobsHistoryLimit: 1,
                    jobTemplate: {spec: {template: template}}
                },
                status: {lastScheduleTime: iso(due), lastSuccessfulTime: iso(due + 40 * SECOND)}
            }
        }
        case 'Job':
            return {
                metadata: {...metadata, creationTimestamp: iso(site.now - plan.changed * MINUTE)},
                spec: {parallelism: 1, completions: 1, backoffLimit: 6, completionMode: 'NonIndexed', suspend: false, selector: {matchLabels: {'batch.kubernetes.io/job-name': name}}, template: template}
            }
    }
}

/**
 * When a CronJob of the sample ran last before a time
 */
function dueBefore(plan: Plan, time: number): number {
    const [minute] = plan.schedule!.replace('@hourly', '0').split(' ')
    const step: number = minute.startsWith('*/') ? Number(minute.slice(2)) * MINUTE : HOUR
    const offset: number = minute.startsWith('*/') ? 0 : Number(minute) * MINUTE
    let due: number = Math.floor((time - offset) / step) * step + offset
    for (let tries: number = 0; tries < 24 * 8 && !runsAt(plan.schedule!, plan.timeZone ?? 'UTC', due); tries++) due -= step
    return due
}

function serviceOf(plan: Plan, site: Site, object: KubeObject): KubeObject {
    const number: number = Math.floor(chanceOf(`${plan.namespace}/${plan.name}/ip`) * 250)
    const type: string = plan.service === 'LoadBalancer' || plan.service === 'NodePort' ? plan.service : 'ClusterIP'
    return {
        metadata: {name: plan.name, namespace: plan.namespace, uid: uidOf(`Service/${plan.namespace}/${plan.name}`), creationTimestamp: object.metadata.creationTimestamp, labels: object.spec.template.metadata.labels},
        spec: {
            type: type,
            clusterIP: plan.service === 'Headless' ? 'None' : `10.43.${number}.${1 + plan.name.length}`,
            selector: object.spec.selector.matchLabels,
            ports: [{name: 'main', protocol: 'TCP', port: plan.port === 8080 ? 80 : plan.port, targetPort: 'main', ...(type === 'ClusterIP' ? {} : {nodePort: 30000 + number})}]
        },
        status: {loadBalancer: type === 'LoadBalancer' ? {ingress: site.nodes.map((node: string): object => ({ip: `10.89.0.${10 + Number(node.replace(/\D/g, ''))}`}))} : {}}
    }
}

export const GATEWAY: { namespace: string, name: string } = {namespace: 'kube-system', name: 'k3nest-gateway'}

const conditions = (...all: [type: string, status: string, reason: string, message?: string][]): object[] => all.map(([type, status, reason, message = '']): object => ({type: type, status: status, reason: reason, message: message}))

const TAKEN: object[] = conditions(['Accepted', 'True', 'Accepted'], ['ResolvedRefs', 'True', 'ResolvedRefs'])

/**
 * The Gateway of the cluster, with a certificate for the shop
 */
export function gatewayOf(created: string): KubeObject {
    const fine: object[] = [...TAKEN, ...conditions(['Programmed', 'True', 'Programmed'])]
    const all: object = {namespaces: {from: 'All'}}
    return {
        metadata: {...GATEWAY, uid: uidOf('Gateway/k3nest-gateway'), creationTimestamp: created},
        spec: {gatewayClassName: 'traefik', listeners: [
            {name: 'http', port: 8000, protocol: 'HTTP', allowedRoutes: all},
            {name: 'https-all-shop.example', port: 8443, protocol: 'HTTPS', hostname: '*.shop.example', allowedRoutes: all, tls: {mode: 'Terminate', certificateRefs: [{group: '', kind: 'Secret', name: 'shop-example-tls', namespace: 'shop'}]}}
        ]},
        status: {conditions: fine, listeners: ['http', 'https-all-shop.example'].map((name: string): object => ({name: name, attachedRoutes: 1, supportedKinds: [{kind: 'HTTPRoute'}, {kind: 'GRPCRoute'}], conditions: fine}))}
    }
}

/**
 * An HTTPRoute, as Traefik has judged it
 * @param told what its controller says of it; null: nobody has looked at it
 */
export function routeOf(name: string, created: string, host: string, backends: { name: string, port: number, weight?: number }[], gateway: string = GATEWAY.name, told: [reason: string, message: string] | null | undefined = undefined): KubeObject {
    const parent: object = {name: gateway, namespace: GATEWAY.namespace}
    return {
        metadata: {name: name, namespace: 'shop', uid: uidOf(`HTTPRoute/shop/${name}`), creationTimestamp: created},
        spec: {parentRefs: [parent], hostnames: [host], rules: [{matches: [{path: {type: 'PathPrefix', value: '/'}}], backendRefs: backends}]},
        ...(told === null ? {} : {status: {parents: [{parentRef: parent, controllerName: 'traefik.io/gateway-controller', conditions: told ? conditions(['Accepted', 'False', ...told]) : TAKEN}]}})
    }
}

/**
 * A TCPRoute from a cluster with another controller. Traefik 3.7 writes nothing into one
 */
export function tcpRouteOf(name: string, created: string, backend: { name: string, port: number }): KubeObject {
    return {
        metadata: {name: name, namespace: 'shop', uid: uidOf(`TCPRoute/shop/${name}`), creationTimestamp: created},
        spec: {parentRefs: [{...GATEWAY, sectionName: 'mqtt'}], rules: [{backendRefs: [backend]}]}
    }
}

/**
 * An Ingress as Traefik takes it
 * @param namespace
 * @param name
 * @param created
 * @param rules
 */
export function ingressOf(namespace: string, name: string, created: string | undefined, rules: { host: string, path?: string, tls?: boolean, service: string, port: object }[]): KubeObject {
    const secured: string[] = rules.filter((rule: { tls?: boolean }): boolean => !!rule.tls).map((rule: { host: string }): string => rule.host)
    return {
        metadata: {name: name, namespace: namespace, uid: uidOf(`Ingress/${namespace}/${name}`), creationTimestamp: created},
        spec: {
            ingressClassName: 'traefik',
            rules: rules.map(({host, path, service, port}: typeof rules[number]): object => ({host: host, http: {paths: [{path: path ?? '/', pathType: 'Prefix', backend: {service: {name: service, port: port}}}]}})),
            ...(secured.length ? {tls: [{hosts: secured, secretName: `${name}-tls`}]} : {})
        },
        status: {loadBalancer: {ingress: [{ip: '10.89.0.11'}]}}
    }
}

/**
 * A claim of the class k3s brings along, which keeps the data on one node
 * @param namespace
 * @param name
 * @param size
 * @param created
 * @param node
 */
export function claimOf(namespace: string, name: string, size: string, created: string | undefined, node: string): KubeObject {
    const provisioner: string = 'rancher.io/local-path'
    return {
        metadata: {
            name: name, namespace: namespace, uid: uidOf(`Claim/${namespace}/${name}`), creationTimestamp: created,
            annotations: {
                'pv.kubernetes.io/bind-completed': 'yes', 'volume.beta.kubernetes.io/storage-provisioner': provisioner,
                'volume.kubernetes.io/storage-provisioner': provisioner, 'volume.kubernetes.io/selected-node': node
            }
        },
        spec: {accessModes: ['ReadWriteOnce'], resources: {requests: {storage: size}}, storageClassName: 'local-path', volumeMode: 'Filesystem', volumeName: `pvc-${uidOf(`Claim/${namespace}/${name}`)}`},
        status: {phase: 'Bound', accessModes: ['ReadWriteOnce'], capacity: {storage: size}}
    }
}

/**
 * The labels of a Job are the ones of its pods
 */
function finishJob(object: KubeObject, seconds: number): void {
    const started: number = Date.parse(object.metadata.creationTimestamp!)
    object.status = {
        startTime: iso(started), completionTime: iso(started + seconds * SECOND), succeeded: 1, ready: 0, terminating: 0,
        conditions: ['SuccessCriteriaMet', 'Complete'].map((type: string): object => ({
            type: type, status: 'True', reason: 'CompletionsReached', message: 'Reached expected number of succeeded pods', lastTransitionTime: iso(started + seconds * SECOND)
        }))
    }
}

/**
 * Make a run of a CronJob
 * @param work
 * @param due
 */
export function runOf(work: Work, due: number): KubeObject {
    const {namespace, name, uid} = work.object.metadata
    const run: string = `${name}-${Math.floor(due / MINUTE)}`
    const job: KubeObject = {
        metadata: {
            name: run, namespace: namespace, uid: uidOf(`Job/${namespace}/${run}`), creationTimestamp: iso(due), generation: 1,
            ownerReferences: [{apiVersion: 'batch/v1', kind: 'CronJob', name: name, uid: uid, controller: true, blockOwnerDeletion: true} as NonNullable<KubeObject['metadata']['ownerReferences']>[number]]
        },
        spec: {parallelism: 1, completions: 1, backoffLimit: 6, suspend: false, template: work.object.spec.jobTemplate.spec.template}
    }
    finishJob(job, 40)
    return job
}

/**
 * Make a workload of the sample, with which all is well
 * @param plan
 * @param site
 */
export function workOf(plan: Plan, site: Site): Work {
    const object: KubeObject = objectOf(plan, site)
    const {namespace, name, kind} = plan
    const changed: number = Math.max(site.now - plan.changed * MINUTE, Date.parse(object.metadata.creationTimestamp!))
    const everywhere: boolean = kind === 'DaemonSet'
    const work: Work = {
        plan: plan, object: object, pods: [], runs: [], services: [], ingresses: [], claims: [], warnings: [], rollout: {changed: changed}, nodes: everywhere && !plan.nodeSelector ? site.nodes.length : 0
    }
    if (kind === 'CronJob') work.runs.push(runOf(work, Date.parse(object.status.lastScheduleTime)))
    else if (kind === 'Job') finishJob(object, 75)
    else {
        const count: number = everywhere ? work.nodes : plan.replicas
        for (let index: number = 0; index < count; index++) {
            const node: string = everywhere ? site.nodes[index] : nodeFor(site, name, index)
            work.pods.push(podOf(kind, object, index, node, changed - (count - 1 - index) * 14 * SECOND))
        }
    }
    if (plan.claim) {
        const names: string[] = kind === 'StatefulSet' ? work.pods.map((pod: KubeObject): string => `data-${pod.metadata.name}`) : [`${name}-data`]
        work.claims = names.map((claim: string, index: number): KubeObject => claimOf(namespace, claim, plan.claim!, object.metadata.creationTimestamp, work.pods[index].spec.nodeName))
    }
    if (plan.port) {
        work.services.push(serviceOf(plan, site, object))
        if (plan.entries) {
            work.ingresses.push(ingressOf(namespace, name, object.metadata.creationTimestamp, plan.entries.map(
                (entry: { host: string, path?: string, tls?: boolean }): Parameters<typeof ingressOf>[3][number] => ({...entry, service: name, port: {name: 'main'}})
            )))
        }
    }
    return work
}

/**
 * Write the status of a workload after its pods were changed
 * @param work
 * @param now
 */
export function settled(work: Work, now: number): Work {
    const {plan, object, pods, rollout, nodes} = work
    if (plan.kind !== 'CronJob' && plan.kind !== 'Job' && !work.unseen) settle(plan.kind, object, pods, rollout, nodes, now)
    return work
}

/**
 * The DaemonSet that opens the ports of a LoadBalancer Service on the nodes of k3s
 * @param service
 * @param nodes
 * @param ready
 */
export function balancerOf(service: KubeObject, nodes: number, ready: number): KubeObject {
    const {name, namespace, uid, creationTimestamp} = service.metadata
    const full: string = `svclb-${name}-${codeOf(uid!, 8, '0123456789abcdef')}`
    return {
        metadata: {
            name: full, namespace: 'kube-system', uid: uidOf(`DaemonSet/kube-system/${full}`), creationTimestamp: creationTimestamp, generation: 1,
            labels: {'objectset.rio.cattle.io/hash': codeOf(full, 40, '0123456789abcdef'), 'svccontroller.k3s.cattle.io/nodeselector': 'false', 'svccontroller.k3s.cattle.io/svcname': name, 'svccontroller.k3s.cattle.io/svcnamespace': namespace!}
        },
        spec: {
            selector: {matchLabels: {app: full}},
            template: {
                metadata: {labels: {app: full, 'svccontroller.k3s.cattle.io/svcname': name, 'svccontroller.k3s.cattle.io/svcnamespace': namespace!}},
                spec: {
                    containers: service.spec.ports.map((port: { port: number, protocol: string }): object => ({
                        name: `lb-tcp-${port.port}`, image: 'docker.io/rancher/klipper-lb:v0.4.13', ports: [{name: `lb-tcp-${port.port}`, containerPort: port.port, hostPort: port.port, protocol: port.protocol}], resources: {}
                    })),
                    restartPolicy: 'Always', terminationGracePeriodSeconds: 30, dnsPolicy: 'ClusterFirst', schedulerName: 'default-scheduler', securityContext: {}
                }
            },
            updateStrategy: {type: 'RollingUpdate', rollingUpdate: {maxUnavailable: 1, maxSurge: 0}}
        },
        status: {
            currentNumberScheduled: nodes, desiredNumberScheduled: nodes, numberMisscheduled: 0, numberReady: ready, observedGeneration: 1, updatedNumberScheduled: nodes,
            ...(ready ? {numberAvailable: ready} : {}), ...(nodes > ready ? {numberUnavailable: nodes - ready} : {})
        }
    }
}

/**
 * The metrics of the pods of a workload that run
 * @param work
 * @param now
 */
export function metricsIn(work: Work, now: number): KubeObject[] {
    return work.pods.filter((pod: KubeObject): boolean => pod.status.phase === 'Running' && !!pod.status.containerStatuses?.[0].state.running)
        .map((pod: KubeObject): KubeObject => metricsOf(pod, now, work.memory))
}
