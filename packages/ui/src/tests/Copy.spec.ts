import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import type {KubeObject, WorkloadKind} from 'shared/health'
import {aroundOf, cleaned, referencesOf} from '../carry/model.ts'
import {fileOf, nameOfFile} from '../carry/file.ts'
import {piecesOf, type Piece} from '../create/pieces.ts'
import {copyOf, type Copy} from '../edit/copy.ts'
import {creationOf, problemsInNew, type Bundle, type Draft, type SaveStep} from '../edit/model.ts'
import {FIXTURES, object, template, web} from './workloads.ts'

const NAMED: object = {'app.kubernetes.io/name': 'copy'}

const service = (name: string, selector: object, spec: object = {}, metadata: object = {}): KubeObject => ({
    apiVersion: 'v1', kind: 'Service', metadata: {name, namespace: 'shop', uid: `s-${name}`, resourceVersion: '9', ...metadata},
    spec: {type: 'ClusterIP', clusterIP: '10.43.0.9', clusterIPs: ['10.43.0.9'], ipFamilies: ['IPv4'], ipFamilyPolicy: 'SingleStack', selector, ports: [{name: 'http', port: 80, targetPort: 'http', protocol: 'TCP'}], ...spec}, status: {loadBalancer: {}}
}) as KubeObject

const claim = (name: string, modes: string[], storage: string): KubeObject => ({
    apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: {name, namespace: 'shop', uid: `c-${name}`, finalizers: ['kubernetes.io/pvc-protection'], annotations: {'pv.kubernetes.io/bind-completed': 'yes', 'volume.kubernetes.io/selected-node': 'node1', team: 'a'}},
    spec: {accessModes: modes, storageClassName: 'fast', volumeName: 'pvc-1', resources: {requests: {storage}}}, status: {phase: 'Bound'}
}) as KubeObject

const copied = (workload: KubeObject, beside: Partial<Bundle> = {}, claims: KubeObject[] = []): Copy => copyOf({namespace: 'shop', kind: workload.kind as WorkloadKind, name: 'web'}, {workload, services: [], ingresses: [], routes: [], ...beside}, claims)
const made = ({draft, base, source}: Copy, edit: (draft: Draft) => void = () => undefined, namespace: string = 'shop'): KubeObject[] => {
    const next: Draft = structuredClone(draft)
    edit(next)
    return creationOf(source.kind, namespace, 'copy', next, base).map((step: SaveStep) => step.what === 'create' ? step.object : assert.fail(step.what))
}

