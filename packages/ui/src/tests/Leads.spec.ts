import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import type {KubeObject, RouteKind} from 'shared/health'
import {leadsOf, textOf, type Lead, type Target} from '../network/lead.ts'

const gateway = {
    metadata: {name: 'web', namespace: 'traefik'}, spec: {listeners: [
        {name: 'http', port: 8000, protocol: 'HTTP', allowedRoutes: {namespaces: {from: 'All'}}},
        {name: 'wild', port: 8443, protocol: 'HTTPS', hostname: '*.shop.test', allowedRoutes: {namespaces: {from: 'All'}}},
        {name: 'own', port: 8443, protocol: 'HTTPS', hostname: 'own.test'},
        {name: 'db', port: 8443, protocol: 'TLS', hostname: 'db.test', allowedRoutes: {namespaces: {from: 'All'}}}
    ]}
} as unknown as KubeObject

const route = (name: string, hostnames: string[] | undefined, backends: object[], more: object = {}, kind: RouteKind = 'HTTPRoute', namespace: string = 'shop'): KubeObject =>
    ({kind, metadata: {name, namespace}, spec: {parentRefs: [{name: 'web', namespace: 'traefik', ...more}], hostnames, rules: [{backendRefs: backends}]}}) as unknown as KubeObject

const service = (name: string, selector: object | undefined, namespace: string = 'shop'): KubeObject => ({metadata: {name, namespace}, spec: {selector}}) as unknown as KubeObject

const workload = (kind: string, name: string, labels: object, namespace: string = 'shop'): KubeObject => ({kind, metadata: {name, namespace}, spec: {template: {metadata: {labels}}}}) as unknown as KubeObject

const SERVICES: KubeObject[] = [service('web', {app: 'web'}), service('db', {cluster: 'pg'}), service('web', {app: 'web'}, 'other')]
const WORKLOADS: KubeObject[] = [workload('Deployment', 'web', {app: 'web', tier: 'front'}), workload('Deployment', 'web-next', {app: 'web'}), workload('StatefulSet', 'else', {app: 'else'}), workload('Deployment', 'web', {app: 'web'}, 'other')]

const through = (listener: string, routes: KubeObject[], host?: string, services: KubeObject[] | undefined = SERVICES): string[] => leadsOf(gateway, {name: listener, host}, routes, services, WORKLOADS)
    .map(({route: {metadata}, hosts, targets}: Lead) => `${metadata.name} [${hosts.join()}] ${targets.map((one: Target) => `${one.what === 'workload' ? one.kind : one.what} ${one.name}`).join()}`)

describe('the way from a host of a Gateway to the workloads', () => {
    const shop: KubeObject = route('shop', ['a.shop.test'], [{name: 'web', port: 80}])

    it('goes through each route that uses it, and the Services behind', () => {
        assert.deepEqual(through('wild', [shop, route('all', undefined, [{name: 'web'}]), route('else', ['a.else.test'], [{name: 'web'}])], '*.shop.test'), ['all [] Deployment web,Deployment web-next', 'shop [a.shop.test] Deployment web,Deployment web-next'])
        assert.deepEqual(through('http', [shop]), ['shop [a.shop.test] Deployment web,Deployment web-next'], 'and through the one without encryption as well')
    })

    it('is only said of the routes the listener takes', () => {
        const here: KubeObject = route('here', ['own.test'], [{name: 'web'}], {}, 'HTTPRoute', 'traefik')
        assert.deepEqual(through('own', [route('there', ['own.test'], [{name: 'web'}]), here], 'own.test').map((line: string) => line.split(' ')[0]), ['here'], 'of its own namespace')
        assert.deepEqual([through('wild', [route('bound', ['a.shop.test'], [], {sectionName: 'http'})]), through('http', [route('bound', ['a.shop.test'], [], {sectionName: 'http'})])], [[], ['bound [a.shop.test] ']])
        assert.deepEqual([through('db', [shop, route('db', ['db.test'], [{name: 'db'}], {}, 'TLSRoute')], 'db.test'), through('wild', [route('db', ['a.shop.test'], [], {}, 'TLSRoute')])], [['db [] service db'], []])
        assert.deepEqual(through('http', [route('mesh', undefined, [], {kind: 'Service'}), route('other', undefined, [], {name: 'another'})]), [])
    })

    it('says where it ends otherwise', () => {
        assert.deepEqual(through('http', [route('lost', undefined, [{name: 'gone'}, {name: 'web', namespace: 'other'}, {group: 'traefik.io', kind: 'TraefikService', name: 'mixed'}])]), ['lost [] missing gone,Deployment web,other mixed'])
        //Not known yet is not missing
        assert.deepEqual(leadsOf(gateway, {name: 'http'}, [shop], undefined, []).map(({targets}: Lead) => targets), [[]])
        assert.equal(textOf(leadsOf(gateway, {name: 'http'}, [shop], SERVICES, WORKLOADS)[0]), 'shop/shop a.shop.test web web-next')
    })
})
