import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import type {KubeObject, WorkloadKind} from 'shared/health'
import {applied} from '../change/apply.ts'
import {changesOf, Conflict, keeperOf, patchOf, revisionsOf, subjectOf, surplusOf, templateOf, versionIn, type Order, type Revision} from '../change/orders.ts'
import {differences, put, valueAt, type Difference} from '../change/patch.ts'
import {editable, editedOf} from '../lists/text.ts'
import {newScaler, scalerOf, scalerPatch, scalerView, withoutRequest, type ScalerDraft} from '../change/scaler.ts'
import {FIXTURES, object, template, web} from './workloads.ts'

const NOW: Date = new Date('2026-12-14T08:00:00Z')

const kindOf = ({kind}: KubeObject): WorkloadKind => kind as WorkloadKind

const image = (to: string, from: string = web.image): Order => ({what: 'image', images: [{container: 'web', init: false, from, to}]})

const paths = (all: Difference[]): string[] => all.map(({path}: Difference) => path)

const changed = (before: KubeObject, order: Order): KubeObject => {
    const patch = patchOf(order, before, kindOf(before), NOW)
    return patch ? applied(before, patch) : before
}

describe('changing a workload', () => {
    for (const [name, before] of Object.entries(FIXTURES)) {
        const kind: WorkloadKind = kindOf(before)
        const at: string = templateOf(kind).join('.')

        it(`${name}: an image that stays sends nothing, another one changes that image alone`, () => {
            assert.equal(patchOf(image(web.image), before, kind, NOW), undefined)
            const after: KubeObject = changed(before, image('registry.example/web:2.0.0'))
            assert.deepEqual(differences(before, after), [{path: `${at}.spec.containers[web].image`, from: web.image, to: 'registry.example/web:2.0.0'}])
            assert.deepEqual(surplusOf(image('registry.example/web:2.0.0'), kind, before, after), [])
        })

        it(`${name}: a layer is one label, and can be taken away again`, () => {
            const after: KubeObject = changed(before, {what: 'layer', to: 'web'})
            assert.equal(after.metadata.labels?.['k3nest.dev/layer'], 'web')
            assert.deepEqual(differences({...before, metadata: {...before.metadata, labels: undefined}}, {...after, metadata: {...after.metadata, labels: undefined}}), [])
            assert.equal(patchOf({what: 'layer', to: 'web'}, after, kind, NOW), undefined)
            assert.deepEqual(changed(after, {what: 'layer', to: undefined}).metadata.labels ?? {}, before.metadata.labels ?? {})
        })

        if (kind === 'CronJob') continue
        it(`${name}: a restart is one annotation in the template`, () => {
            const after: KubeObject = changed(before, {what: 'restart'})
            assert.equal((valueAt(after, [...templateOf(kind), 'metadata', 'annotations', 'kubectl.kubernetes.io/restartedAt'])), NOW.toISOString())
            assert.deepEqual(surplusOf({what: 'restart'}, kind, before, after), [])
            const without = ({spec}: KubeObject): object => ({...spec, template: {...spec.template, metadata: undefined}})
            assert.deepEqual(without(after), without(before))
        })
    }

    it('finds the container by its name after somebody has put one in front', () => {
        const before: KubeObject = FIXTURES['a side container in front']
        const patch = patchOf(image('web:2'), before, 'Deployment', NOW)
        assert.deepEqual(patch?.body, [
            {op: 'test', path: '/spec/template/spec/containers/1/name', value: 'web'},
            {op: 'test', path: '/spec/template/spec/containers/1/image', value: web.image},
            {op: 'replace', path: '/spec/template/spec/containers/1/image', value: 'web:2'}
        ])
        //The order it was made for is gone: the test stops it
        assert.throws(() => applied(FIXTURES.plain, patch!))
    })

    it('writes nothing over the change of somebody else, and says what is there', () => {
        const other: KubeObject = changed(FIXTURES.plain, image('web:other'))
        assert.throws(() => patchOf(image('web:2'), other, 'Deployment', NOW), (error: Conflict) => error instanceof Conflict && error.seen === web.image && error.found === 'web:other')
        assert.throws(() => patchOf({what: 'scale', from: 5, to: 6}, FIXTURES.plain, 'Deployment', NOW), Conflict)
    })

    it('does not mind what is none of its business', () => {
        const busy: KubeObject = {...FIXTURES.plain, metadata: {...FIXTURES.plain.metadata, resourceVersion: '99'} as KubeObject['metadata'], status: {readyReplicas: 1}, spec: {...FIXTURES.plain.spec, paused: true}}
        assert.equal(changed(busy, {what: 'scale', from: 2, to: 4}).spec.replicas, 4)
        assert.equal(changed(busy, {what: 'scale', from: 2, to: 4}).spec.paused, true)
    })

    it('remembers how many there were before it was stopped', () => {
        const stopped: KubeObject = changed(FIXTURES.plain, {what: 'scale', from: 2, to: 0})
        assert.deepEqual([stopped.spec.replicas, subjectOf(stopped, 'Deployment').before], [0, 2])
        assert.deepEqual(surplusOf({what: 'scale', from: 2, to: 0}, 'Deployment', FIXTURES.plain, stopped), [])
        const bare: KubeObject = changed(FIXTURES['without labels and annotations'], {what: 'scale', from: 1, to: 0})
        assert.deepEqual([bare.spec.replicas, subjectOf(bare, 'Deployment').before], [0, 1])
    })

    it('tells what a webhook adds, and not what the server always changes', () => {
        const before: KubeObject = FIXTURES.plain
        const after: KubeObject = changed(before, image('web:2'))
        const answer: KubeObject = {...after, metadata: {...after.metadata, generation: 4, resourceVersion: '8', managedFields: [{}], annotations: {'deployment.kubernetes.io/revision': '4'}} as KubeObject['metadata'], spec: {...after.spec, minReadySeconds: 5}, status: {}}
        assert.deepEqual(paths(surplusOf(image('web:2'), 'Deployment', before, answer)), ['spec.minReadySeconds'])
    })

    it('knows who will put it back', () => {
        assert.deepEqual(keeperOf(FIXTURES['from a chart']), {by: 'helm', name: 'shop'})
        assert.deepEqual(keeperOf(FIXTURES['owned by an operator']), {by: 'owner', name: 'Postgres main'})
        assert.equal(keeperOf(FIXTURES.plain), undefined)
    })
})

