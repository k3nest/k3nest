import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import type {KubeObject} from 'shared/health'
import {hiddenInRoute, hostsOf, isNear, judgeRoute, newRouteRule, routeDraft, routeOf, routesTo, type RouteEntry} from '../edit/routes.ts'

const read = (name: string, spec: object): KubeObject => ({apiVersion: 'gateway.networking.k8s.io/v1', kind: 'HTTPRoute', metadata: {name, namespace: 'shop', uid: name}, spec: {parentRefs: [{group: 'gateway.networking.k8s.io', kind: 'Gateway', name: 'web', namespace: 'traefik'}], ...spec}}) as unknown as KubeObject

const to = (name: string, weight: number = 1): object => ({group: '', kind: 'Service', name, port: 80, weight})

const ALL: object[] = [{path: {type: 'PathPrefix', value: '/'}}]

/**
 * As the API gives them, with what it fills in
 */
const PLAIN: KubeObject = read('plain', {hostnames: ['shop.test', 'www.shop.test'], rules: [{matches: [{path: {type: 'PathPrefix', value: '/api'}}], backendRefs: [to('api')]}, {matches: ALL, backendRefs: [to('web')]}]})
const SPLIT: KubeObject = read('split', {hostnames: ['split.test'], rules: [{matches: ALL, backendRefs: [to('web', 90), to('next', 10)]}]})
const REDIRECT: KubeObject = read('redirect', {hostnames: ['old.test'], rules: [{matches: ALL, filters: [{type: 'RequestRedirect', requestRedirect: {scheme: 'https', statusCode: 301}}]}]})
const RICH: KubeObject = read('rich', {
    parentRefs: [{name: 'web', namespace: 'traefik', sectionName: 'https'}, {name: 'inner', namespace: 'traefik'}],
    rules: [{matches: [{path: {type: 'Exact', value: '/a'}, method: 'GET', headers: [{name: 'x', value: 'y'}]}, {headers: [{name: 'z', value: '1'}]}], timeouts: {request: '10s'}, backendRefs: [to('web'), {...to('far'), namespace: 'other'}]}, {backendRefs: [to('web')]}]
})

