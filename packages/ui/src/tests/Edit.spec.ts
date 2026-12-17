import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import type {KubeObject, WorkloadKind} from 'shared/health'
import {applied} from '../change/apply.ts'
import {Conflict} from '../change/orders.ts'
import {changesBetween, differences, patchFor, type Difference} from '../change/patch.ts'
import {containerOf, draftOf, hiddenIn, type ContainerDraft, type ProbeDraft, type ProbeName, type RawContainer} from '../edit/container.ts'
import {draftFrom, hiddenInPod, problemsIn, restarts, stepsOf, type Bundle, type Draft, type SaveStep} from '../edit/model.ts'
import {FIXTURES, object, ports, template, web} from './workloads.ts'

const kindOf = ({kind}: KubeObject): WorkloadKind => kind as WorkloadKind

const conflict = (from: unknown, found: unknown): never => {
    throw new Conflict(from, found)
}

const carriedOut = (from: KubeObject, to: KubeObject, now: KubeObject = from): KubeObject => applied(now, {type: 'application/json-patch+json', body: patchFor(now, changesBetween(from, to), conflict)})

const service = (name: string, spec: object): KubeObject => ({apiVersion: 'v1', kind: 'Service', metadata: {name, namespace: 'shop', uid: name}, spec} as KubeObject)

const SERVICES: KubeObject[] = [
    service('web', {selector: {app: 'web'}, type: 'NodePort', clusterIP: '10.43.0.9', sessionAffinity: 'ClientIP', sessionAffinityConfig: {clientIP: {timeoutSeconds: 5}}, ports: [{name: 'http', port: 80, targetPort: 'http', nodePort: 30080, protocol: 'TCP', appProtocol: 'h2c'}, {name: 'dns', port: 53, targetPort: 53, protocol: 'UDP'}]}),
    service('other', {selector: {app: 'other'}, ports: [{port: 80}]}),
    service('none', {ports: [{port: 80}]})
]

const ingress = (name: string, spec: object): KubeObject => ({apiVersion: 'networking.k8s.io/v1', kind: 'Ingress', metadata: {name, namespace: 'shop', annotations: {'traefik/x': 'y'}}, spec} as KubeObject)

const INGRESSES: KubeObject[] = [
    ingress('web', {
        ingressClassName: 'traefik', tls: [{hosts: ['a.example', 'b.example'], secretName: 'tls'}],
        rules: [{host: 'a.example', http: {paths: [{path: '/', pathType: 'Prefix', backend: {service: {name: 'web', port: {name: 'http'}}}}, {path: '/api', pathType: 'Exact', backend: {service: {name: 'other', port: {number: 80}}}}, {pathType: 'ImplementationSpecific', backend: {resource: {kind: 'Bucket', name: 'b'}}}]}}, {host: 'd.example'}]
    }),
    ingress('elsewhere', {rules: [{host: 'c.example', http: {paths: [{path: '/', pathType: 'Prefix', backend: {service: {name: 'other', port: {number: 80}}}}]}}]})
]