describe('going back', () => {
    const owner = [{kind: 'Deployment', name: 'web', uid: 'u1', controller: true}]
    const set = (number: number, tag: string, uid: string = 'u1'): KubeObject => ({
        kind: 'ReplicaSet', metadata: {name: `web-${number}`, creationTimestamp: `2026-12-0${number}T00:00:00Z`, annotations: {'deployment.kubernetes.io/revision': String(number)}, ownerReferences: [{...owner[0], uid}] as object[] as KubeObject['metadata']['ownerReferences']},
        spec: {replicas: 0, template: {metadata: {labels: {app: 'web', 'pod-template-hash': `h${number}`}}, spec: {containers: [{name: 'web', image: `registry.example/web:${tag}`}]}}}
    })

    it('reads the versions of a Deployment from its own ReplicaSets, the newest first', () => {
        const all: Revision[] = revisionsOf(FIXTURES.plain, [set(1, '0.8.0'), set(3, '1.0.0'), set(2, '0.9.0'), set(9, '9.9.9', 'somebody else')])
        assert.deepEqual(all.map(({number, images}) => [number, images]), [[3, ['registry.example/web:1.0.0']], [2, ['registry.example/web:0.9.0']], [1, ['registry.example/web:0.8.0']]])
        const before: KubeObject = FIXTURES.plain
        const order: Order = {what: 'rollBack', from: valueAt(before, ['spec', 'template']) as KubeObject, to: all[1]}
        const after: KubeObject = changed(before, order)
        assert.deepEqual(after.spec.template, {metadata: {labels: {app: 'web'}}, spec: {containers: [{name: 'web', image: 'registry.example/web:0.9.0'}]}})
        assert.deepEqual(surplusOf(order, 'Deployment', before, after), [])
        assert.deepEqual(paths(changesOf(before.spec.template, all[1].template)), ['spec.containers[web].image'])
    })

    it('reads those of the others from their ControllerRevisions, which are kept as patches', () => {
        const before: KubeObject = FIXTURES['claim templates']
        const kept: KubeObject[] = [1, 2].map((number: number) => ({metadata: {name: `web-${number}`, ownerReferences: [{...owner[0], kind: 'StatefulSet'}]}, revision: number, data: {spec: {template: {...template({containers: [{name: 'web', image: `web:${number}`}]}), $patch: 'replace'}}}}))
        const [, older]: Revision[] = revisionsOf(before, kept)
        assert.deepEqual([older.number, '$patch' in older.template], [1, false])
        assert.equal(changed(before, {what: 'rollBack', from: before.spec.template, to: older}).spec.template.spec.containers[0].image, 'web:1')
    })

    it('does not go back over a template somebody has changed since it was looked at', () => {
        const [, older]: Revision[] = revisionsOf(FIXTURES.plain, [set(3, '1.0.0'), set(2, '0.9.0')])
        assert.throws(() => patchOf({what: 'rollBack', from: FIXTURES.plain.spec.template, to: older}, changed(FIXTURES.plain, image('web:other')), 'Deployment', NOW), Conflict)
    })

    it('does not count a restart as a change', () => {
        const restarted: KubeObject = changed(FIXTURES.plain, {what: 'restart'})
        assert.deepEqual(changesOf(restarted.spec.template, FIXTURES.plain.spec.template), [])
    })
})