describe('A copy of a workload', () => {
    it('is the original in everything that nobody has changed, also in what the form does not know', () => {
        for (const [what, workload] of Object.entries(FIXTURES)) {
            const kind = workload.kind as WorkloadKind
            const [result, ...rest]: KubeObject[] = made(copied(workload))
            assert.deepEqual(rest, [], what)
            const strip = (one: KubeObject): object => {
                const plain: KubeObject = structuredClone(cleaned(one))
                const pods = (kind === 'CronJob' ? plain.spec.jobTemplate.spec.template : plain.spec.template) as KubeObject
                for (const each of [plain, pods]) if (each.metadata) {
                    const {app, 'app.kubernetes.io/name': name, ...labels} = each.metadata.labels ?? {}
                    void [app, name]
                    each.metadata = {...each.metadata, name: '', labels}
                }
                delete plain.spec.selector
                delete plain.spec.serviceName
                for (const each of plain.spec.volumeClaimTemplates ?? []) each.spec = {resources: {requests: {storage: each.spec.resources.requests.storage}}}
                return {...plain, spec: kind === 'CronJob' ? plain.spec : {...plain.spec, template: pods}}
            }
            const wanted = strip(workload) as KubeObject
            const pods = (kind === 'CronJob' ? wanted.spec.jobTemplate.spec : wanted.spec) as { template: KubeObject }
            pods.template.metadata = {labels: {}, ...pods.template.metadata, name: ''} as KubeObject['metadata']
            assert.deepEqual(strip(result), wanted, what)
        }
    })

    it('has no label by which the original is found, and rules about its pods mean its own', () => {
        const rule = (app: string): object => ({labelSelector: {matchLabels: {app}}, topologyKey: 'kubernetes.io/hostname'})
        const workload: KubeObject = object('Deployment', {
            replicas: 2, selector: {matchLabels: {app: 'web'}},
            template: template({containers: [web], affinity: {podAntiAffinity: {requiredDuringSchedulingIgnoredDuringExecution: [rule('web'), rule('other')]}}, topologySpreadConstraints: [{maxSkew: 1, topologyKey: 'zone', labelSelector: {matchExpressions: [{key: 'app', operator: 'In', values: ['web']}]}}]}, {labels: {app: 'web', tier: 'front', team: 'a'}})
        }, {labels: {app: 'web', tier: 'own', team: 'a'}})
        const {told, ...copy} = copied(workload, {services: [service('web', {tier: 'front'}), service('other', {app: 'other'})]})
        assert.deepEqual(told.labels, {app: 'web', tier: 'front'})
        const [{metadata, spec}] = made({...copy, told})
        //A label of the workload itself with another value is no name of the pods
        assert.deepEqual([metadata.labels, spec.selector, spec.template.metadata.labels], [{...NAMED, tier: 'own', team: 'a'}, {matchLabels: NAMED}, {...NAMED, team: 'a'}])
        const {affinity, topologySpreadConstraints} = spec.template.spec
        assert.deepEqual(affinity.podAntiAffinity.requiredDuringSchedulingIgnoredDuringExecution, [{...rule('x'), labelSelector: {matchLabels: NAMED}}, rule('other')])
        assert.deepEqual(topologySpreadConstraints[0].labelSelector, {matchLabels: NAMED})
    })

    it('has Services of its own, which are new ones and like the first in everything else', () => {
        const services: KubeObject[] = [
            service('web', {app: 'web'}, {type: 'NodePort', sessionAffinity: 'ClientIP', publishNotReadyAddresses: true, ports: [{name: 'http', port: 80, targetPort: 'http', nodePort: 30080, protocol: 'TCP'}]}, {annotations: {team: 'a'}}),
            service('web-admin', {app: 'web'}), service('public', {app: 'web'}), service('other', {app: 'other'})
        ]
        const copy: Copy = copied(FIXTURES.plain, {services, ingresses: [{metadata: {name: 'door'}, spec: {rules: [{http: {paths: [{backend: {service: {name: 'web'}}}]}}]}} as KubeObject]})
        const [, ...all] = made(copy)
        assert.deepEqual(all.map(({metadata}: KubeObject) => metadata.name), ['copy', 'copy-admin', 'copy-public'])
        assert.deepEqual(all[0], {apiVersion: 'v1', kind: 'Service', metadata: {name: 'copy', namespace: 'shop', annotations: {team: 'a'}}, spec: {type: 'NodePort', sessionAffinity: 'ClientIP', publishNotReadyAddresses: true, selector: NAMED, ports: [{name: 'http', port: 80, targetPort: 'http', protocol: 'TCP'}]}})
        assert.deepEqual(copy.told.ingresses, ['door'], 'two entries cannot have one address')
        assert.deepEqual(problemsInNew(copy.draft, {workload: {...copy.base, metadata: {...copy.base.metadata, namespace: 'shop'}}, services, ingresses: [], routes: []}, 'Deployment', 'copy'), {})
        assert.equal(made(copy, (draft) => void (draft.services[0].type = 'ClusterIP'))[1].spec.type, 'ClusterIP')
    })

    it('shares no disk that only one node can have', () => {
        const volumes: object[] = [{name: 'data', persistentVolumeClaim: {claimName: 'web-data'}}, {name: 'files', persistentVolumeClaim: {claimName: 'shared'}}, {name: 'gone', persistentVolumeClaim: {claimName: 'gone'}}, {name: 'settings', configMap: {name: 'c', defaultMode: 256}}]
        const copy: Copy = copied(object('Deployment', {replicas: 1, selector: {matchLabels: {app: 'web'}}, template: template({containers: [web], volumes})}), {}, [claim('web-data', ['ReadWriteOnce'], '1500Mi'), claim('shared', ['ReadWriteMany'], '1Gi')])
        assert.deepEqual(copy.told.claims, ['web-data', 'gone'])
        const all: KubeObject[] = made(copy)
        assert.deepEqual(all.map(({kind, metadata}: KubeObject) => `${kind} ${metadata.name}`), ['PersistentVolumeClaim copy-data', 'PersistentVolumeClaim copy-gone', 'Deployment copy'])
        assert.deepEqual(all[0], {apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: {name: 'copy-data', namespace: 'shop', annotations: {team: 'a'}}, spec: {accessModes: ['ReadWriteOnce'], storageClassName: 'fast', resources: {requests: {storage: '1500Mi'}}}})
        assert.equal(made(copy, (draft) => void (draft.volumes[0].size = 3))[0].spec.resources.requests.storage, '3Gi', 'what somebody has changed counts')
        assert.deepEqual(all[2].spec.template.spec.volumes, [{name: 'data', persistentVolumeClaim: {claimName: 'copy-data'}}, {name: 'files', persistentVolumeClaim: {claimName: 'shared'}}, {name: 'gone', persistentVolumeClaim: {claimName: 'copy-gone'}}, {name: 'settings', configMap: {name: 'c', defaultMode: 256}}])
    })

    it('of a StatefulSet keeps the class of its claims, and is named by its own Service', () => {
        const workload: KubeObject = object('StatefulSet', {
            replicas: 2, serviceName: 'web', podManagementPolicy: 'Parallel', selector: {matchLabels: {app: 'web'}}, updateStrategy: {type: 'RollingUpdate', rollingUpdate: {partition: 0, maxUnavailable: 1}}, template: template({containers: [web]}),
            volumeClaimTemplates: [{apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: {name: 'data', labels: {keep: 'me'}, creationTimestamp: null}, spec: {accessModes: ['ReadWriteOncePod'], storageClassName: 'fast', resources: {requests: {storage: '64Mi'}}}, status: {phase: 'Pending'}}]
        })
        const [{spec}, headless] = made(copied(workload, {services: [service('web', {app: 'web'}, {clusterIP: 'None', clusterIPs: ['None']})]}))
        assert.deepEqual([spec.serviceName, headless.metadata.name, headless.spec.clusterIP, spec.podManagementPolicy, spec.updateStrategy.rollingUpdate], ['copy', 'copy', 'None', 'Parallel', {partition: 0, maxUnavailable: 1}])
        assert.deepEqual(spec.volumeClaimTemplates, [{metadata: {name: 'data', labels: {keep: 'me'}}, spec: {accessModes: ['ReadWriteOncePod'], storageClassName: 'fast', resources: {requests: {storage: '64Mi'}}}}])
    })

    it('of a Job can run: it has none of the marks of the first', () => {
        const marks: object = {'controller-uid': 'u', 'batch.kubernetes.io/controller-uid': 'u', 'job-name': 'web', 'batch.kubernetes.io/job-name': 'web'}
        const [{spec, metadata}] = made(copied(object('Job', {backoffLimit: 2, selector: {matchLabels: {'batch.kubernetes.io/controller-uid': 'u'}}, template: template({restartPolicy: 'Never', containers: [web]}, {labels: {...marks, team: 'a'}})}, {labels: marks, ownerReferences: [{kind: 'CronJob', name: 'x', uid: 'y'}]})))
        assert.deepEqual([spec.selector, spec.template.metadata.labels, spec.backoffLimit, metadata.ownerReferences, metadata.uid], [undefined, {...NAMED, team: 'a'}, 2, undefined, undefined])
    })
})