const RICH: KubeObject = object('Deployment', {
    replicas: 2, minReadySeconds: 0, revisionHistoryLimit: 3, strategy: {type: 'RollingUpdate', rollingUpdate: {maxSurge: '25%', maxUnavailable: 0}}, selector: {matchLabels: {app: 'web'}},
    template: template({
        initContainers: [{name: 'prepare', image: 'busybox:1', volumeMounts: [{name: 'data', mountPath: '/data'}]}],
        containers: [{
            ...web, command: ['sh', '-c', 'echo a && b\nc'], workingDir: '/srv', ports, lifecycle: {preStop: {exec: {command: ['sleep', '5']}}}, securityContext: {runAsUser: 0, privileged: false, capabilities: {add: ['NET_ADMIN']}},
            env: [{name: 'E'}, {name: 'A', value: ''}, {name: 'S', valueFrom: {secretKeyRef: {name: 's', key: 'k', optional: true}}}, {name: 'C', valueFrom: {configMapKeyRef: {name: 'c', key: 'k'}}}, {name: 'F', valueFrom: {fieldRef: {apiVersion: 'v1', fieldPath: 'status.podIP'}}}],
            envFrom: [{prefix: 'X_', secretRef: {name: 'more', optional: false}}, {configMapRef: {name: 'all'}}],
            volumeMounts: [{name: 'config', mountPath: '/etc/web', readOnly: true}, {name: 'data', mountPath: '/data', subPath: 'web', mountPropagation: 'None'}, {name: 'config', mountPath: '/etc/more'}]
        }],
        volumes: [{name: 'config', configMap: {name: 'web', defaultMode: 420, items: [{key: 'a', path: 'b'}]}}, {name: 'data', persistentVolumeClaim: {claimName: 'web'}}, {name: 'tmp', emptyDir: {medium: 'Memory'}}, {name: 'host', hostPath: {path: '/var', type: ''}}, {name: 'all', projected: {sources: []}}, {name: 'key', secret: {secretName: 'key'}}],
        nodeSelector: {disk: 'ssd'}, tolerations: [{key: 'a', operator: 'Exists', effect: 'NoExecute', tolerationSeconds: 0}, {operator: 'Exists'}], imagePullSecrets: [{name: 'hub'}], affinity: {podAntiAffinity: {}}, serviceAccountName: 'web', serviceAccount: 'web',
        terminationGracePeriodSeconds: 0, securityContext: {fsGroup: 1000, seccompProfile: {type: 'RuntimeDefault'}}, dnsPolicy: 'Default', hostAliases: [{ip: '1.1.1.1'}]
    }, {labels: {app: 'web', tier: 'front'}, annotations: {'kubectl.kubernetes.io/restartedAt': 'x', 'prometheus.io/scrape': 'true'}})
}, {labels: {app: 'web', 'k3nest.dev/layer': 'web'}, annotations: {'deployment.kubernetes.io/revision': '3', note: 'a'}})

const route = (name: string, to: string): KubeObject => ({
    apiVersion: 'gateway.networking.k8s.io/v1', kind: 'HTTPRoute', metadata: {name, namespace: 'shop'},
    spec: {parentRefs: [{group: 'gateway.networking.k8s.io', kind: 'Gateway', name: 'web', namespace: 'traefik'}], hostnames: ['r.example'], rules: [{matches: [{path: {type: 'PathPrefix', value: '/'}}], backendRefs: [{group: '', kind: 'Service', name: to, port: 80, weight: 1}], timeouts: {request: '5s'}}]}
}) as unknown as KubeObject

const ROUTES: KubeObject[] = [route('web', 'web'), route('elsewhere', 'other')]

const bundleOf = (workload: KubeObject): Bundle => ({workload, services: SERVICES, ingresses: INGRESSES, routes: ROUTES})

const ALL: Record<string, KubeObject> = {...FIXTURES, rich: RICH}

/**
 * The places that are other ones after an edit, of each object that is touched
 */
function outcome(workload: KubeObject, edit: (draft: Draft) => void): { steps: SaveStep[], places: string[] } {
    const kind: WorkloadKind = kindOf(workload)
    const before: Draft = draftFrom(bundleOf(workload), kind)
    const draft: Draft = structuredClone(before)
    //The origins are the objects themselves in the page, not copies of them: the rules must not depend on that
    edit(draft)
    assert.deepEqual(problemsIn(draft, before, bundleOf(workload), kind), {})
    const steps: SaveStep[] = stepsOf(bundleOf(workload), kind, draft, before)
    const places: string[] = steps.flatMap((step: SaveStep) => {
        if (step.what !== 'change') return [`${step.what} ${step.kind} ${step.name}`]
        const after: KubeObject = carriedOut(step.from, step.to)
        assert.deepEqual(differences(step.to, after), [], 'The patch makes another object than was shown')
        return differences(step.from, after).map(({path}: Difference) => `${step.kind === kind ? '' : `${step.kind} `}${path}`)
    })
    return {steps, places}
}

