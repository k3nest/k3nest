/**
 * Tries the judgements of packages/shared/src/health on a real cluster: it makes one workload for each trouble, and compares
 * what is said of it with what it is. The messages of Kubernetes are what these functions read, and the tests only know them
 * as somebody wrote them down. It runs in the container of the cluster, in a namespace of its own, k3nest-health:
 *
 *  docker exec -i -w /opt/k3nest/packages/app <container> node --input-type=module - < scripts/try-health.mjs
 *
 * PATIENCE: how long to wait for the judgements, in seconds (600). KEEP=1 leaves the namespace; LOOK=60 makes nothing, and
 * tells for a minute how everything in it is judged, and what changes, as after a node was lost. It needs the internet, for the images that cannot be pulled
 */
import {readFileSync} from 'node:fs'
import {setTimeout as sleep} from 'node:timers/promises'
import {namespaceOverview} from 'shared/health'
import {KubeClient} from './build/lib/kube/client.js'
import {readKubeconfig} from './build/lib/kube/kubeconfig.js'

const NAMESPACE = 'k3nest-health'

const LOCATION = {host: process.env.KUBE_ADDRESS ?? '10.89.0.11', port: Number(process.env.KUBE_PORT ?? 6443), connectTimeout: 15000, answerTimeout: 90000}

const {supervisor: client, destroy} = KubeClient.connect(LOCATION, readKubeconfig(readFileSync(process.env.KUBECONFIG ?? '/storage/cluster/kubeconfig', 'utf8')), {unreachable: () => undefined, unauthorized: () => undefined})

const HERE = `/namespaces/${NAMESPACE}`

const signal = undefined

async function create(path, object) {
    for (let attempt = 0; ; attempt++) {
        try {
            return await client.json({method: 'POST', url: path, body: object, signal: signal})
        } catch (error) {
            //The account of a new namespace is made a moment after it
            if (attempt > 20 || !/serviceaccount|AlreadyExists/i.test(`${error.message} ${error.status?.reason}`) || error.status?.reason === 'AlreadyExists') throw error
            await sleep(500)
        }
    }
}

const items = async (path) => (await client.list(path)).items

// ---------------------------------------------------------------------------------------------------------- troubles

const nodes = await items('/api/v1/nodes')
const image = nodes.flatMap(({status}) => (status.images ?? []).flatMap(({names}) => names)).find((name) => /busybox/.test(name) && !name.includes('@')) ?? 'busybox'

const forever = ['sh', '-c', 'trap "exit 0" TERM; while true; do sleep 1; done']

/**
 * A Deployment, with changes to its pod and its container
 */
function deployment(name, container = {}, pod = {}, more = {}) {
    const labels = {app: name}
    return ['/apis/apps/v1', 'deployments', {
        apiVersion: 'apps/v1', kind: 'Deployment', metadata: {name: name, namespace: NAMESPACE},
        spec: {
            replicas: 1, selector: {matchLabels: labels}, ...more,
            template: {metadata: {labels: labels}, spec: {terminationGracePeriodSeconds: 1, containers: [{name: 'main', image: image, imagePullPolicy: 'IfNotPresent', command: forever, ...container}], ...pod}}
        }
    }]
}

const job = (name, command, more = {}) => ['/apis/batch/v1', 'jobs', {
    apiVersion: 'batch/v1', kind: 'Job', metadata: {name: name, namespace: NAMESPACE},
    spec: {...more, template: {spec: {restartPolicy: 'Never', terminationGracePeriodSeconds: 1, containers: [{name: 'main', image: image, imagePullPolicy: 'IfNotPresent', command: ['sh', '-c', command]}]}}}
}]

const claim = (name, className) => ['/api/v1', 'persistentvolumeclaims', {
    apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: {name: name, namespace: NAMESPACE}, spec: {accessModes: ['ReadWriteOnce'], ...(className ? {storageClassName: className} : {}), resources: {requests: {storage: '16Mi'}}}
}]

const volume = (source) => ({volumes: [{name: 'data', ...source}]})

const mounted = {volumeMounts: [{name: 'data', mountPath: '/data'}]}

const probe = (path) => ({exec: {command: ['cat', path]}, periodSeconds: 2, failureThreshold: 2})