describe('A file with workloads', () => {
    const job: KubeObject = object('Deployment', {
        replicas: 1, selector: {matchLabels: {app: 'web'}}, template: template({
            serviceAccountName: 'runner', imagePullSecrets: [{name: 'registry'}], initContainers: [{name: 'first', image: 'busybox', envFrom: [{configMapRef: {name: 'early'}}]}],
            containers: [{...web, args: ['yes', '0644', '1.10', 'a: b # c', ' line\nline ']}], volumes: [{name: 'a', projected: {sources: [{configMap: {name: 'p'}}, {secret: {name: 'q'}}]}}, {name: 'b', secret: {secretName: 's'}}, {name: 'c', persistentVolumeClaim: {claimName: 'd'}}]
        })
    }, {creationTimestamp: '2026-12-14T00:00:00Z', managedFields: [{}], annotations: {'kubectl.kubernetes.io/last-applied-configuration': '{}', note: 'yes'}}, {status: {replicas: 1}})

    it('can be read again and gives the same, without what belongs to the place it comes from', () => {
        const all: KubeObject[] = [job, service('web', {app: 'web'}, {type: 'NodePort', ports: [{port: 80, nodePort: 30080}]}), service('db', {app: 'db'}, {clusterIP: 'None'}), claim('d', ['ReadWriteOnce'], '1Gi')]
        const {pieces, faults} = piecesOf(fileOf(all, ['a note', 'and another']))
        assert.deepEqual(faults, [])
        assert.deepEqual(pieces.map(({object: each}: Piece) => each), all.map(cleaned))
        const [first, node, headless, disk] = pieces.map(({object: each}: Piece) => each)
        assert.deepEqual(first.metadata, {name: 'web', annotations: {note: 'yes'}})
        assert.deepEqual([node.spec.ports, node.spec.clusterIP, headless.spec.clusterIP, disk.spec.volumeName, disk.metadata.annotations], [[{port: 80}], undefined, 'None', undefined, {team: 'a'}])
        assert.deepEqual(pieces.map(({namespace}: Piece) => namespace), [undefined, undefined, undefined, undefined])
    })

    it('knows what the workloads need, and what leads to them', () => {
        assert.deepEqual(referencesOf(job, 'Deployment'), {configMaps: ['early', 'p'], secrets: ['q', 'registry', 's'], claims: ['d'], accounts: ['runner']})
        const ingress = (name: string, to: string): KubeObject => ({metadata: {name}, spec: {rules: [{http: {paths: [{backend: {service: {name: to}}}]}}]}} as KubeObject)
        const route = (name: string, to: string): KubeObject => ({metadata: {name}, spec: {rules: [{backendRefs: [{name: to}]}]}} as KubeObject)
        const scaler = (name: string): KubeObject => ({metadata: {name}, spec: {scaleTargetRef: {kind: 'Deployment', name}}} as KubeObject)
        //With the one beside a route that sends it on to HTTPS
        const beside = (name: string): KubeObject => ({metadata: {name: `${name}-redirect`, annotations: {'k3nest.dev/redirects': name}}, spec: {rules: [{filters: [{type: 'RequestRedirect'}]}]}} as KubeObject)
        const found = aroundOf([job], {services: [service('web', {app: 'web'}), service('x', {app: 'x'}), service('none', {})], ingresses: [ingress('in', 'web'), ingress('out', 'x')], routes: [route('in', 'web'), route('out', 'x'), beside('in'), beside('out')], scalers: [scaler('web'), scaler('x')]})
        assert.deepEqual([found.services, found.ingresses, found.routes, found.scalers].map((all) => all.map(({metadata}) => metadata.name)), [['web'], ['in'], ['in', 'in-redirect'], ['web']])
    })

    it('can be made again: the pods keep every label that the selector asks for', () => {
        const labels: object = {app: 'web', 'app.kubernetes.io/managed-by': 'Helm'}
        const {metadata, spec} = cleaned(object('Deployment', {selector: {matchLabels: labels}, template: template({containers: [web]}, {labels})}, {labels}))
        assert.deepEqual([metadata.labels, spec.selector.matchLabels, spec.template.metadata.labels], [{app: 'web'}, labels, labels])
    })

    it('leaves the snapshot or the claim behind whose data a claim had, but not what something else fills it with', () => {
        const claim = (spec: object): object => cleaned(object('PersistentVolumeClaim', {accessModes: ['ReadWriteOnce'], volumeName: 'pvc-1', ...spec})).spec
        const snapshot: object = {apiGroup: 'snapshot.storage.k8s.io', kind: 'VolumeSnapshot', name: 'db-1'}
        assert.deepEqual(claim({dataSource: snapshot, dataSourceRef: snapshot}), {accessModes: ['ReadWriteOnce']})
        const other: object = {apiGroup: 'example.com', kind: 'Filler', name: 'one'}
        assert.deepEqual(claim({dataSourceRef: other}), {accessModes: ['ReadWriteOnce'], dataSourceRef: other})
    })

    it('has a name with its time', () => assert.equal(nameOfFile('shop', new Date(2026, 11, 4, 9, 5)), 'shop-20261204-0905.yaml'))
})

