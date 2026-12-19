import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import type {KubeObject, RouteKind} from 'shared/health'
import {emptyRoute, hiddenInRoute, hostsOf, isNear, judgeRoute, newRedirect, newRouteRule, redirectsTo, routeDraft, routeOf, routesTo, type RedirectEntry, type RouteEntry} from '../edit/routes.ts'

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

    it('sends to another address in place of a Service, and back', () => {
        const rulesOf = (object: KubeObject): object[] => object.spec!.rules as object[]
        const said = (entry: RouteEntry): Record<string, string> => {
            const found: Record<string, string> = {}
            judgeRoute(entry, [], new Set(['web', 'api']), (field, problem) => void (found[field] = problem))
            return found
        }
        const apex: RouteEntry = {...emptyRoute('HTTPRoute', 'traefik/web'), name: 'to-www', hosts: 'shop.test', rules: [{...newRouteRule('web', '80'), redirect: {...newRedirect(), host: 'WWW.shop.test '}}]}
        assert.deepEqual(rulesOf(routeOf(apex, 'shop')), [{matches: ALL, filters: [{type: 'RequestRedirect', requestRedirect: {scheme: 'https', hostname: 'www.shop.test', statusCode: 301}}]}])
        assert.deepEqual(said(apex), {})
        const to = (redirect: Partial<RedirectEntry>): Record<string, string> => said({...apex, rules: [{...apex.rules[0], redirect: {...newRedirect(), ...redirect}}]})
        assert.deepEqual([to({}), to({host: '*.shop.test'}), to({host: 'Shop.test'}), to({host: 'a.test', port: '70000'}), to({host: 'a.test', port: '9443'})], [{'to.0': 'required'}, {'to.0': 'host'}, {'to.0': 'loop'}, {'toPort.0': 'port'}, {}])
        //One that is there: only what was changed, and what the form does not know stays
        const path = {type: 'ReplaceFullPath', replaceFullPath: '/new'}, header = {type: 'ResponseHeaderModifier', responseHeaderModifier: {set: [{name: 'a', value: 'b'}]}}
        const moved: KubeObject = read('moved', {hostnames: ['old.test'], rules: [{matches: ALL, filters: [header, {type: 'RequestRedirect', requestRedirect: {hostname: 'new.test', path, statusCode: 308}}]}]})
        const draft: RouteEntry = routeDraft(moved)
        assert.deepEqual([draft.rules[0].redirect!.status, draft.rules[0].redirect!.scheme, routeOf(draft, 'shop'), said(draft)], ['308', '', moved, {}])
        assert.deepEqual(hiddenInRoute(moved), ['rules.filters', 'rules.filters.requestRedirect.path'])
        assert.deepEqual(rulesOf(routeOf({...draft, rules: [{...draft.rules[0], redirect: {...draft.rules[0].redirect!, host: 'newer.test'}}]}, 'shop')), [{matches: ALL, filters: [header, {type: 'RequestRedirect', requestRedirect: {hostname: 'newer.test', path, statusCode: 308}}]}])
        assert.deepEqual(rulesOf(routeOf({...draft, rules: [{...draft.rules[0], redirect: undefined, backends: [{service: 'web', port: '80', weight: ''}]}]}, 'shop')), [{matches: ALL, filters: [header], backendRefs: [{name: 'web', port: 80}]}])
        assert.deepEqual(said({...draft, rules: [{...draft.rules[0], redirect: undefined}]}), {'rule.0': 'required'})
        //A redirect goes with nothing that is for a Service
        const rewriting: KubeObject = read('rewriting', {rules: [{matches: ALL, filters: [{type: 'URLRewrite', urlRewrite: {}}, header], backendRefs: [{name: 'web', port: 80}]}]})
        assert.deepEqual(rulesOf(routeOf({...routeDraft(rewriting), rules: [{...routeDraft(rewriting).rules[0], redirect: {...newRedirect(), host: 'a.test'}}]}, 'shop')), [{matches: ALL, filters: [header, {type: 'RequestRedirect', requestRedirect: {scheme: 'https', hostname: 'a.test', statusCode: 301}}]}])
        assert.deepEqual([redirectsTo(routeOf(apex, 'shop')), redirectsTo(moved), redirectsTo(REDIRECT), redirectsTo(PLAIN)], [['https://www.shop.test'], ['new.test'], [], []])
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
        const entry: RouteEntry = {...emptyRoute('HTTPRoute', 'traefik/web'), name: ' blog ', hosts: 'blog.test', rules: [newRouteRule('blog', '80')]}
        assert.deepEqual(routeOf(entry, 'shop'), {
            apiVersion: 'gateway.networking.k8s.io/v1', kind: 'HTTPRoute', metadata: {name: 'blog', namespace: 'shop'},
            spec: {parentRefs: [{name: 'web', namespace: 'traefik'}], hostnames: ['blog.test'], rules: [{matches: ALL, backendRefs: [{name: 'blog', port: 80}]}]}
        })
    })

    it('says what is wrong, field by field', () => {
        const found = (entry: Partial<RouteEntry>, taken: string[] = []): Record<string, string> => {
            const all: Record<string, string> = {}
            judgeRoute({...emptyRoute('HTTPRoute', 'traefik/web'), name: 'blog', rules: [newRouteRule('web', '80')], ...entry}, taken, new Set(['web']), (field, problem) => void (all[field] = problem))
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
        assert.deepEqual([PLAIN, SPLIT, REDIRECT].map((one: KubeObject) => hiddenInRoute(one)), [[], [], []])
        assert.deepEqual(hiddenInRoute(RICH), ['parentRefs', 'parentRefs.sectionName', 'rules.timeouts', 'rules.matches.method', 'rules.matches.headers'])
    })

    it('knows which Services it leads to', () => {
        assert.deepEqual([routesTo(PLAIN, new Set(['api'])), routesTo(REDIRECT, new Set(['api'])), routesTo(RICH, new Set(['far']))], [true, false, false])
        assert.ok(!isNear({name: 'far', namespace: 'other'}, 'shop') && isNear({name: 'web', namespace: 'shop'}, 'shop') && isNear(undefined, 'shop'))
        assert.deepEqual(hostsOf(' a.test,, b.test '), ['a.test', 'b.test'])
    })
})