describe('patches', () => {
    it('write names with a slash or a tilde as JSON Pointer wants it', () => {
        const before: KubeObject = FIXTURES['annotations in the template']
        assert.deepEqual(put(before, ['spec', 'template', 'metadata', 'annotations', 'a/b~c'], 'e').at(-1), {op: 'replace', path: '/spec/template/metadata/annotations/a~1b~0c', value: 'e'})
    })

    it('add what is missing, take away what shall not be there, and refuse a way that does not exist', () => {
        assert.deepEqual(put(FIXTURES.plain, ['spec', 'minReadySeconds'], 3), [{op: 'add', path: '/spec/minReadySeconds', value: 3}])
        assert.deepEqual(put(FIXTURES.plain, ['spec', 'minReadySeconds'], undefined), [])
        assert.equal(put(FIXTURES.plain, ['spec', 'replicas'], undefined).at(-1)?.op, 'remove')
        assert.throws(() => put(FIXTURES.plain, ['spec', 'template', 'spec', 'containers', {named: 'nobody'}, 'image'], 'x'))
    })
})

describe('pausing the updates', () => {
    it('is one field, which goes away again', () => {
        const paused: KubeObject = changed(FIXTURES.plain, {what: 'pause', to: true})
        assert.deepEqual(differences(FIXTURES.plain, paused), [{path: 'spec.paused', from: undefined, to: true}])
        assert.equal(patchOf({what: 'pause', to: true}, paused, 'Deployment', NOW), undefined)
        assert.equal(patchOf({what: 'pause', to: false}, FIXTURES.plain, 'Deployment', NOW), undefined)
        assert.deepEqual(differences(FIXTURES.plain, changed(paused, {what: 'pause', to: false})), [])
    })
})