/**
 * What is made, and what has to be said of it: the mark, the code of the reason, and the parameters that matter
 */
const TROUBLES = [
    ['fine', 'ok', undefined, {}, [deployment('fine')]],
    ['wrong-tag', 'failed', 'imagePullFailed', {cause: 'notFound'}, [deployment('wrong-tag', {image: 'rancher/mirrored-library-busybox:no-such-tag'})]],
    ['wrong-image', 'failed', 'imagePullFailed', {cause: 'denied'}, [deployment('wrong-image', {image: 'docker.io/k3nest-no-such-name/nothing:1'})]],
    ['wrong-registry', 'failed', 'imagePullFailed', {cause: 'unreachable'}, [deployment('wrong-registry', {image: 'registry.invalid/nothing:1'})]],
    ['wrong-registry-port', 'failed', 'imagePullFailed', {cause: 'unreachable'}, [deployment('wrong-registry-port', {image: '127.0.0.1:1/nothing:1'})]],
    ['wrong-name', 'failed', 'imageNameInvalid', {}, [deployment('wrong-name', {image: 'Not a Name'})]],
    ['never-pulled', 'failed', 'imagePullFailed', {cause: 'notPresent'}, [deployment('never-pulled', {image: 'k3nest/nothing:1', imagePullPolicy: 'Never'})]],
    ['crashes', 'failed', 'crashLoop', {exitCode: 3}, [deployment('crashes', {command: ['sh', '-c', 'echo going down; exit 3']})]],
    ['too-hungry', 'failed', 'outOfMemory', {limit: '24Mi'}, [deployment('too-hungry', {command: ['sh', '-c', 'x=a; while true; do x=$x$x; done'], resources: {limits: {memory: '24Mi'}}})]],
    ['no-such-command', 'failed', 'containerNotStarted', {}, [deployment('no-such-command', {command: ['/no/such/command']})]],
    ['init-fails', 'failed', 'initFailed', {exitCode: 4}, [deployment('init-fails', {}, {initContainers: [{name: 'first', image: image, imagePullPolicy: 'IfNotPresent', command: ['sh', '-c', 'exit 4']}]})]],
    ['too-much-cpu', 'failed', 'unschedulable', {cause: 'cpu', nodes: nodes.length}, [deployment('too-much-cpu', {resources: {requests: {cpu: '100'}}})]],
    ['too-much-memory', 'failed', 'unschedulable', {cause: 'memory'}, [deployment('too-much-memory', {resources: {requests: {memory: '1000Gi'}}})]],
    ['no-such-node', 'failed', 'unschedulable', {cause: 'selector'}, [deployment('no-such-node', {}, {nodeSelector: {disk: 'made-of-cheese'}})]],
    ['port-taken', 'failed', 'unschedulable', {cause: 'ports'}, [deployment('port-taken', {ports: [{containerPort: 80, hostPort: 18999}]}, {}, {replicas: nodes.length + 1})]],
    ['no-config', 'failed', 'configMissing', {kind: 'ConfigMap', name: 'not-there'}, [deployment('no-config', {envFrom: [{configMapRef: {name: 'not-there'}}]})]],
    ['no-config-volume', 'failed', 'configMissing', {kind: 'ConfigMap', name: 'not-there'}, [deployment('no-config-volume', mounted, volume({configMap: {name: 'not-there'}}))]],
    ['no-secret', 'failed', 'configMissing', {kind: 'Secret', name: 'not-there'}, [deployment('no-secret', {env: [{name: 'A', valueFrom: {secretKeyRef: {name: 'not-there', key: 'a'}}}]})]],
    ['no-secret-volume', 'failed', 'configMissing', {kind: 'Secret', name: 'not-there'}, [deployment('no-secret-volume', mounted, volume({secret: {secretName: 'not-there'}}))]],
    ['no-key', 'failed', 'configMissing', {kind: 'ConfigMap', name: 'settings', key: 'lacking'}, [
        ['/api/v1', 'configmaps', {apiVersion: 'v1', kind: 'ConfigMap', metadata: {name: 'settings', namespace: NAMESPACE}, data: {a: 'b'}}],
        deployment('no-key', {env: [{name: 'A', valueFrom: {configMapKeyRef: {name: 'settings', key: 'lacking'}}}]})
    ]],
    ['no-key-volume', 'failed', 'configMissing', {kind: 'ConfigMap', name: 'settings', key: 'lacking'}, [deployment('no-key-volume', mounted, volume({configMap: {name: 'settings', items: [{key: 'lacking', path: 'x'}]}}))]],
    ['no-claim', 'failed', 'configMissing', {kind: 'PersistentVolumeClaim', name: 'not-there'}, [deployment('no-claim', mounted, volume({persistentVolumeClaim: {claimName: 'not-there'}}))]],
    ['no-storage', 'failed', 'claimNotBound', {}, [claim('no-storage', 'no-such-class'), deployment('no-storage', mounted, volume({persistentVolumeClaim: {claimName: 'no-storage'}}))]],
    //As long as it may still be starting, for 10 minutes, it is a warning
    ['not-ready', ['warning', 'failed'], 'probeFailing', {probe: 'readiness'}, [deployment('not-ready', {readinessProbe: probe('/no/such/file')})]],
    ['not-alive', 'failed', 'probeFailing', {probe: 'liveness'}, [deployment('not-alive', {livenessProbe: probe('/no/such/file')})]],
    ['no-account', 'failed', 'podsRefused', {}, [deployment('no-account', {}, {serviceAccountName: 'not-there'})]],
    ['job-fails', 'failed', 'jobFailed', {cause: 'tries'}, [job('job-fails', 'exit 1', {backoffLimit: 0})]],
    ['job-too-slow', 'failed', 'jobFailed', {cause: 'deadline'}, [job('job-too-slow', 'sleep 1000', {activeDeadlineSeconds: 5})]],
    ['job-done', 'ok', undefined, {}, [job('job-done', 'true')]],
    ['over-quota', 'failed', 'quotaReached', {quota: 'little'}, []]
]

