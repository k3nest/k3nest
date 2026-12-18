import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import type {IngressEntry, ServiceEntry, ServicePort} from '../edit/entries.ts'
import {followed, type Leading} from '../edit/follow.ts'
import {emptyRoute, type RouteEntry} from '../edit/routes.ts'

const port = (name: string, number: string): ServicePort => ({name, protocol: 'TCP', port: number, target: '8080', nodePort: ''})

const WEB: ServiceEntry = {key: 's', name: 'web', type: 'ClusterIP', headless: false, sticky: false, ports: [port('http', '80'), port('admin', '9000')]}

const ROUTE: RouteEntry = {...emptyRoute('HTTPRoute', 'traefik/gw'), name: 'r', rules: [{matches: [], backends: ['web:80', 'web:9000', 'other:80', ':80'].map((to: string) => ({service: to.split(':')[0], port: to.split(':')[1], weight: ''}))}]}

const INGRESS: IngressEntry = {key: 'i', name: 'i', className: '', tls: [], rules: [{host: 'a.test', paths: ['web:http', 'web:80', 'other:http', ':9000'].map((to: string) => ({path: '/', type: 'Prefix', service: to.split(':')[0], port: to.split(':')[1]}))}]}

const LEADING: Leading = {routes: [ROUTE], ingresses: [INGRESS]}

const to = ({routes, ingresses}: Leading): string[][] => [routes[0].rules[0].backends.map(({service, port: at}) => `${service}:${at}`), ingresses[0].rules[0].paths.map(({service, port: at}) => `${service}:${at}`)]

const after = (next: Partial<ServiceEntry>, {first = true, elsewhere = [] as string[], from = LEADING, before = WEB} = {}): Leading =>
    followed(from, before, {...before, ...next}, before.name, next.name ?? before.name, first, new Set(elsewhere))

describe('what leads to a Service in the form of a workload', () => {
    it('follows the number of a port, also where it names no Service and the Service is the first one', () => {
        assert.deepEqual(to(after({ports: [port('http', '81'), WEB.ports[1]]})), [['web:81', 'web:9000', 'other:80', ':81'], ['web:http', 'web:81', 'other:http', ':9000']])
        assert.deepEqual(to(after({ports: [port('http', '81'), WEB.ports[1]]}, {first: false})), [['web:81', 'web:9000', 'other:80', ':80'], ['web:http', 'web:81', 'other:http', ':9000']])
    })

    it('follows it while it is typed', () => {
        const typed: Leading = after({ports: [port('http', '8'), WEB.ports[1]]})
        assert.deepEqual(to(after({ports: [port('http', '81'), WEB.ports[1]]}, {from: typed, before: {...WEB, ports: [port('http', '8'), WEB.ports[1]]}}))[0], ['web:81', 'web:9000', 'other:80', ':81'])
    })

    it('follows the name of a port in Ingresses, which name it', () => {
        assert.deepEqual(to(after({ports: [port('web', '80'), WEB.ports[1]]})), [['web:80', 'web:9000', 'other:80', ':80'], ['web:web', 'web:80', 'other:http', ':9000']])
    })

    it('says nothing where a port was added or taken away, and changes nothing that did not lead to it', () => {
        for (const ports of [[WEB.ports[1]], [...WEB.ports, port('more', '81')]]) {
            const found: Leading = after({ports})
            assert.equal(found.routes, LEADING.routes)
            assert.equal(found.ingresses, LEADING.ingresses)
        }
        assert.equal(after({type: 'NodePort'}).routes, LEADING.routes)
    })

    it('follows a new Service that gets another name, unless another one has that name', () => {
        assert.deepEqual(to(after({name: 'shop'})), [['shop:80', 'shop:9000', 'other:80', ':80'], ['shop:http', 'shop:80', 'other:http', ':9000']])
        const kept: Leading = after({name: 'shop'}, {elsewhere: ['web']})
        assert.equal(kept.routes, LEADING.routes)
        assert.deepEqual(to(after({ports: [port('http', '81'), WEB.ports[1]]}, {elsewhere: ['web']}))[0], ['web:80', 'web:9000', 'other:80', ':81'])
    })
})
