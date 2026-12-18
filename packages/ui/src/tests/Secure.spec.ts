import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import type {KubeObject} from 'shared/health'
import {entryFrom, ingressDraft, ingressOf, newEntry, type IngressEntry} from '../edit/entries.ts'
import {draftFrom, stepsOf, type Bundle, type Draft, type SaveStep} from '../edit/model.ts'
import {emptyRoute, newRouteRule, routeDraft, type RouteEntry} from '../edit/routes.ts'
import {entrySteps, ingressRedirectingOf, redirectingOf, type Gate, type Ways} from '../edit/secure.ts'
import {FIXTURES} from './workloads.ts'

/**
 * As k3nest makes it for Traefik, with a host added on the page of the Gateways
 */
const GATEWAY: KubeObject = {
    apiVersion: 'gateway.networking.k8s.io/v1', kind: 'Gateway', metadata: {name: 'k3nest-gateway', namespace: 'traefik'},
    spec: {gatewayClassName: 'traefik', listeners: [
        {name: 'http', port: 8000, protocol: 'HTTP'},
        {name: 'https-shop.test', port: 8443, protocol: 'HTTPS', hostname: 'shop.test'},
        {name: 'https-all-shop.test', port: 8443, protocol: 'HTTPS', hostname: '*.shop.test'}
    ]}
} as unknown as KubeObject

/**
 * Traefik inside and as it is reached
 */
const DOORS = [{name: 'web', inner: 8000, outer: 880}, {name: 'websecure', inner: 8443, outer: 9443}]

const GATES: Gate[] = [{gateway: GATEWAY, doors: DOORS}]

const read = (name: string, spec: object, annotations?: Record<string, string>): KubeObject => ({
    apiVersion: 'gateway.networking.k8s.io/v1', kind: 'HTTPRoute', metadata: {name, namespace: 'shop', uid: `uid-${name}`, ...annotations ? {annotations} : {}},
    spec: {parentRefs: [{group: 'gateway.networking.k8s.io', kind: 'Gateway', name: 'k3nest-gateway', namespace: 'traefik'}], ...spec}
}) as unknown as KubeObject

const RULES: object[] = [{matches: [{path: {type: 'PathPrefix', value: '/'}}], backendRefs: [{group: '', kind: 'Service', name: 'web', port: 80, weight: 1}]}]

/**
 * A route that is sent on to HTTPS, and the one beside it
 */
const SENT: KubeObject = read('sent', {parentRefs: [{group: 'gateway.networking.k8s.io', kind: 'Gateway', name: 'k3nest-gateway', namespace: 'traefik', port: 8443}], hostnames: ['shop.test'], rules: RULES})
const BESIDE: KubeObject = read('sent-redirect', {
    parentRefs: [{group: 'gateway.networking.k8s.io', kind: 'Gateway', name: 'k3nest-gateway', namespace: 'traefik', port: 8000}], hostnames: ['shop.test'],
    rules: [{matches: [{path: {type: 'PathPrefix', value: '/'}}], filters: [{type: 'RequestRedirect', requestRedirect: {scheme: 'https', port: 9443, statusCode: 302}}]}]
}, {'k3nest.dev/redirects': 'sent'})

const ways: Ways = {gates: GATES}

const routeOnPage = (entry: RouteEntry): SaveStep[] => entrySteps('HTTPRoute', 'shop', {...newEntry(entry), route: entry}, newEntry(entry), ways)

const opened = (object: KubeObject, partner?: KubeObject, change: (draft: RouteEntry) => Partial<RouteEntry> = () => ({})): SaveStep[] => {
    const before = entryFrom(object, 'HTTPRoute', partner)
    return entrySteps('HTTPRoute', 'shop', {...before, route: {...before.route, ...change(before.route)}}, before, ways)
}

const said = (steps: SaveStep[]): string[] => steps.map((step: SaveStep) => `${step.what} ${step.name}`)