describe('an editor that was opened', () => {
    for (const [name, workload] of Object.entries(ALL)) it(`changes nothing when nobody has touched it: ${name}`, () => {
        assert.deepEqual(outcome(workload, () => undefined).steps, [])
    })

    it('shows the Services and Ingresses that lead to the workload, and no others', () => {
        const draft: Draft = draftFrom(bundleOf(RICH), 'Deployment')
        assert.deepEqual([draft.services, draft.ingresses, draft.routes].map((all) => all.map(({name}) => name)), [['web'], ['web'], ['web']])
    })

    it('says what it does not show', () => {
        assert.deepEqual(hiddenInPod(RICH.spec.template), ['affinity', 'hostAliases', 'securityContext.seccompProfile'])
        assert.deepEqual(hiddenIn(RICH.spec.template.spec.containers[0]), ['lifecycle', 'securityContext.capabilities'])
    })
})

describe('one change in the editor', () => {
    const T: string = 'spec.template'
    const main = (draft: Draft) => draft.containers.find(({name}) => name === 'web')!.draft
    const CASES: [string, (draft: Draft) => void, string[]][] = [
        ['replicas', (draft) => void (draft.basic.replicas = 5), ['spec.replicas']],
        ['layer', (draft) => void (draft.basic.layer = 'service'), ['metadata.labels.k3nest.dev/layer']],
        ['no layer', (draft) => void (draft.basic.layer = ''), ['metadata.labels.k3nest.dev/layer']],
        ['a label', (draft) => void draft.basic.labels.push({name: 'a/b', value: 'c'}), ['metadata.labels.a/b']],
        ['description', (draft) => void (draft.basic.description = 'The shop'), ['metadata.annotations.k3nest.dev/description']],
        ['no annotation', (draft) => void (draft.basic.annotations = []), ['metadata.annotations.note']],
        ['image', (draft) => void (main(draft).image = 'web:2'), [`${T}.spec.containers[web].image`]],
        ['a variable of a Secret', (draft) => void draft.containers[1].draft.env.push({name: 'N', kind: 'secret', value: '', from: 's', key: 'k'}), [`${T}.spec.containers[web].env[N]`]],
        ['resources', (draft) => void (main(draft).cpuRequest = '10m'), [`${T}.spec.containers[web].resources`]],
        ['directory', (draft) => void (main(draft).directory = ''), [`${T}.spec.containers[web].workingDir`]],
        ['privileged', (draft) => void (main(draft).privileged = true), [`${T}.spec.containers[web].securityContext.privileged`]],
        ['a mount', (draft) => void (draft.mounts.find(({path}) => path === '/etc/more')!.path = '/etc/less'), [`${T}.spec.containers[web].volumeMounts`]],
        ['where a volume comes from', (draft) => void (draft.volumes[0].source = 'other'), [`${T}.spec.volumes[config].configMap.name`]],
        ['another kind of volume', (draft) => void Object.assign(draft.volumes[0], {kind: 'secret', source: 'x'}), [`${T}.spec.volumes[config].configMap`, `${T}.spec.volumes[config].secret`]],
        ['strategy', (draft) => void Object.assign(draft.advanced, {strategy: 'Recreate'}), ['spec.strategy.type', 'spec.strategy.rollingUpdate']],
        ['surge', (draft) => void (draft.advanced.surge = '1'), ['spec.strategy.rollingUpdate.maxSurge']],
        ['no limit of history', (draft) => void (draft.advanced.history = ''), ['spec.revisionHistoryLimit']],
        ['nodes', (draft) => void (draft.advanced.nodes = []), [`${T}.spec.nodeSelector`]],
        ['tolerations', (draft) => void draft.advanced.tolerations.pop(), [`${T}.spec.tolerations`]],
        ['credentials of the registry', (draft) => void draft.pullSecrets.push('second'), [`${T}.spec.imagePullSecrets`]],
        ['no credentials', (draft) => void (draft.pullSecrets = []), [`${T}.spec.imagePullSecrets`]],
        ['account', (draft) => void (draft.advanced.account = 'x'), [`${T}.spec.serviceAccountName`, `${T}.spec.serviceAccount`]],
        ['group of the files', (draft) => void (draft.advanced.files = ''), [`${T}.spec.securityContext.fsGroup`]],
        ['grace', (draft) => void (draft.advanced.grace = '30'), [`${T}.spec.terminationGracePeriodSeconds`]],
        ['a label of the pods', (draft) => void draft.advanced.podLabels.push({name: 'x', value: 'y'}), [`${T}.metadata.labels.x`]],
        ['port of a Service', (draft) => void (draft.services[0].ports[0].port = '81'), ['Service spec.ports[http].port']],
        ['kind of a Service', (draft) => void (draft.services[0].type = 'ClusterIP'), ['Service spec.type', 'Service spec.ports[http].nodePort']],
        ['no session affinity', (draft) => void (draft.services[0].sticky = false), ['Service spec.sessionAffinity', 'Service spec.sessionAffinityConfig']],
        ['host', (draft) => void (draft.ingresses[0].rules[0].host = 'z.example'), ['Ingress spec.rules']],
        ['certificate', (draft) => void (draft.ingresses[0].tls[0].secret = 'new'), ['Ingress spec.tls']],
        ['no Ingress', (draft) => void draft.ingresses.pop(), ['remove Ingress web']],
        ['hosts of a route', (draft) => void (draft.routes[0].hosts = 'z.example'), ['HTTPRoute spec.hostnames']],
        ['weight in a route', (draft) => void (draft.routes[0].rules[0].backends[0].weight = '5'), ['HTTPRoute spec.rules']],
        ['Gateway of a route', (draft) => void (draft.routes[0].gateway = 'traefik/new'), ['HTTPRoute spec.parentRefs']],
        ['no route', (draft) => void draft.routes.pop(), ['remove HTTPRoute web']]
    ]
    for (const [name, edit, places] of CASES) it(`is one place: ${name}`, () => {
        const found: string[] = outcome(RICH, edit).places
        assert.deepEqual(found.map((place: string) => places.find((each: string) => place === each || place.startsWith(`${each}.`) || place.startsWith(`${each}[`)) ?? `not asked for: ${place}`).filter((place: string, i: number, all: string[]) => all.indexOf(place) === i).sort(), [...places].sort())
    })

    it('is none when only spaces stand around the description', () => {
        const spaced: KubeObject = {...RICH, metadata: {...RICH.metadata, annotations: {...RICH.metadata.annotations, 'k3nest.dev/description': ' The shop '}}}
        assert.deepEqual(outcome(spaced, () => undefined).places, [])
    })

    it('of the jobs of a schedule is in the template of the jobs', () => {
        const cron: KubeObject = {apiVersion: 'batch/v1', kind: 'CronJob', metadata: {name: 'tidy', namespace: 'shop'}, spec: {schedule: '@daily', jobTemplate: {spec: {backoffLimit: 6, template: {spec: {containers: [web], restartPolicy: 'OnFailure'}}}}}} as KubeObject
        assert.deepEqual(outcome(cron, ({basic}) => void Object.assign(basic, {retries: '2', completions: '3', restart: 'Never'})).places.sort(), ['spec.jobTemplate.spec.backoffLimit', 'spec.jobTemplate.spec.completions', 'spec.jobTemplate.spec.template.spec.restartPolicy'])
    })

    it('is nothing when it is taken back', () => {
        for (const [, edit] of CASES) {
            const before: Draft = draftFrom(bundleOf(RICH), 'Deployment')
            assert.deepEqual(outcome(RICH, (draft) => {
                edit(draft)
                Object.assign(draft, structuredClone(before))
            }).steps, [])
        }
    })

    it('finds its place by name when somebody has put a container in front, and is refused where somebody has changed the same', () => {
        const [step] = outcome(FIXTURES.plain, (draft) => void (main(draft).image = 'web:2')).steps as Extract<SaveStep, { what: 'change' }>[]
        const side = structuredClone(FIXTURES.plain)
        side.spec.template.spec.containers.unshift({name: 'proxy', image: 'envoy'})
        side.status = {readyReplicas: 1}
        const after: KubeObject = carriedOut(step.from, step.to, side)
        assert.deepEqual(after.spec.template.spec.containers.map(({image}: RawContainer) => image), ['envoy', 'web:2'])
        side.spec.template.spec.containers[1].image = 'web:other'
        assert.throws(() => carriedOut(step.from, step.to, side), Conflict)
    })
})