describe('a route of another kind in its form', () => {
    const of = (kind: RouteKind, name: string, spec: object): KubeObject => ({...read(name, spec), kind}) as KubeObject
    const call = (method: object): object => ({method: {type: 'Exact', ...method}})
    const CALLS: KubeObject = of('GRPCRoute', 'calls', {hostnames: ['grpc.test'], rules: [{matches: [call({service: 'shop.Cart', method: 'Add'}), {headers: [{name: 'x', value: 'y'}]}], backendRefs: [to('cart')]}, {backendRefs: [to('web')]}]})
    const SECURE: KubeObject = of('TLSRoute', 'secure', {hostnames: ['db.test'], rules: [{name: 'only', backendRefs: [to('db', 90), to('next', 10)]}]})
    const PORT: KubeObject = of('TCPRoute', 'port', {parentRefs: [{name: 'web', namespace: 'traefik', sectionName: 'mqtt'}], rules: [{backendRefs: [to('mqtt')]}]})
    const after = (object: KubeObject, change: (draft: RouteEntry) => Partial<RouteEntry>): Record<string, unknown> => {
        const draft: RouteEntry = routeDraft(object, object.kind as RouteKind)
        return routeOf({...draft, ...change(draft)}, 'shop').spec as Record<string, unknown>
    }
    const spec = (object: KubeObject): Record<string, unknown> => object.spec as Record<string, unknown>

    it('is not changed by opening and saving it', () => {
        for (const object of [CALLS, SECURE, PORT]) assert.deepEqual(routeOf(routeDraft(object, object.kind as RouteKind), 'shop'), object, object.metadata.name)
    })

    it('changes one place at a time', () => {
        const rules = spec(CALLS).rules as { matches: object[] }[]
        const first = (change: object) => after(CALLS, ({rules: all}) => ({rules: all.with(0, {...all[0], matches: all[0].matches.with(0, {...all[0].matches[0], ...change})})})).rules as { matches: object[] }[]
        assert.deepEqual(first({call: {service: 'shop.Order', method: ''}}), [{...rules[0], matches: [call({service: 'shop.Order'}), rules[0].matches[1]]}, rules[1]])
        //A match by a header stays when it is given a call, and without one again Kubernetes must not find an empty one
        const second = (method: string) => (after(CALLS, ({rules: all}) => ({rules: all.with(0, {...all[0], matches: all[0].matches.with(1, {...all[0].matches[1], call: {service: '', method}})})})).rules as { matches: object[] }[])[0].matches[1]
        assert.deepEqual([second('Check'), second(' ')], [{headers: [{name: 'x', value: 'y'}], method: {type: 'Exact', method: 'Check'}}, {headers: [{name: 'x', value: 'y'}]}])
        //The rule without a match is for everything, until it is given one
        assert.deepEqual((after(CALLS, ({rules: all}) => ({rules: all.with(1, {...all[1], matches: [{path: '', type: 'RegularExpression', call: {service: 'shop.*', method: ''}}]})})).rules as object[])[1], {matches: [{method: {type: 'RegularExpression', service: 'shop.*'}}], backendRefs: [to('web')]})
        assert.deepEqual(after(SECURE, () => ({hosts: 'db.test, *.db.test'})), {...spec(SECURE), hostnames: ['db.test', '*.db.test']})
        assert.deepEqual(after(SECURE, ({rules: [rule]}) => ({rules: [{...rule, backends: [rule.backends[0]]}]})), {...spec(SECURE), rules: [{name: 'only', backendRefs: [to('db', 90)]}]})
        assert.deepEqual(after(PORT, () => ({listener: 'amqp'})), {...spec(PORT), parentRefs: [{name: 'web', namespace: 'traefik', sectionName: 'amqp'}]})
        assert.deepEqual(after(PORT, () => ({gateway: 'shop/own', listener: 'one'})).parentRefs, [{name: 'own', sectionName: 'one'}])
    })

    it('is made with what its kind has, and nothing else', () => {
        const made = (kind: RouteKind, more: Partial<RouteEntry>): unknown[] => {
            const object: KubeObject = routeOf({...emptyRoute(kind, 'traefik/web', 'mqtt'), name: 'new', rules: [newRouteRule('web', '80', kind)], ...more}, 'shop')
            return [object.kind, object.spec]
        }
        const near = {parentRefs: [{name: 'web', namespace: 'traefik'}]}, bound = {parentRefs: [{name: 'web', namespace: 'traefik', sectionName: 'mqtt'}]}, rules = [{backendRefs: [{name: 'web', port: 80}]}]
        assert.deepEqual(made('GRPCRoute', {hosts: 'grpc.test'}), ['GRPCRoute', {...near, hostnames: ['grpc.test'], rules}])
        assert.deepEqual(made('TLSRoute', {hosts: 'db.test'}), ['TLSRoute', {...near, hostnames: ['db.test'], rules}])
        //A host typed before another kind was chosen
        assert.deepEqual([made('TCPRoute', {hosts: 'db.test'}), made('UDPRoute', {})], [['TCPRoute', {...bound, rules}], ['UDPRoute', {...bound, rules}]])
    })

    it('says what is wrong with it', () => {
        const found = (kind: RouteKind, entry: Partial<RouteEntry> = {}): Record<string, string> => {
            const all: Record<string, string> = {}
            judgeRoute({...emptyRoute(kind, 'traefik/web'), name: 'new', rules: [newRouteRule('web', '80', kind)], ...entry}, [], new Set(['web']), (field, problem) => void (all[field] = problem))
            return all
        }
        assert.deepEqual([found('GRPCRoute'), found('TLSRoute'), found('TCPRoute'), found('UDPRoute', {listener: 'dns'})], [{}, {hosts: 'required'}, {listener: 'required'}, {}])
        const calls = (...all: [service: string, method: string, type?: string][]): Partial<RouteEntry> => ({rules: [{matches: all.map(([service, method, type = 'Exact']) => ({path: '', type, call: {service, method}})), backends: [{service: 'web', port: '80', weight: ''}]}]})
        assert.deepEqual(found('GRPCRoute', calls(['shop.Cart', 'Add'], ['shop.Cart/Add', ''], ['', 'a.b'], ['shop..*', '', 'RegularExpression'])), {'match.0.1': 'call', 'match.0.2': 'call'})
        assert.deepEqual(found('GRPCRoute', calls(['', ''], ['shop.Cart', ''])), {'match.0.0': 'either'}, 'the one for everything makes the other needless')
        //One by a header alone is not for everything
        const {rules: [rule]} = routeDraft(CALLS, 'GRPCRoute')
        assert.deepEqual(found('GRPCRoute', {rules: [{...rule, matches: [rule.matches[1], {path: '', type: 'Exact', call: {service: 'shop.Cart', method: ''}}], backends: [{service: 'web', port: '80', weight: ''}]}]}), {})
        //One bound by its port alone stays so, until it goes to another Gateway
        const bound: KubeObject = of('TCPRoute', 'bound', {parentRefs: [{name: 'web', namespace: 'traefik', port: 1884}], rules: [{backendRefs: [to('web')]}]})
        assert.deepEqual([found('TCPRoute', routeDraft(bound, 'TCPRoute')), found('TCPRoute', {...routeDraft(bound, 'TCPRoute'), gateway: 'shop/own'}), hiddenInRoute(bound, 'TCPRoute')], [{}, {listener: 'required'}, ['parentRefs.port']])
    })

    it('names what its form does not show', () => {
        assert.deepEqual([hiddenInRoute(CALLS, 'GRPCRoute'), hiddenInRoute(SECURE, 'TLSRoute'), hiddenInRoute(PORT, 'TCPRoute')], [['rules.matches.headers'], ['rules.name'], []])
    })
})