describe('a route sent on to HTTPS', () => {
    const fresh = (hosts: string, more: Partial<RouteEntry> = {}): RouteEntry => ({...emptyRoute('HTTPRoute', 'traefik/k3nest-gateway'), name: 'web', hosts, rules: [newRouteRule('web', '80')], ...more})

    it('is so when it is new and the Gateway has HTTPS for all its hosts, with a route beside it on the port for HTTP', () => {
        const steps: SaveStep[] = routeOnPage(fresh('shop.test, a.shop.test'))
        assert.deepEqual(said(steps), ['create web', 'create web-redirect'])
        const [route, beside] = steps as Extract<SaveStep, { what: 'create' }>[]
        assert.deepEqual(route.object.spec?.parentRefs, [{name: 'k3nest-gateway', namespace: 'traefik', port: 8443}])
        //It belongs to the other one, whose uid is known once that is made
        assert.equal(beside.owner, 'web')
        assert.deepEqual(beside.object.metadata.annotations, {'k3nest.dev/redirects': 'web'})
        assert.deepEqual(beside.object.spec, {
            parentRefs: [{name: 'k3nest-gateway', namespace: 'traefik', port: 8000}], hostnames: ['shop.test', 'a.shop.test'],
            rules: [{matches: [{path: {type: 'PathPrefix', value: '/'}}], filters: [{type: 'RequestRedirect', requestRedirect: {scheme: 'https', port: 9443, statusCode: 302}}]}]
        })
    })

    it('is not where a host has no certificate, nor where somebody does not want it, nor for gRPC', () => {
        for (const [entry, can] of [[fresh('shop.test, other.test'), false], [fresh('shop.test', {redirect: false}), true], [{...fresh('shop.test'), kind: 'GRPCRoute'}, false]] as const) {
            const steps: SaveStep[] = entrySteps(entry.kind, 'shop', {...newEntry(entry), route: entry}, newEntry(entry), ways)
            assert.deepEqual(said(steps), ['create web'])
            assert.equal((steps[0] as Extract<SaveStep, { what: 'create' }>).object.spec?.parentRefs[0].port, undefined)
            assert.equal(redirectingOf(entry, GATES)?.can, can)
        }
    })

    it('says nothing of the port where a browser takes it by itself', () => {
        const beside = routeOnPage(fresh('shop.test')).find(({name}) => name === 'web-redirect') as Extract<SaveStep, { what: 'create' }>
        assert.equal(beside.object.spec?.rules[0].filters[0].requestRedirect.port, 9443)
        const usual = entrySteps('HTTPRoute', 'shop', {...newEntry(), route: fresh('shop.test')}, newEntry(), {gates: [{gateway: GATEWAY, doors: [{name: 'websecure', inner: 8443, outer: 443}]}]})
        assert.deepEqual((usual[1] as Extract<SaveStep, { what: 'create' }>).object.spec?.rules[0].filters[0].requestRedirect, {scheme: 'https', statusCode: 302})
    })

    it('changes nothing when it is opened and saved, sent on or not', () => {
        assert.deepEqual(opened(SENT, BESIDE), [])
        assert.equal(routeDraft(SENT, 'HTTPRoute', BESIDE).redirect, undefined)
        //One that had HTTPS before stays as it was
        assert.deepEqual(opened(read('both', {hostnames: ['shop.test'], rules: RULES})), [])
        assert.equal(redirectingOf(routeDraft(read('both', {hostnames: ['shop.test'], rules: RULES})), GATES)?.on, false)
        assert.deepEqual(opened(read('plain', {hostnames: ['other.test'], rules: RULES})), [])
    })

    it('is so for one that is there as it gets HTTPS: the route beside it comes first, so that nothing goes unanswered', () => {
        assert.deepEqual(said(opened(read('plain', {hostnames: ['other.test'], rules: RULES}), undefined, () => ({hosts: 'shop.test'}))), ['create plain-redirect', 'change plain'])
        assert.deepEqual(said(opened(read('both', {hostnames: ['shop.test'], rules: RULES}), undefined, () => ({redirect: true}))), ['create both-redirect', 'change both'])
    })

    it('is not any more as it is switched off: answered over HTTP as well, then the route beside it goes', () => {
        const steps: SaveStep[] = opened(SENT, BESIDE, () => ({redirect: false}))
        assert.deepEqual(said(steps), ['change sent', 'remove sent-redirect'])
        assert.deepEqual((steps[0] as Extract<SaveStep, { what: 'change' }>).to.spec?.parentRefs, [{group: 'gateway.networking.k8s.io', kind: 'Gateway', name: 'k3nest-gateway', namespace: 'traefik'}])
        //A host without a certificate ends it as well
        assert.deepEqual(said(opened(SENT, BESIDE, () => ({hosts: 'shop.test, other.test'}))), ['change sent', 'remove sent-redirect'])
    })

    it('takes along what changed of the hosts and the paths, and leaves the rest of the route beside it', () => {
        const kept: KubeObject = {...BESIDE, spec: {...BESIDE.spec, rules: [{...BESIDE.spec!.rules[0], timeouts: {request: '5s'}}]}}
        const hosts = opened(SENT, kept, () => ({hosts: 'shop.test, www.shop.test'}))
        assert.deepEqual(said(hosts), ['change sent', 'change sent-redirect'])
        const beside = hosts[1] as Extract<SaveStep, { what: 'change' }>
        assert.deepEqual(beside.to.spec, {...kept.spec, hostnames: ['shop.test', 'www.shop.test']})
        const paths = opened(SENT, BESIDE, ({rules}) => ({rules: [{...rules[0], matches: [{path: '/shop', type: 'PathPrefix'}]}]}))
        assert.deepEqual((paths[1] as Extract<SaveStep, { what: 'change' }>).to.spec?.rules[0].matches, [{path: {type: 'PathPrefix', value: '/shop'}}])
    })

    it('is left alone where the Gateway is not known', () => {
        assert.deepEqual(said(entrySteps('HTTPRoute', 'shop', {...newEntry(), route: fresh('shop.test')}, newEntry(), {})), ['create web'])
        const before = entryFrom(SENT, 'HTTPRoute', BESIDE)
        assert.deepEqual(entrySteps('HTTPRoute', 'shop', {...before, route: {...before.route, redirect: false}}, before, {}), [])
    })

    it('goes with its route when that is taken out of a workload, first', () => {
        const route: KubeObject = {...SENT, spec: {...SENT.spec, rules: [{...RULES[0] as object, backendRefs: [{group: '', kind: 'Service', name: 'web', port: 80}]}]}}
        const service: KubeObject = {apiVersion: 'v1', kind: 'Service', metadata: {name: 'web', namespace: 'shop'}, spec: {selector: {app: 'web'}, ports: [{port: 80}]}} as KubeObject
        const bundle: Bundle = {workload: FIXTURES.plain, services: [service], ingresses: [], routes: [route, BESIDE]}
        const before: Draft = draftFrom(bundle, 'Deployment')
        assert.equal(before.routes.length, 1, 'the one beside it is not one of its own')
        assert.deepEqual(stepsOf(bundle, 'Deployment', before, before, ways), [])
        assert.deepEqual(said(stepsOf(bundle, 'Deployment', {...before, routes: []}, before, ways)), ['remove sent-redirect', 'remove sent'])
    })
})

