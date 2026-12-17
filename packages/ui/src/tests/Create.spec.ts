import {describe, it} from 'node:test'
import assert from 'node:assert/strict'
import type {KubeObject, WorkloadKind} from 'shared/health'
import {inOrder, piecesOf, waitsFor, type Piece} from '../create/pieces.ts'
import {CREATABLE, creationOf, fitted, newDraft, problemsInNew, skeletonOf, type Bundle, type Draft, type SaveStep} from '../edit/model.ts'

const configMap = (name: string, rest: string = ''): string => `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: ${name}\n${rest}`

describe('The objects in a text', () => {
    it('are found one by one, each with its own words', () => {
        const text: string = `# the first\n${configMap('one')}---\n# only a comment\n---\n${configMap('two', '  namespace: shop\ndata:\n  mode: 0644 # as typed\n')}---\n`
        const {pieces, faults} = piecesOf(text)
        assert.deepEqual(faults, [])
        assert.deepEqual(pieces.map(({kind, name, namespace, line, type}: Piece) => [kind, name, namespace, line, type]), [['ConfigMap', 'one', undefined, 2, 'application/yaml'], ['ConfigMap', 'two', 'shop', 9, 'application/yaml']])
        assert.match(pieces[1].body, /mode: 0644 # as typed/)
        assert.doesNotMatch(pieces[0].body, /two/)
    })

    it('are read as Kubernetes reads them', () => {
        const {pieces: [{object}]} = piecesOf(configMap('one', 'data:\n  mode: 0644\n  on: yes\n  time: 12:30:45\n  day: 2026-12-14\n  text: "0644"\n'))
        assert.deepEqual(object.data, {mode: 420, true: true, time: '12:30:45', day: '2026-12-14', text: '0644'})
    })

    it('of a list are sent one by one', () => {
        const {pieces} = piecesOf('apiVersion: v1\nkind: List\nitems:\n- {apiVersion: v1, kind: Secret, metadata: {name: a}, data: {mode: 0644}}\n- {apiVersion: v1, kind: ConfigMap, metadata: {generateName: b-}}\n')
        assert.deepEqual(pieces.map(({kind, name, type}: Piece) => [kind, name, type]), [['Secret', 'a', 'application/json'], ['ConfigMap', 'b-*', 'application/json']])
        assert.equal(JSON.parse(pieces[0].body).data.mode, 420)
    })

    it('say where something is wrong', () => {
        assert.deepEqual(piecesOf('').faults, [{what: 'empty'}])
        assert.deepEqual(piecesOf('# nothing\n').faults, [{what: 'empty'}])
        assert.deepEqual(piecesOf(`${configMap('one')}---\nkind: Pod\n`).faults, [{line: 6, what: 'noKind'}])
        assert.deepEqual(piecesOf('apiVersion: v1\nkind: Pod\nmetadata: {}\n').faults, [{line: 1, what: 'noName', text: 'Pod'}])
        const [fault] = piecesOf('apiVersion: v1\nkind: Pod\n  metadata: x\n').faults
        assert.deepEqual([fault.what, fault.line], ['syntax', 2])
        assert.equal(piecesOf('a: 1\na: 2\n').faults[0].what, 'syntax')
        assert.equal(piecesOf('just words').faults[0].what, 'noKind')
        //A few lines that would become gigabytes
        const bomb: string = ['a: &a [x,x,x,x,x,x,x,x,x]', ...'bcdefghi'.split('').map((each: string, i: number) => `${each}: &${each} [${Array(9).fill(`*${'abcdefgh'[i]}`).join(',')}]`)].join('\n')
        assert.equal(piecesOf(bomb).faults[0].what, 'syntax')
    })

    it('are made in an order that works', () => {
        const {pieces} = piecesOf([
            'apiVersion: example.com/v1\nkind: Shop\nmetadata: {name: s}\n', configMap('one', '  namespace: new\n'), 'apiVersion: v1\nkind: Namespace\nmetadata: {name: new}\n',
            'apiVersion: apiextensions.k8s.io/v1\nkind: CustomResourceDefinition\nmetadata: {name: shops.example.com}\nspec: {group: example.com, names: {kind: Shop}}\n'
        ].join('---\n'))
        const order: Piece[] = inOrder(pieces)
        assert.deepEqual(order.map(({kind}: Piece) => kind), ['Namespace', 'CustomResourceDefinition', 'Shop', 'ConfigMap'])
        const [namespace, definition, shop, map] = order
        assert.deepEqual([waitsFor(map, 'new', [namespace]), waitsFor(map, 'shop', [namespace]), waitsFor(shop, 'shop', [namespace]), waitsFor(shop, 'shop', [definition]), waitsFor(map, 'shop', [definition]), waitsFor(namespace, undefined, [namespace])], [true, false, false, true, false, false])
    })
})

describe('A new workload', () => {
    const EMPTY = (kind: WorkloadKind, taken: string[] = []): Bundle => ({workload: skeletonOf(kind, 'shop'), services: taken.map((name: string) => ({metadata: {name}}) as KubeObject), ingresses: [], routes: []})
    const draft = (edit: (draft: Draft) => void = () => undefined): Draft => {
        const next: Draft = structuredClone(newDraft())
        next.containers[0].draft.image = 'nginx:1.29'
        edit(next)
        return next
    }
    const made = (kind: WorkloadKind, edit?: (draft: Draft) => void): SaveStep[] => creationOf(kind, 'shop', ' web ', draft(edit))
    const objects = (steps: SaveStep[]): KubeObject[] => steps.map((step: SaveStep) => step.what === 'create' ? step.object : assert.fail(`${step.what} ${step.kind}`))
    const NAMED: object = {'app.kubernetes.io/name': 'web'}
    const TEMPLATE = {metadata: {labels: NAMED}, spec: {containers: [{name: 'web', image: 'nginx:1.29'}]}}
    const ONCE = {metadata: {labels: NAMED}, spec: {containers: [{name: 'web', image: 'nginx:1.29'}], restartPolicy: 'OnFailure'}}
    const metadata = {name: 'web', namespace: 'shop', labels: NAMED}

    it('is as small as it can be, of every kind', () => {
        assert.deepEqual(objects(made('Deployment')), [{apiVersion: 'apps/v1', kind: 'Deployment', metadata, spec: {replicas: 1, selector: {matchLabels: NAMED}, template: TEMPLATE}}])
        assert.deepEqual(objects(made('StatefulSet')), [{apiVersion: 'apps/v1', kind: 'StatefulSet', metadata, spec: {replicas: 1, selector: {matchLabels: NAMED}, template: TEMPLATE}}])
        assert.deepEqual(objects(made('DaemonSet')), [{apiVersion: 'apps/v1', kind: 'DaemonSet', metadata, spec: {selector: {matchLabels: NAMED}, template: TEMPLATE}}])
        assert.deepEqual(objects(made('Job')), [{apiVersion: 'batch/v1', kind: 'Job', metadata, spec: {template: ONCE}}])
        assert.deepEqual(objects(made('CronJob', ({basic}) => void (basic.schedule = '0 3 * * *'))), [{apiVersion: 'batch/v1', kind: 'CronJob', metadata, spec: {schedule: '0 3 * * *', jobTemplate: {spec: {template: ONCE}}}}])
    })

    it('needs a name, a place, a container and an image, also when nothing was ever there', () => {
        const none: Draft = newDraft()
        const key: string = none.containers[0].key
        for (const kind of CREATABLE) assert.deepEqual(problemsInNew(none, EMPTY(kind), kind, ''), {'basic|name|': 'required', [`containers|${key}|name`]: 'required', [`containers|${key}|image`]: 'required', ...kind === 'CronJob' ? {'basic|schedule|': 'required'} : {}}, kind)
        assert.deepEqual(problemsInNew(draft(), {...EMPTY('Deployment'), workload: skeletonOf('Deployment', '')}, 'Deployment', 'web'), {'basic|namespace|': 'required'})
        assert.deepEqual(problemsInNew(draft((each) => void (each.containers = [])), EMPTY('Deployment'), 'Deployment', 'web'), {'containers|all|': 'required'})
        assert.deepEqual(problemsInNew(draft(), EMPTY('Deployment'), 'Deployment', 'web'), {})
        assert.equal(problemsInNew(draft(), EMPTY('Deployment'), 'Deployment', 'Web')['basic|name|'], 'name')
    })

    it('keeps its own label, whatever else it is given', () => {
        const edit = (each: Draft): void => {
            each.basic.labels.push({name: 'team', value: 'a'})
            each.basic.layer = 'service'
            each.basic.description = ' The shop '
            each.advanced.podLabels.push({name: 'tier', value: 'front'})
        }
        const [{metadata: {labels, annotations}, spec}] = objects(made('Deployment', edit))
        assert.deepEqual([labels, annotations], [{...NAMED, team: 'a', 'k3nest.dev/layer': 'service'}, {'k3nest.dev/description': 'The shop'}])
        assert.deepEqual([spec.selector.matchLabels, spec.template.metadata.labels], [NAMED, {...NAMED, tier: 'front'}])
        assert.deepEqual(problemsInNew(draft((each) => void each.basic.labels.push({name: 'app.kubernetes.io/name', value: 'other'})), EMPTY('Deployment'), 'Deployment', 'web'), {'basic|labels|0': 'twice'})
    })

    const reached = (each: Draft): void => {
        each.volumes.push({key: 'v', name: 'data', kind: 'newClaim', source: '', size: 5})
        each.mounts.push({container: each.containers[0].key, volume: 'v', path: '/data', part: '', readOnly: false})
        each.services.push({key: 's', name: '', type: 'ClusterIP', headless: false, sticky: false, ports: [{name: '', protocol: 'TCP', port: '80', target: '8080', nodePort: ''}]})
        each.ingresses.push({key: 'i', name: '', className: '', tls: [], rules: [{host: 'web.example', paths: [{path: '/', type: 'Prefix', service: '', port: '80'}]}]})
    }

    it('is made with what it needs and what leads to it, in this order, and what has no name is called like it', () => {
        assert.deepEqual(problemsInNew(draft(reached), EMPTY('Deployment'), 'Deployment', 'web'), {})
        const steps: SaveStep[] = made('Deployment', reached)
        assert.deepEqual(steps.map(({what, kind, name}: SaveStep) => `${what} ${kind} ${name}`), ['create PersistentVolumeClaim web-data', 'create Deployment web', 'create Service web', 'create Ingress web'])
        const [, deployment, service, ingress] = objects(steps)
        assert.deepEqual(deployment.spec.template.spec.volumes, [{name: 'data', persistentVolumeClaim: {claimName: 'web-data'}}])
        assert.deepEqual([service.spec.selector, ingress.spec.rules[0].http.paths[0].backend], [NAMED, {service: {name: 'web', port: {number: 80}}}])
        assert.equal(problemsInNew(draft(reached), EMPTY('Deployment', ['web']), 'Deployment', 'web')['network|s|name'], 'twice')
    })

    it('is reached through a Gateway by a route that is called like it, and leads to its Service', () => {
        const edit = (each: Draft): void => {
            reached(each)
            each.ingresses = []
            each.routes.push({key: 'r', kind: 'HTTPRoute', listener: '', name: '', gateway: 'traefik/web', hosts: 'web.example', rules: [{matches: [{path: '/', type: 'PathPrefix'}], backends: [{service: '', port: '80', weight: ''}]}]})
        }
        assert.deepEqual(problemsInNew(draft(edit), EMPTY('Deployment'), 'Deployment', 'web'), {})
        const route: KubeObject = objects(made('Deployment', edit)).at(-1)!
        assert.deepEqual([route.kind, route.metadata, route.spec], ['HTTPRoute', {name: 'web', namespace: 'shop'}, {parentRefs: [{name: 'web', namespace: 'traefik'}], hostnames: ['web.example'], rules: [{matches: [{path: {type: 'PathPrefix', value: '/'}}], backendRefs: [{name: 'web', port: 80}]}]}])
        assert.equal(made('CronJob', (each: Draft) => {
            edit(each)
            each.basic.schedule = '0 * * * *'
        }).some(({kind}: SaveStep) => kind === 'HTTPRoute'), false, 'nobody calls what runs by itself')
    })

    it('of a StatefulSet has a claim for each pod, and the Service that names them', () => {
        const edit = (each: Draft): void => {
            reached(each)
            each.volumes[0].kind = 'newTemplate'
            each.services[0].headless = true
        }
        const steps: SaveStep[] = made('StatefulSet', edit)
        assert.deepEqual(steps.map(({kind}: SaveStep) => kind), ['StatefulSet', 'Service', 'Ingress'])
        const [{spec}, service] = objects(steps)
        assert.deepEqual(spec.volumeClaimTemplates, [{metadata: {name: 'data'}, spec: {accessModes: ['ReadWriteOnce'], resources: {requests: {storage: '5Gi'}}}}])
        assert.deepEqual([spec.serviceName, service.spec.clusterIP, spec.template.spec.volumes, spec.template.spec.containers[0].volumeMounts], ['web', 'None', undefined, [{name: 'data', mountPath: '/data'}]])
        //The same form for another kind: one claim, made before
        assert.deepEqual(made('Deployment', edit).map(({kind, name}: SaveStep) => `${kind} ${name}`), ['PersistentVolumeClaim web-data', 'Deployment web', 'Service web', 'Ingress web'])
    })

    it('has nothing of what was typed for another kind', () => {
        const edit = (each: Draft): void => {
            Object.assign(each.basic, {replicas: 3, schedule: '@daily', zone: 'Asia/Shanghai', overlap: 'Forbid', suspended: true, restart: 'Never', retries: '2', completions: '4', parallelism: '2'})
            Object.assign(each.advanced, {strategy: 'Recreate', partition: '1', deadline: '60', ready: '5', history: '3'})
            each.services.push({key: 's', name: 'web', type: 'ClusterIP', headless: false, sticky: false, ports: [{name: '', protocol: 'TCP', port: '80', target: '', nodePort: ''}]})
        }
        const keys = (kind: WorkloadKind): string[] => Object.keys(objects(made(kind, edit)).find((object: KubeObject) => object.kind === kind)!.spec).sort()
        assert.deepEqual(keys('Deployment'), ['minReadySeconds', 'progressDeadlineSeconds', 'replicas', 'revisionHistoryLimit', 'selector', 'strategy', 'template'])
        assert.deepEqual(keys('StatefulSet'), ['minReadySeconds', 'replicas', 'revisionHistoryLimit', 'selector', 'template', 'updateStrategy'])
        assert.deepEqual(keys('DaemonSet'), ['minReadySeconds', 'revisionHistoryLimit', 'selector', 'template'])
        assert.deepEqual(keys('Job'), ['backoffLimit', 'completions', 'parallelism', 'template'])
        assert.deepEqual(keys('CronJob'), ['concurrencyPolicy', 'jobTemplate', 'schedule', 'suspend', 'timeZone'])
        assert.deepEqual(made('Job', edit).map(({kind}: SaveStep) => kind), ['Job'])
        const once: Draft = fitted(draft(edit), 'Job')
        assert.deepEqual(fitted(once, 'Job'), once)
    })
})
