import assert from 'node:assert'
import {describe, it} from 'node:test'
import {allowsFrom, gatewayView, isOpen, type KubeObject, type ListenerView} from '../health/index.js'

const is = (type: string, status: string, reason: string = type, message: string = ''): object => ({type, status, reason, message})

const gateway = (conditions: object[] | undefined, listeners?: object[]): KubeObject => ({
    metadata: {name: 'web', namespace: 'traefik'},
    spec: {gatewayClassName: 'traefik', listeners: [
        {name: 'http', port: 8000, protocol: 'HTTP'},
        {name: 'own', port: 8443, protocol: 'HTTPS', hostname: 'own.example.test', tls: {certificateRefs: [{name: 'own', namespace: 'shop'}, {name: 'near'}]}}
    ]},
    ...(conditions ? {status: {conditions, listeners}} : {})
}) as unknown as KubeObject

const FINE: object[] = [is('Accepted', 'True'), is('Programmed', 'True')]

describe('a Gateway', (): void => {
    it('is open once its controller has taken it', (): void => {
        const fine: KubeObject = gateway(FINE, [{name: 'http', attachedRoutes: 3, conditions: [...FINE, is('ResolvedRefs', 'True')]}])
        assert.ok(isOpen(fine))
        const [http, own]: ListenerView[] = gatewayView(fine).listeners
        assert.deepStrictEqual([http.mark, http.routes, http.host], ['ok', 3, undefined])
        //Nothing is said of it yet
        assert.deepStrictEqual([own.state, own.host], ['waiting', 'own.example.test'])
        assert.deepStrictEqual(own.certificates, [{namespace: 'shop', name: 'own'}, {namespace: 'traefik', name: 'near'}])
    })

    it('waits where nobody looks after it, whatever the API has written into a new one', (): void => {
        for (const conditions of [undefined, [], [is('Accepted', 'Unknown', 'Pending', 'Waiting for controller'), is('Programmed', 'Unknown', 'Pending', 'Waiting for controller')]]) {
            const {state, mark}: { state: string, mark: string } = gatewayView(gateway(conditions))
            assert.deepStrictEqual([state, mark], ['waiting', 'warning'])
        }
        assert.ok(!isOpen(gateway(undefined)))
    })

    it('is closed once its controller is gone, though what that wrote is still there', (): void => {
        const fine: KubeObject = gateway(FINE, [{name: 'http', attachedRoutes: 3, conditions: FINE}])
        const classes = [{metadata: {name: 'traefik'}}] as KubeObject[]
        assert.deepStrictEqual([isOpen(fine, classes), isOpen(fine, []), gatewayView(fine, []).state, gatewayView(fine, []).listeners[0].routes], [true, false, 'orphaned', 0])
    })

    it('takes the routes of every namespace, of its own, or of those with certain labels', (): void => {
        const from = (...all: (string | undefined)[]): KubeObject => ({metadata: {name: 'web', namespace: 'traefik'}, spec: {listeners: all.map((one: string | undefined, i: number): object => ({name: String(i), protocol: 'HTTP', ...(one ? {allowedRoutes: {namespaces: {from: one}}} : {})}))}}) as unknown as KubeObject
        assert.deepStrictEqual([from('All'), from(undefined), from('Same'), from('Selector'), from('Same', 'All')].map((one: KubeObject): unknown => allowsFrom(one, 'shop')), [true, false, false, undefined, true])
        assert.strictEqual(allowsFrom(from(undefined), 'traefik'), true)
    })

    it('says what is wrong with a listener, in the words of Traefik', (): void => {
        const stateOf = (...conditions: object[]): unknown[] => {
            const {state, raw}: ListenerView = gatewayView(gateway(FINE, [{name: 'own', conditions}])).listeners[1]
            return [state, raw]
        }
        //As Traefik 3.7 wrote it, 2026-12-17
        assert.deepStrictEqual(stateOf(is('ResolvedRefs', 'False', 'RefNotPermitted', 'Cannot reference CertificateRef shop/own: missing ReferenceGrant'), is('Programmed', 'False', 'Invalid', 'Invalid CertificateRefs')),
            ['certificateForbidden', 'Cannot reference CertificateRef shop/own: missing ReferenceGrant'])
        assert.deepStrictEqual(stateOf(is('ResolvedRefs', 'False', 'InvalidCertificateRef', 'no such Secret')), ['certificateMissing', 'no such Secret'])
        assert.deepStrictEqual(stateOf(is('Conflicted', 'True', 'HostnameConflict', 'twice')), ['conflict', 'twice'])
        assert.deepStrictEqual(stateOf(is('Accepted', 'False', 'PortUnavailable', 'Cannot find entryPoint for Gateway')), ['refused', 'Cannot find entryPoint for Gateway'])
        assert.strictEqual(gatewayView(gateway([is('Accepted', 'False', 'Invalid', 'no')])).state, 'refused')
    })
})