const ingress = (spec: object, annotations?: Record<string, string>): KubeObject => ({
    apiVersion: 'networking.k8s.io/v1', kind: 'Ingress', metadata: {name: 'web', namespace: 'shop', uid: 'uid-web', ...annotations ? {annotations} : {}},
    spec: {ingressClassName: 'traefik', ...spec}
}) as unknown as KubeObject

const rule = (host?: string): object => ({...host === undefined ? {} : {host}, http: {paths: [{path: '/', pathType: 'Prefix', backend: {service: {name: 'web', port: {number: 80}}}}]}})

describe('the certificates of an Ingress', () => {
    const round = (object: KubeObject, change: (draft: IngressEntry) => Partial<IngressEntry> = () => ({})): object[] | undefined => {
        const draft: IngressEntry = ingressDraft(object)
        return ingressOf({...draft, ...change(draft)}, 'shop').spec?.tls
    }

    it('stand with the hosts of the rules, and as they were', () => {
        const object: KubeObject = ingress({rules: [rule('a.test'), rule('b.test'), rule('c.test'), rule()], tls: [{hosts: ['b.test', 'a.test'], secretName: 'ab'}, {hosts: ['*.test'], secretName: 'all'}, {secretName: 'none'}]})
        const draft: IngressEntry = ingressDraft(object)
        assert.deepEqual(draft.rules.map(({host, secret}) => [host, secret]), [['a.test', 'ab'], ['b.test', 'ab'], ['c.test', undefined], ['', 'none']])
        assert.deepEqual(draft.tls.map(({hosts, secret}) => [hosts, secret]), [['*.test', 'all']])
        assert.deepEqual(round(object), object.spec?.tls)
    })

    it('change only for the host whose certificate changes', () => {
        const object: KubeObject = ingress({rules: [rule('a.test'), rule('b.test'), rule('c.test')], tls: [{hosts: ['a.test', 'b.test'], secretName: 'ab'}]})
        const put = (r: number, secret: string | undefined) => ({rules}: IngressEntry) => ({rules: rules.with(r, {...rules[r], secret})})
        assert.deepEqual(round(object, put(2, 'ab')), [{hosts: ['a.test', 'b.test', 'c.test'], secretName: 'ab'}])
        assert.deepEqual(round(object, put(2, 'c')), [{hosts: ['a.test', 'b.test'], secretName: 'ab'}, {hosts: ['c.test'], secretName: 'c'}])
        assert.deepEqual(round(object, put(1, undefined)), [{hosts: ['a.test'], secretName: 'ab'}])
        assert.equal(round(object, (draft) => ({rules: draft.rules.map(({secret, ...one}) => (void secret, one))})), undefined)
        //Another host keeps its certificate
        assert.deepEqual(round(object, ({rules}) => ({rules: rules.with(0, {...rules[0], host: 'z.test'})})), [{hosts: ['b.test', 'z.test'], secretName: 'ab'}])
    })
})