describe('the autoscaler of a workload', () => {
    const target = {namespace: 'shop', kind: 'Deployment' as const, name: 'web'}
    const apply = (before: KubeObject, draft: ScalerDraft): KubeObject => applied(before, {type: 'application/json-patch+json', body: scalerPatch(before, draft)})
    const external = {type: 'External', external: {metric: {name: 'queue'}, target: {type: 'AverageValue', averageValue: '30'}}}

    it('is made, found, read and changed, and what the form does not know stays', () => {
        const made: KubeObject = newScaler(target, {min: 2, max: 6, cpu: 80})
        assert.equal(scalerOf([newScaler({...target, name: 'other'}, {min: 1, max: 2}), made], target), made)
        assert.equal(scalerOf([made], {...target, kind: 'StatefulSet'}), undefined)
        assert.deepEqual(scalerView(made), {name: 'web', min: 2, max: 6, targets: [{of: 'cpu', target: 80}], others: 0})
        assert.deepEqual(scalerPatch(made, {min: 2, max: 6, cpu: 80}), [])
        const mixed: KubeObject = {...made, spec: {...made.spec, behavior: {scaleDown: {}}, metrics: [external, ...made.spec.metrics]}}
        const after: KubeObject = apply(mixed, {min: 1, max: 9, memory: 70})
        assert.deepEqual(after.spec, {...mixed.spec, minReplicas: 1, maxReplicas: 9, metrics: [external, {type: 'Resource', resource: {name: 'memory', target: {type: 'Utilization', averageUtilization: 70}}}]})
        assert.equal(scalerView(after).others, 1)
    })

    it('says why it cannot work, and whose request is missing', () => {
        const condition = (reason: string) => ({conditions: [{type: 'ScalingActive', status: 'False', reason, message: 'm'}]})
        const made: KubeObject = newScaler(target, {min: 1, max: 2, cpu: 50})
        assert.deepEqual(scalerView({...made, status: condition('FailedGetResourceMetric')}).trouble, {reason: 'FailedGetResourceMetric', message: 'm'})
        assert.equal(scalerView({...made, status: condition('ScalingDisabled')}).trouble, undefined)
        const pod = template({containers: [{name: 'a', resources: {requests: {cpu: '1'}}}, {name: 'b', resources: {limits: {cpu: '1'}}}, {name: 'c'}]}) as KubeObject
        assert.deepEqual(withoutRequest(pod, 'cpu'), ['c'])
        assert.deepEqual(withoutRequest(pod, 'memory'), ['a', 'b', 'c'])
    })
})

describe('the version a pod belongs to', () => {
    const pod = (metadata: object): KubeObject => ({metadata: {name: 'p', ...metadata}} as KubeObject)
    it('is named by its owner, or by its label', () => {
        assert.equal(versionIn(pod({ownerReferences: [{kind: 'ReplicaSet', name: 'web-abc', controller: true}]}), 'web'), 'web-abc')
        assert.equal(versionIn(pod({labels: {'controller-revision-hash': 'web-6d5'}, ownerReferences: [{kind: 'StatefulSet', name: 'web', controller: true}]}), 'web'), 'web-6d5')
        assert.equal(versionIn(pod({labels: {'controller-revision-hash': '6d5'}, ownerReferences: [{kind: 'DaemonSet', name: 'web', controller: true}]}), 'web'), 'web-6d5')
        assert.equal(versionIn(pod({}), 'web'), undefined)
    })
})

describe('an object as a text to edit', () => {
    const base: KubeObject = object('Deployment', {replicas: 2, template: template({containers: [{...web, args: ['0644', 'yes', 'on', 'No', '1e3', 'a: b', '012', '1_000', '0x1f', '0b1', '~', 'null', '12:30:45', '2026-12-14', '2026-12-14T08:00:00Z', '.inf', '1.', '=', '<<', ' x ', '# no', 'a\nb', '']}]})}, {managedFields: [{manager: 'x'}], annotations: {n: '012'}}, {status: {readyReplicas: 1}})

    it('comes back as it was when nobody touched it, also what looks like a number', () => {
        for (const [name, each] of [['typed', base], ...Object.entries(FIXTURES)] as [string, KubeObject][]) {
            const read = editedOf(editable(each), each)
            assert.ok('object' in read, name)
            assert.deepEqual(differences({...each, status: undefined}, {...read.object, status: undefined}), [], name)
        }
        assert.ok(!editable(base).includes('status') && !editable(base).includes('managedFields'))
    })

    it('says what is wrong with it, and stays the same object', () => {
        const fault = (text: string) => (editedOf(text, base) as { fault: { what: string, line?: number } }).fault
        assert.equal(fault('a: [').what, 'syntax')
        assert.equal(fault(`${editable(base)}\n  x: :\n y`).what, 'syntax')
        for (const text of ['', '- 1', 'hello', `${editable(base)}---\n${editable(base)}`]) assert.equal(fault(text).what, 'other', text)
        assert.equal(fault(editable(base).replace('name: web', 'name: other')).what, 'identity')
        assert.equal(fault(editable(base).replace('kind: Deployment', 'kind: DaemonSet')).what, 'identity')
    })
})
