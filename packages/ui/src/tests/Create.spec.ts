import {describe, it} from 'node:test'
import assert from 'node:assert/strict'
import {newApp, objectsOf, problemsOf, type AppDraft} from '../create/app.ts'
import {inOrder, piecesOf, waitsFor, type Piece} from '../create/pieces.ts'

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

describe('An application', () => {
    const app = (changes: Partial<AppDraft>): AppDraft => ({...newApp('shop'), name: 'web', image: 'nginx:1.29', ...changes})

    it('needs a name and an image, and no more', () => {
        assert.deepEqual(problemsOf(newApp('shop')), {name: 'required', image: 'required'})
        assert.deepEqual(problemsOf(app({})), {})
        const [deployment, ...others] = objectsOf(app({}))
        assert.deepEqual(others, [])
        assert.deepEqual(deployment, {
            apiVersion: 'apps/v1', kind: 'Deployment', metadata: {name: 'web', namespace: 'shop', labels: {'app.kubernetes.io/name': 'web'}},
            spec: {replicas: 1, selector: {matchLabels: {'app.kubernetes.io/name': 'web'}}, template: {metadata: {labels: {'app.kubernetes.io/name': 'web'}}, spec: {containers: [{name: 'web', image: 'nginx:1.29'}]}}}
        })
    })

    it('says what cannot be', () => {
        for (const name of ['Web', '1web', 'web_1', '-web', 'web-', 'w'.repeat(64)]) assert.equal(problemsOf(app({name})).name, 'name', name)
        assert.deepEqual(problemsOf(app({access: 'cluster'})), {port: 'required'})
        for (const port of ['0', '65536', '80a', '-1']) assert.equal(problemsOf(app({port})).port, 'port', port)
        assert.deepEqual(problemsOf(app({access: 'host', port: '80', host: 'http://x', path: 'x'})), {host: 'host', path: 'path'})
        assert.deepEqual(problemsOf(app({access: 'host', port: '80', host: '*.nas.lan'})), {})
        assert.deepEqual(problemsOf(app({cpuLimit: '1 core', memoryRequest: '512MB'})), {cpuLimit: 'quantity', memoryRequest: 'quantity'})
        assert.deepEqual(problemsOf(app({cpuRequest: '2', cpuLimit: '500m', memoryRequest: '256Mi', memoryLimit: '1Gi'})), {cpuRequest: 'order'})
        assert.deepEqual(problemsOf(app({env: [{name: 'A', value: '1'}, {name: 'A', value: '2'}, {name: '', value: 'x'}, {name: '1B', value: ''}, {name: '', value: ''}]})), {'env.1': 'twice', 'env.2': 'required', 'env.3': 'variable'})
        assert.deepEqual(problemsOf(app({mount: 'data'})), {mount: 'mount'})
    })

    it('gets everything that was asked for', () => {
        const objects = objectsOf(app({replicas: 1, port: '8080', access: 'host', host: 'shop.nas.lan', env: [{name: 'A', value: ' 1 '}, {name: '', value: ''}], cpuRequest: '100m', memoryLimit: '256Mi', mount: '/data', size: 5, layer: 'web'}))
        assert.deepEqual(objects.map(({kind, metadata}) => `${kind} ${metadata.name}`), ['PersistentVolumeClaim web-data', 'Deployment web', 'Service web', 'Ingress web'])
        const [claim, deployment, service, ingress] = objects
        assert.equal(claim.spec.resources.requests.storage, '5Gi')
        assert.equal(deployment.metadata.labels?.['k3nest.dev/layer'], 'web')
        assert.deepEqual(deployment.spec.strategy, {type: 'Recreate'})
        assert.deepEqual(deployment.spec.template.spec, {
            containers: [{name: 'web', image: 'nginx:1.29', ports: [{containerPort: 8080}], env: [{name: 'A', value: ' 1 '}], resources: {requests: {cpu: '100m'}, limits: {memory: '256Mi'}}, volumeMounts: [{name: 'data', mountPath: '/data'}]}],
            volumes: [{name: 'data', persistentVolumeClaim: {claimName: 'web-data'}}]
        })
        assert.deepEqual(service.spec, {selector: {'app.kubernetes.io/name': 'web'}, ports: [{port: 8080, targetPort: 8080}]})
        assert.deepEqual(ingress.spec.rules[0], {host: 'shop.nas.lan', http: {paths: [{path: '/', pathType: 'Prefix', backend: {service: {name: 'web', port: {number: 8080}}}}]}})
        assert.deepEqual(objectsOf(app({port: '8080'})).map(({kind}) => kind), ['Deployment'])
    })
})