// ---------------------------------------------------------------------------------------------------------- judgement

async function overview() {
    const [deployments, statefulSets, daemonSets, cronJobs, jobs, namespaces, nodes] = await Promise.all([
        items('/apis/apps/v1/deployments'), items('/apis/apps/v1/statefulsets'), items('/apis/apps/v1/daemonsets'), items('/apis/batch/v1/cronjobs'), items('/apis/batch/v1/jobs'),
        items('/api/v1/namespaces'), items('/api/v1/nodes')
    ])
    const [pods, services, ingresses, claims, warnings, quotas] = await Promise.all([
        items(`/api/v1${HERE}/pods`), items(`/api/v1${HERE}/services`), items(`/apis/networking.k8s.io/v1${HERE}/ingresses`), items(`/api/v1${HERE}/persistentvolumeclaims`),
        (await client.list(`/api/v1${HERE}/events`, {fieldSelector: 'type=Warning'})).items, items(`/api/v1${HERE}/resourcequotas`)
    ])
    const data = {deployments, statefulSets, daemonSets, cronJobs, jobs, namespaces, nodes, pods, services, ingresses, claims, warnings, quotas}
    return {data: data, page: namespaceOverview(data, NAMESPACE, {now: new Date()})}
}

const right = ({mark, reason}, [, wantedMark, code, params]) => [wantedMark].flat().includes(mark)
    && (code === undefined || reason?.code === code)
    && Object.entries(params).every(([name, value]) => reason?.params?.[name] === value)

// --------------------------------------------------------------------------------------------------------------- run

if (process.env.LOOK) {
    const begun = Date.now()
    const known = new Map()
    const tell = (name, text) => {
        if (known.get(name) === text) return
        known.set(name, text)
        console.log(`+${Math.round((Date.now() - begun) / 1000)} s  ${name}: ${text}`)
    }
    for (; Date.now() - begun < Number(process.env.LOOK) * 1000; await sleep(2000)) {
        const {data, page} = await overview()
        for (const {metadata, status} of data.nodes) tell(metadata.name, JSON.stringify(status.conditions.filter(({type}) => type === 'Ready').map(({status, reason, message}) => [status, reason, message])))
        for (const {name, mark, reason} of page.groups.flatMap(({workloads}) => workloads)) tell(name, `${mark} ${reason?.code ?? ''} ${reason?.params?.cause ?? reason?.params?.probe ?? reason?.params?.node ?? ''}`)
        for (const {subject, mark, reason, affected} of page.attention.filter(({subject}) => ['Node', 'PersistentVolumeClaim'].includes(subject.kind))) tell(`attention ${subject.kind} ${subject.name}`, `${mark} ${reason.code} ${JSON.stringify(reason.params ?? {})}, ${affected} affected`)
    }
    destroy()
    process.exit(0)
}

