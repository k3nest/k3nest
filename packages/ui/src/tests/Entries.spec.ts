import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import type {KubeObject} from 'shared/health'
import {changesBetween} from '../change/patch.ts'
import {clashesOf} from '../edit/clashes.ts'
import {entryFrom, entryOf, hiddenInEntry, newEntry, portsFor, problemsInEntry, type Entering, type EntryDraft} from '../edit/entries.ts'

const SERVICE: KubeObject = {
    apiVersion: 'v1', kind: 'Service', metadata: {name: 'web', namespace: 'shop', uid: 'u', labels: {team: 'a', 'k3nest.dev/x': 'y'}, annotations: {'metallb.io/pool': 'one'}},
    spec: {type: 'ClusterIP', clusterIP: '10.43.0.9', clusterIPs: ['10.43.0.9'], internalTrafficPolicy: 'Cluster', selector: {app: 'web'}, sessionAffinity: 'None', ports: [{name: 'http', port: 80, targetPort: 8080, protocol: 'TCP', appProtocol: 'h2c'}]}
} as KubeObject

const INGRESS: KubeObject = {
    apiVersion: 'networking.k8s.io/v1', kind: 'Ingress', metadata: {name: 'web', namespace: 'shop', uid: 'i'},
    spec: {ingressClassName: 'traefik', defaultBackend: {service: {name: 'web', port: {name: 'http'}}}, rules: [{host: 'shop.example', http: {paths: [{path: '/', pathType: 'Prefix', backend: {service: {name: 'web', port: {number: 80}}}}]}}]}
} as KubeObject

const KNOWN: ReadonlySet<string> = new Set(['web', 'api'])

const after = (object: KubeObject, kind: Entering, edit: (draft: EntryDraft) => void): string[] => {
    const before: EntryDraft = entryFrom(object, kind)
    const draft: EntryDraft = structuredClone(before)
    //The editor never copies what was read
    draft.service.origin = before.service.origin
    draft.ingress.origin = before.ingress.origin
    draft.route.origin = before.route.origin
    draft.service.ports.forEach((port, i) => void (port.origin = before.service.ports[i].origin))
    edit(draft)
    return changesBetween(object, entryOf(kind, 'shop', draft, before)).map(({steps, to}) => `${steps.map((step) => typeof step === 'string' ? step : step.named).join('.')}=${JSON.stringify(to)}`)
}

describe('A Service or an Ingress on its own page', () => {
    it('is the same when nothing was changed', () => {
        for (const [object, kind] of [[SERVICE, 'Service'], [INGRESS, 'Ingress']] as const) assert.deepEqual(after(object, kind, () => undefined), [])
    })

    it('changes one place for one field', () => {
        assert.deepEqual(after(SERVICE, 'Service', (draft) => void (draft.selector[0].value = 'other')), ['spec.selector.app="other"'])
        assert.deepEqual(after(SERVICE, 'Service', (draft) => void (draft.early = true)), ['spec.publishNotReadyAddresses=true'])
        assert.deepEqual(after(SERVICE, 'Service', (draft) => void draft.labels.push({name: 'tier', value: 'b'})), ['metadata.labels.tier="b"'])
        assert.deepEqual(after(SERVICE, 'Service', (draft) => void (draft.annotations = [])), ['metadata.annotations=undefined'])
        assert.deepEqual(after(SERVICE, 'Service', (draft) => void (draft.service.ports[0].port = '81')), ['spec.ports.http.port=81'])
        assert.deepEqual(after(SERVICE, 'Service', (draft) => void (draft.service.type = 'NodePort')), ['spec.type="NodePort"'])
        assert.deepEqual(after(INGRESS, 'Ingress', (draft) => void (draft.other.port = '80')), ['spec.defaultBackend.service.port.name=undefined', 'spec.defaultBackend.service.port.number=80'])
        assert.deepEqual(after(INGRESS, 'Ingress', (draft) => void (draft.other = {service: '', port: ''})), ['spec.defaultBackend=undefined'])
        assert.deepEqual(after(INGRESS, 'Ingress', (draft) => void (draft.ingress.className = '')), ['spec.ingressClassName=undefined'])
    })

    it('is made from what was typed, and nothing else', () => {
        const before: EntryDraft = newEntry()
        const draft: EntryDraft = {...before, service: {...before.service, name: ' api ', ports: portsFor([{port: '8080'}])}, selector: [{name: 'app', value: 'api'}, {name: '', value: ''}]}
        assert.deepEqual(problemsInEntry('Service', draft, before, ['web'], KNOWN), {})
        assert.deepEqual(entryOf('Service', 'shop', draft, before), {apiVersion: 'v1', kind: 'Service', metadata: {name: 'api', namespace: 'shop'}, spec: {selector: {app: 'api'}, type: 'ClusterIP', ports: [{protocol: 'TCP', port: 8080, targetPort: 8080}]}})
        const door: EntryDraft = {...before, ingress: {...before.ingress, name: 'door', rules: []}, other: {service: 'web', port: 'http'}}
        assert.deepEqual(problemsInEntry('Ingress', door, before, [], KNOWN), {})
        assert.deepEqual(entryOf('Ingress', 'shop', door, before), {apiVersion: 'networking.k8s.io/v1', kind: 'Ingress', metadata: {name: 'door', namespace: 'shop'}, spec: {defaultBackend: {service: {name: 'web', port: {name: 'http'}}}}})
    })

    it('says what cannot be sent, but not of what Kubernetes has taken before', () => {
        const none: EntryDraft = newEntry()
        assert.deepEqual(problemsInEntry('Service', none, none, [], KNOWN), {'network|it|name': 'required', 'network|it|port.0': 'required', 'network|selector|all': 'required'})
        assert.deepEqual(problemsInEntry('Ingress', none, none, [], KNOWN), {'network|it|name': 'required', 'network|it|path.0.0': 'required'})
        const named: EntryDraft = {...none, ingress: {...none.ingress, name: 'web', rules: [{host: 'a b', paths: [{path: 'x', type: 'Prefix', service: 'gone', port: '80'}]}]}, other: {service: 'gone', port: '80'}}
        assert.deepEqual(problemsInEntry('Ingress', named, none, ['web'], KNOWN), {'network|it|name': 'twice', 'network|it|host.0': 'host', 'network|it|path.0.0': 'path', 'network|it|other': 'unknownService'})
        const outside: EntryDraft = entryFrom({...SERVICE, spec: {type: 'ExternalName', externalName: 'db.example'}} as KubeObject, 'Service')
        assert.deepEqual(problemsInEntry('Service', outside, outside, [], KNOWN), {})
        const bare: EntryDraft = entryFrom({...SERVICE, spec: {...SERVICE.spec, selector: undefined}} as KubeObject, 'Service')
        assert.deepEqual(problemsInEntry('Service', bare, bare, [], KNOWN), {}, 'one whose endpoints somebody else looks after')
    })

    it('names what it does not show', () => {
        assert.deepEqual(hiddenInEntry(SERVICE, 'Service'), [])
        assert.deepEqual(hiddenInEntry({...SERVICE, spec: {...SERVICE.spec, externalIPs: ['1.2.3.4'], externalTrafficPolicy: 'Local'}} as KubeObject, 'Service'), ['externalIPs', 'externalTrafficPolicy'])
    })
})