describe('more than one object', () => {
    it('are done in the order in which they need each other', () => {
        const {steps} = outcome(RICH, (draft) => {
            draft.volumes.push({key: '+9', name: 'fresh', kind: 'newClaim', source: 'fresh', size: 5})
            draft.mounts.push({container: 'web', volume: '+9', path: '/fresh', part: '', readOnly: false})
            draft.services = [{key: '+1', name: 'inside', type: 'ClusterIP', headless: true, sticky: false, ports: [{name: '', protocol: 'TCP', port: '80', target: '', nodePort: ''}]}]
            draft.ingresses[0].rules = [{host: 'n.example', paths: [{path: '/', type: 'Prefix', service: 'inside', port: '80'}]}]
        })
        assert.deepEqual(steps.map(({what, kind, name}) => `${what} ${kind} ${name}`), ['create PersistentVolumeClaim fresh', 'change Deployment web', 'create Service inside', 'change Ingress web', 'remove Service web'])
        const [claim, , made] = steps as Extract<SaveStep, { what: 'create' }>[]
        assert.equal(claim.object.spec.resources.requests.storage, '5Gi')
        assert.deepEqual(made.object.spec, {selector: {app: 'web'}, type: 'ClusterIP', clusterIP: 'None', ports: [{protocol: 'TCP', port: 80, targetPort: 80}]})
        assert.deepEqual(steps.map((step) => restarts(step, 'Deployment')), [false, true, false, false, false])
    })

    it('containers come and go, with their mounts', () => {
        const {steps} = outcome(RICH, (draft) => {
            draft.containers = draft.containers.filter(({name}) => name !== 'prepare')
            draft.mounts = draft.mounts.filter(({container}) => container !== 'prepare')
            draft.containers.push({key: '+2', init: false, name: 'side', draft: {...draftOf({name: ''}), image: 'side:1'}})
            draft.mounts.push({container: '+2', volume: 'tmp', path: '/tmp', part: '', readOnly: true})
        })
        const {spec} = (steps[0] as Extract<SaveStep, { what: 'change' }>).to.spec.template
        assert.equal(spec.initContainers, undefined)
        assert.deepEqual(spec.containers, [RICH.spec.template.spec.containers[0], {name: 'side', image: 'side:1', volumeMounts: [{name: 'tmp', mountPath: '/tmp', readOnly: true}]}])
    })
})