describe('A file from elsewhere', () => {
    const TEXT: string = `apiVersion: v1
kind: Namespace
metadata: {name: old}
---
# About the settings
apiVersion: v1
kind: ConfigMap
metadata:
  namespace: old # where it was
  name: settings
data:
  answer: "yes"
  mode: 'a very long line that has to stay one line, whatever its length may be, as it is a text with a meaning of its own and more'
  script: |
    if a; then
      b
    fi
immutable: no
---
apiVersion: v1
kind: Secret
metadata: {name: s}
`

    it('goes where the person says, and stays as it is in everything else', () => {
        const {pieces, faults} = piecesOf(TEXT, true)
        assert.deepEqual(faults, [])
        assert.deepEqual(pieces.map(({kind, name, namespace}: Piece) => [kind, name, namespace]), [['ConfigMap', 'settings', undefined], ['Secret', 's', undefined]])
        const [before] = piecesOf(TEXT).pieces.filter(({kind}: Piece) => kind === 'ConfigMap')
        const again: KubeObject = piecesOf(pieces[0].body).pieces[0].object
        assert.deepEqual(again, {...before.object, metadata: {name: 'settings'}})
        //Kubernetes reads this word as false, and shall still do so
        assert.match(pieces[0].body, /immutable: no$/m)
        assert.match(pieces[0].body, /answer: "yes"/)
        assert.doesNotMatch(pieces[0].body, /namespace/)
    })

    it('keeps its namespaces when they are wanted', () => assert.deepEqual(piecesOf(TEXT).pieces.map(({namespace}: Piece) => namespace), [undefined, 'old', undefined]))

    it('may be a list', () => {
        const [piece] = piecesOf(JSON.stringify({kind: 'List', apiVersion: 'v1', items: [{apiVersion: 'v1', kind: 'ConfigMap', metadata: {name: 'a', namespace: 'old'}}]}), true).pieces
        assert.deepEqual([piece.namespace, JSON.parse(piece.body)], [undefined, {apiVersion: 'v1', kind: 'ConfigMap', metadata: {name: 'a'}}])
    })
})