describe('An address that is claimed twice', () => {
    const at = (namespace: string, name: string, host: string | undefined, path: string): KubeObject => ({kind: 'Ingress', metadata: {namespace, name}, spec: {rules: [{host, http: {paths: [{path}]}}]}} as KubeObject)

    it('is said with who has it, but not of itself', () => {
        const all: KubeObject[] = [at('a', 'one', 'x.example', '/'), at('a', 'two', 'x.example', '/api'), at('b', 'any', undefined, '/')]
        assert.deepEqual(clashesOf([at('b', 'new', 'x.example', '/')], all), [{address: 'x.example', by: 'a / one'}])
        assert.deepEqual(clashesOf([at('b', 'new', 'x.example', '/api')], all), [{address: 'x.example/api', by: 'a / two'}])
        assert.deepEqual(clashesOf([at('c', 'new', undefined, '/')], all), [{address: '', by: 'b / any'}])
        assert.deepEqual(clashesOf([at('a', 'one', 'x.example', '/'), {kind: 'Service', metadata: {name: 'x'}} as KubeObject], all), [])
    })

    it('is found between routes and Ingresses as well, for each host and path', () => {
        const route = (namespace: string, name: string, hostnames: string[] | undefined, rules: object[]): KubeObject => ({kind: 'HTTPRoute', metadata: {namespace, name}, spec: {parentRefs: [{name: 'web'}], hostnames, rules}} as KubeObject)
        const rule = (more: object = {}, ...paths: string[]): object => ({matches: paths.map((value: string) => ({path: {value}, ...more})), backendRefs: [{name: 'web'}]})
        const all: KubeObject[] = [at('a', 'one', 'x.example', '/'), route('b', 'two', ['x.example', 'y.example'], [rule({}, '/api')]), route('b', 'all', undefined, [{backendRefs: [{name: 'web'}]}])]
        assert.deepEqual(clashesOf([route('c', 'new', ['x.example', 'y.example'], [rule({}, '/', '/api')])], all), [{address: 'x.example', by: 'a / one'}, {address: 'x.example/api', by: 'b / two'}, {address: 'y.example/api', by: 'b / two'}])
        assert.deepEqual(clashesOf([at('a', 'two', undefined, '/')], all), [{address: '', by: 'b / all'}])
        //The Ingress and the route of one application are called the same, and are two all the same
        assert.deepEqual(clashesOf([route('a', 'one', ['x.example'], [rule({}, '/')])], all), [{address: 'x.example', by: 'a / one'}])
        //The other kinds: by the call, by the host that is asked for encrypted, and by the port
        const other = (kind: string, name: string, spec: object): KubeObject => ({kind, metadata: {namespace: 'd', name}, spec: {parentRefs: [{name: 'web', sectionName: 'mqtt'}], rules: [{backendRefs: [{name: 'web'}]}], ...spec}} as KubeObject)
        const calls = (name: string, service: string): KubeObject => other('GRPCRoute', name, {hostnames: ['x.example'], rules: [{matches: [{method: {service}}], backendRefs: [{name: 'web'}]}]})
        assert.deepEqual(clashesOf([calls('new', 'shop.Cart')], [calls('old', 'shop.Cart'), calls('else', 'shop.Order')]), [{address: 'x.example/shop.Cart', by: 'd / old'}])
        assert.deepEqual(clashesOf([other('TLSRoute', 'new', {hostnames: ['db.example']})], [other('TLSRoute', 'old', {hostnames: ['db.example']}), other('TCPRoute', 'port', {})]), [{address: 'db.example/TLS', by: 'd / old'}])
        assert.deepEqual(clashesOf([other('TCPRoute', 'new', {})], [other('TCPRoute', 'old', {}), other('UDPRoute', 'udp', {})]), [{address: 'd/web:mqtt/TCP', by: 'd / old'}])
        //One that only redirects, or is for certain requests, stands beside the other
        assert.deepEqual(clashesOf([route('c', 'new', ['x.example'], [{filters: [{type: 'RequestRedirect'}]}, rule({method: 'POST'}, '/')])], all), [])
    })
})