describe('what cannot be sent', () => {
    it('is said of the field it is in', () => {
        const draft: Draft = draftFrom(bundleOf(RICH), 'Deployment')
        const wrong = (edit: (draft: Draft) => void): object => {
            const copy: Draft = structuredClone(draft)
            edit(copy)
            return problemsIn(copy, draft, bundleOf(RICH), 'Deployment')
        }
        assert.deepEqual(wrong((all) => void (all.advanced.podLabels = [])), {'advanced|podLabels|all': 'selector'})
        assert.deepEqual(wrong((all) => void (all.containers = all.containers.filter(({init}) => init))), {'containers|all|': 'required'})
        assert.deepEqual(wrong((all) => void (all.mounts[1].path = all.mounts[3].path)), {'storage|mount|3': 'twice'})
        assert.deepEqual(wrong((all) => void (all.services[0].ports[0].nodePort = '80')), {'network|web|port.0': 'nodePort'})
        assert.deepEqual(wrong((all) => void (all.ingresses[0].rules[0].paths[0].service = 'gone')), {'network|web|path.0.0': 'unknownService'})
        assert.deepEqual(wrong((all) => void (all.advanced.surge = 'x')), {'advanced|surge|': 'share'})
        assert.deepEqual(wrong((all) => void (all.volumes[0].source = '')), {'storage|config|source': 'required'})
    })
})