describe('an HTTPRoute in its form', () => {
    it('is not changed by opening and saving it, whatever is in it', () => {
        for (const object of [PLAIN, SPLIT, REDIRECT, RICH, read('bare', {rules: undefined})]) assert.deepEqual(routeOf(routeDraft(object), 'shop'), object, object.metadata.name)
    })

    it('changes one place at a time', () => {
        const after = (object: KubeObject, change: (draft: RouteEntry) => Partial<RouteEntry>): Record<string, unknown> => {
            const draft: RouteEntry = routeDraft(object)
            return routeOf({...draft, ...change(draft)}, 'shop').spec as Record<string, unknown>
        }
        const spec = (object: KubeObject): Record<string, unknown> => object.spec as Record<string, unknown>
        assert.deepEqual(after(PLAIN, () => ({hosts: 'a.test，B.test c.test'})), {...spec(PLAIN), hostnames: ['a.test', 'b.test', 'c.test']})
        assert.equal('hostnames' in after(PLAIN, () => ({hosts: ' '})), false, 'every host')
        //A weight the API has filled in is not taken away
        assert.deepEqual(after(PLAIN, ({rules}) => ({rules: rules.with(1, {...rules[1], backends: [{...rules[1].backends[0], port: '8080'}]})})), {...spec(PLAIN), rules: [(spec(PLAIN).rules as object[])[0], {matches: ALL, backendRefs: [{group: '', kind: 'Service', name: 'web', port: 8080, weight: 1}]}]})
        assert.deepEqual(after(SPLIT, ({rules}) => ({rules: [{...rules[0], backends: [rules[0].backends[0], {...rules[0].backends[1], weight: '50'}]}]})), {...spec(SPLIT), rules: [{matches: ALL, backendRefs: [to('web', 90), to('next', 50)]}]})
        //What the form does not know stays
        const rich = after(RICH, ({rules}) => ({rules: rules.with(0, {...rules[0], matches: rules[0].matches.with(0, {...rules[0].matches[0], path: '/b'})})}))
        assert.deepEqual((rich.rules as { matches: object[], timeouts: object }[])[0].matches, [{path: {type: 'Exact', value: '/b'}, method: 'GET', headers: [{name: 'x', value: 'y'}]}, {headers: [{name: 'z', value: '1'}]}])
        assert.deepEqual([(rich.rules as { timeouts: object }[])[0].timeouts, (rich.rules as object[])[1]], [{request: '10s'}, {backendRefs: [to('web')]}])
    })

    it('goes to another Gateway without the listener of the one before, and leaves the others', () => {
        const spec = routeOf({...routeDraft(RICH), gateway: 'shop/own'}, 'shop').spec as { parentRefs: object[] }
        assert.deepEqual(spec.parentRefs, [{name: 'own'}, {name: 'inner', namespace: 'traefik'}])
    })

    it('keeps a match apart from another one of the same path, and what is not for a Gateway', () => {
        const get = {path: {type: 'PathPrefix', value: '/'}, method: 'GET'}, post = {path: {type: 'PathPrefix', value: '/'}, method: 'POST'}
        const both: KubeObject = read('both', {rules: [{matches: [get, post], backendRefs: [to('web')]}]})
        const draft: RouteEntry = routeDraft(both)
        const next = routeOf({...draft, rules: [{...draft.rules[0], matches: [draft.rules[0].matches[1], {path: '/', type: 'PathPrefix'}]}]}, 'shop').spec as { rules: { matches: object[] }[] }
        assert.deepEqual(next.rules[0].matches, [post, {path: {type: 'PathPrefix', value: '/'}}])
        const mesh: KubeObject = read('mesh', {parentRefs: [{group: '', kind: 'Service', name: 'web'}], rules: [{backendRefs: [to('web')]}]})
        assert.equal(routeDraft(mesh).gateway, '')
        assert.deepEqual(routeOf(routeDraft(mesh), 'shop'), mesh)
        assert.deepEqual((routeOf({...routeDraft(mesh), gateway: 'traefik/web'}, 'shop').spec as { parentRefs: object[] }).parentRefs, [{name: 'web', namespace: 'traefik'}, {group: '', kind: 'Service', name: 'web'}])
    })

    it('makes a new one with only what was said', () => {
        const entry: RouteEntry = {key: 'a', name: ' blog ', gateway: 'traefik/web', hosts: 'blog.test', rules: [newRouteRule('blog', '80')]}
        assert.deepEqual(routeOf(entry, 'shop'), {
            apiVersion: 'gateway.networking.k8s.io/v1', kind: 'HTTPRoute', metadata: {name: 'blog', namespace: 'shop'},
            spec: {parentRefs: [{name: 'web', namespace: 'traefik'}], hostnames: ['blog.test'], rules: [{matches: ALL, backendRefs: [{name: 'blog', port: 80}]}]}
        })
    })

    it('says what is wrong, field by field', () => {
        const found = (entry: Partial<RouteEntry>, taken: string[] = []): Record<string, string> => {
            const all: Record<string, string> = {}
            judgeRoute({key: 'a', name: 'blog', gateway: 'traefik/web', hosts: '', rules: [newRouteRule('web', '80')], ...entry}, taken, new Set(['web']), (field, problem) => void (all[field] = problem))
            return all
        }
        assert.deepEqual(found({}), {})
        assert.deepEqual(found({name: 'Blog', gateway: '', hosts: 'a.test, http://b', rules: []}), {name: 'name', gateway: 'required', hosts: 'host', rules: 'required'})
        assert.deepEqual(found({}, ['blog']), {name: 'twice'})
        assert.deepEqual(found({rules: [{matches: [{path: 'api', type: 'PathPrefix'}, {path: 'a.*', type: 'RegularExpression'}], backends: [{service: 'gone', port: '80', weight: ''}, {service: 'web', port: 'http', weight: ''}, {service: 'web', port: '80', weight: 'x'}]}]}),
            {'match.0.0': 'path', 'back.0.0': 'unknownService', 'port.0.1': 'port', 'weight.0.2': 'number'})
        assert.deepEqual(found({rules: [{matches: [], backends: []}]}), {'rule.0': 'required'})
        for (const object of [REDIRECT, RICH]) assert.deepEqual(found(routeDraft(object)), {}, object.metadata.name)
    })

    it('names what it does not show', () => {
        assert.deepEqual([PLAIN, SPLIT, REDIRECT].map(hiddenInRoute), [[], [], ['rules.filters']])
        assert.deepEqual(hiddenInRoute(RICH), ['parentRefs', 'parentRefs.sectionName', 'rules.timeouts', 'rules.matches.method', 'rules.matches.headers'])
    })

    it('knows which Services it leads to', () => {
        assert.deepEqual([routesTo(PLAIN, new Set(['api'])), routesTo(REDIRECT, new Set(['api'])), routesTo(RICH, new Set(['far']))], [true, false, false])
        assert.ok(!isNear({name: 'far', namespace: 'other'}, 'shop') && isNear({name: 'web', namespace: 'shop'}, 'shop') && isNear(undefined, 'shop'))
        assert.deepEqual(hostsOf(' a.test,, b.test '), ['a.test', 'b.test'])
    })
})