describe('an Ingress sent on to HTTPS', () => {
    const TRAEFIK: KubeObject = {metadata: {name: 'traefik', annotations: {'ingressclass.kubernetes.io/is-default-class': 'true'}}, spec: {controller: 'traefik.io/ingress-controller'}} as KubeObject
    const NGINX: KubeObject = {metadata: {name: 'nginx'}, spec: {controller: 'k8s.io/ingress-nginx'}} as KubeObject
    const there: Ways = {classes: [TRAEFIK, NGINX], redirector: {namespace: 'traefik', there: true, may: false, port: 9443}}
    const steps = (object: KubeObject | undefined, change: (draft: IngressEntry) => Partial<IngressEntry>, given: Ways = there): SaveStep[] => {
        const before = object ? entryFrom(object, 'Ingress') : newEntry()
        return entrySteps('Ingress', 'shop', {...before, ingress: {...before.ingress, ...change(before.ingress)}}, before, given)
    }
    const annotations = (all: SaveStep[]): Record<string, string> | undefined => {
        const last = all.at(-1)!
        return (last.what === 'change' ? last.to : last.what === 'create' ? last.object : undefined)?.metadata.annotations
    }
    const fresh = (draft: IngressEntry): Partial<IngressEntry> => ({name: 'web', rules: [{host: 'a.test', paths: [{path: '/', type: 'Prefix', service: 'web', port: '80'}], secret: 'a'}]})

    it('is so when it is new and all hosts have HTTPS, by the Middleware of Traefik in its namespace', () => {
        assert.deepEqual(annotations(steps(undefined, fresh)), {'traefik.ingress.kubernetes.io/router.middlewares': 'traefik-k3nest-redirect@kubernetescrd'})
        assert.equal(annotations(steps(undefined, (draft) => ({...fresh(draft), redirect: false}))), undefined)
        //Traefik and ingress-nginx would send a host without a certificate on as well
        const half = (draft: IngressEntry): Partial<IngressEntry> => ({...fresh(draft), rules: [...fresh(draft).rules!, {host: 'b.test', paths: []}]})
        assert.equal(annotations(steps(undefined, half)), undefined)
        assert.equal(ingressRedirectingOf({...newEntry().ingress, ...half(newEntry().ingress)}, there).why, 'hosts')
    })

    it('makes the Middleware first where it is missing and may be made, and is refused where not', () => {
        const missing = (may: boolean): Ways => ({...there, redirector: {...there.redirector!, there: false, may}})
        const made = steps(undefined, fresh, missing(true))
        assert.deepEqual(said(made), ['create k3nest-redirect', 'create web'])
        assert.deepEqual((made[0] as Extract<SaveStep, { what: 'create' }>).object.spec, {redirectRegex: {regex: '^http://(\\[[^\\]]+\\]|[^:/]+)(:[0-9]+)?(.*)$', replacement: 'https://${1}:9443${3}', permanent: false}})
        assert.equal((made[0] as Extract<SaveStep, { what: 'create' }>).object.metadata.namespace, 'traefik')
        assert.deepEqual(said(steps(undefined, fresh, missing(false))), ['create web'])
        assert.equal(annotations(steps(undefined, fresh, missing(false))), undefined)
    })

    it('touches no other Middleware, and changes nothing when it is opened and saved', () => {
        const other: string = 'shop-limit@kubernetescrd'
        const object: KubeObject = ingress({rules: [rule('a.test')], tls: [{hosts: ['a.test'], secretName: 'a'}]}, {'traefik.ingress.kubernetes.io/router.middlewares': other})
        assert.deepEqual(steps(object, () => ({})), [])
        assert.equal(ingressRedirectingOf(ingressDraft(object), there).on, false, 'one that had HTTPS stays as it was')
        const on = annotations(steps(object, () => ({redirect: true})))
        assert.deepEqual(on, {'traefik.ingress.kubernetes.io/router.middlewares': `${other},traefik-k3nest-redirect@kubernetescrd`})
        const sent: KubeObject = {...object, metadata: {...object.metadata, annotations: on}}
        assert.deepEqual(steps(sent, () => ({})), [])
        assert.equal(ingressRedirectingOf(ingressDraft(sent), there).on, true)
        assert.deepEqual(annotations(steps(sent, () => ({redirect: false}))), {'traefik.ingress.kubernetes.io/router.middlewares': other})
        //It gets HTTPS for the first time: it is sent on
        const plain: KubeObject = ingress({rules: [rule('a.test')]})
        assert.deepEqual(annotations(steps(plain, ({rules}) => ({rules: [{...rules[0], secret: 'a'}]}))), {'traefik.ingress.kubernetes.io/router.middlewares': 'traefik-k3nest-redirect@kubernetescrd'})
    })

    it('with ingress-nginx is said only where it is not wanted: it does it by itself', () => {
        const nginx = (draft: IngressEntry): Partial<IngressEntry> => ({...fresh(draft), className: 'nginx'})
        assert.equal(annotations(steps(undefined, nginx)), undefined)
        assert.deepEqual(annotations(steps(undefined, (draft) => ({...nginx(draft), redirect: false}))), {'nginx.ingress.kubernetes.io/ssl-redirect': 'false'})
        const object: KubeObject = {...ingress({rules: [rule('a.test')], tls: [{hosts: ['a.test'], secretName: 'a'}]}), spec: {ingressClassName: 'nginx', rules: [rule('a.test')], tls: [{hosts: ['a.test'], secretName: 'a'}]}}
        assert.equal(ingressRedirectingOf(ingressDraft(object), there).on, true)
        assert.deepEqual(steps(object, () => ({})), [])
    })

    it('cannot be with another controller', () => {
        assert.equal(ingressRedirectingOf({...newEntry().ingress, ...fresh(newEntry().ingress), className: 'other'}, there).why, 'controller')
        assert.equal(annotations(steps(undefined, (draft) => ({...fresh(draft), className: 'other'}))), undefined)
    })
})