describe('the form for a container', () => {
    const whole: RawContainer = {
        name: 'web', image: 'web:1', imagePullPolicy: 'IfNotPresent', command: ['sh', '-c', 'echo a\necho b'], args: ['--x'],
        env: [{name: 'EMPTY'}, {name: 'A', value: '1'}, {name: 'SECRET', valueFrom: {secretKeyRef: {name: 's', key: 'k', optional: true}}}], ports,
        resources: {requests: {cpu: '10m', 'ephemeral-storage': '1Gi'}, limits: {memory: '1Gi'}},
        livenessProbe: {httpGet: {path: '/health', port: 'http', scheme: 'HTTPS'} as object, periodSeconds: 5, terminationGracePeriodSeconds: 9} as object, readinessProbe: {grpc: {port: 9}}
    }
    const draft: ContainerDraft = draftOf(whole)

    /**
     * The one part that is another one afterwards
     */
    const only = (change: Partial<ContainerDraft>): unknown => {
        const after = containerOf(whole, {...draft, ...change}) as unknown as Record<string, unknown>
        const other: string[] = Object.keys({...whole, ...after}).filter((name: string) => JSON.stringify(after[name]) !== JSON.stringify((whole as unknown as Record<string, unknown>)[name]))
        assert.equal(other.length, 1)
        return after[other[0]]
    }

    it('changes one part, and in it only what was typed', () => {
        assert.deepEqual(containerOf(whole, draft), whole)
        assert.equal(only({image: ' web:2 '}), 'web:2')
        assert.equal(only({pull: ''}), undefined)
        assert.equal(only({args: ['']}), undefined)
        assert.deepEqual(only({env: draft.env.with(1, {...draft.env[1], value: '2'})}), [{name: 'EMPTY'}, {name: 'A', value: '2'}, whole.env![2]])
        assert.deepEqual(only({env: draft.env.with(2, {...draft.env[2], name: 'OTHER'})}), [whole.env![0], whole.env![1], {...whole.env![2], name: 'OTHER'}])
        assert.deepEqual(only({env: draft.env.with(2, {...draft.env[2], key: 'z'})}), [whole.env![0], whole.env![1], {name: 'SECRET', valueFrom: {secretKeyRef: {name: 's', key: 'z', optional: true}}}])
        assert.deepEqual(only({env: [...draft.env, {name: '', kind: 'value', value: '', from: '', key: ''}, {name: 'B', kind: 'value', value: '', from: '', key: ''}]}), [...whole.env!, {name: 'B', value: ''}])
        assert.equal(only({env: []}), undefined)
        assert.deepEqual(only({sources: [{kind: 'configMap', name: 'c', prefix: ''}]}), [{configMapRef: {name: 'c'}}])
        assert.deepEqual(only({ports: draft.ports.with(0, {...draft.ports[0], port: '5353'})}), [{...ports[0], containerPort: 5353}, ports[1]])
        assert.deepEqual(only({cpuRequest: ''}), {requests: {'ephemeral-storage': '1Gi'}, limits: {memory: '1Gi'}})
        assert.deepEqual(only({memoryLimit: '2Gi'}), {requests: whole.resources!.requests, limits: {memory: '2Gi'}})
    })

    it('keeps what it does not know of a probe, and writes no number that nobody chose', () => {
        const probe = (name: ProbeName, change: Partial<ProbeDraft>): unknown => only({probes: {...draft.probes, [name]: {...draft.probes[name], ...change}}})
        assert.equal(draft.probes.readinessProbe.kind, 'other')
        assert.deepEqual(probe('livenessProbe', {path: '/ok'}), {httpGet: {path: '/ok', port: 'http', scheme: 'HTTPS'}, periodSeconds: 5, terminationGracePeriodSeconds: 9})
        assert.deepEqual(probe('livenessProbe', {kind: 'tcp', port: '80'}), {tcpSocket: {port: 80}, periodSeconds: 5, terminationGracePeriodSeconds: 9})
        assert.equal(probe('livenessProbe', {kind: 'none'}), undefined)
        assert.deepEqual(probe('startupProbe', {kind: 'http', port: '8080'}), {httpGet: {path: '/', port: 8080}, initialDelaySeconds: 0, periodSeconds: 10, timeoutSeconds: 1, failureThreshold: 3, successThreshold: 1})
    })
})