await client.json({method: 'DELETE', url: `/api/v1/namespaces/${NAMESPACE}`}).catch(() => undefined)
for (let gone = false; !gone; await sleep(1000)) gone = await client.json({url: `/api/v1/namespaces/${NAMESPACE}`}).then(() => false, () => true)
await create('/api/v1/namespaces', {apiVersion: 'v1', kind: 'Namespace', metadata: {name: NAMESPACE}})
for (const [, , , , objects] of TROUBLES) for (const [group, resource, object] of objects) await create(`${group}${HERE}/${resource}`, object)
//Last: from then on nothing more may be made
const wanted = TROUBLES.filter(([name]) => !['no-account', 'over-quota'].includes(name)).length
for (let tries = 0; tries < 60 && new Set((await items(`/api/v1${HERE}/pods`)).map(({metadata}) => metadata.ownerReferences?.[0].name)).size < wanted; tries++) await sleep(1000)
await create(`/api/v1${HERE}/resourcequotas`, {apiVersion: 'v1', kind: 'ResourceQuota', metadata: {name: 'little', namespace: NAMESPACE}, spec: {hard: {pods: '1'}}})
await sleep(3000)
const [group, resource, object] = deployment('over-quota')
await create(`${group}${HERE}/${resource}`, object)

const begun = Date.now()
const patience = Number(process.env.PATIENCE ?? 600) * 1000
const since = new Map()
let last
do {
    await sleep(5000)
    last = await overview()
    const views = last.page.groups.flatMap(({workloads}) => workloads)
    for (const trouble of TROUBLES) {
        const view = views.find(({name}) => name === trouble[0])
        if (view && right(view, trouble)) since.set(trouble[0], since.get(trouble[0]) ?? Math.round((Date.now() - begun) / 1000))
        else since.delete(trouble[0])
    }
} while (since.size < TROUBLES.length && Date.now() - begun < patience)

const views = last.page.groups.flatMap(({workloads}) => workloads)
let wrong = 0
for (const trouble of TROUBLES) {
    const [name, mark, code, params] = trouble
    const view = views.find((one) => one.name === name)
    const said = view ? `${view.mark} ${view.reason?.code ?? ''} ${JSON.stringify(view.reason?.params ?? {})}` : 'not there'
    if (since.has(name)) console.log(`ok     ${name}, so since ${since.get(name)} s: ${said}`)
    else {
        wrong++
        console.log(`WRONG  ${name}: ${said} instead of ${mark} ${code} ${JSON.stringify(params)}`)
        for (const pod of last.data.pods.filter(({metadata}) => metadata.labels?.app === name)) console.log(`         pod: ${JSON.stringify([pod.status.conditions?.filter(({status}) => status !== 'True').map(({type, reason, message}) => [type, reason, message]), pod.status.containerStatuses?.map(({state, lastState}) => [state, lastState])])}`)
    }
    if (view?.reason?.raw) console.log(`         ${view.reason.raw.replace(/\s+/g, ' ').slice(0, 400)}`)
}
console.log('\nThe warnings, and what is made of them:')
const seen = new Set()
for (const {object, reason, count} of last.page.warnings) {
    const line = `${reason.code} ${JSON.stringify(reason.params ?? {})}`
    if (seen.has(`${line.replace(/"[^"]*@[^"]*"/g, '')}`)) continue
    seen.add(line)
    console.log(`  ${object.kind}/${object.name}: ${line} (${count})\n         ${(reason.raw ?? '').replace(/\s+/g, ' ').slice(0, 300)}`)
}
console.log(`\nClaims: ${JSON.stringify(last.page.claims.map(({name, mark, reason}) => [name, mark, reason]))}`)
if (!process.env.KEEP) await client.json({method: 'DELETE', url: `/api/v1/namespaces/${NAMESPACE}`})
destroy()
console.log(`\n${TROUBLES.length - wrong} of ${TROUBLES.length} judged as they are`)
process.exit(wrong ? 1 : 0)
