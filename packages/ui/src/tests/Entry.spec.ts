import {describe, it} from 'node:test'
import assert from 'node:assert'
import {hrefOf} from '../lib/entry.ts'

describe('The links to the applications', () => {
    const shop = {host: 'shop.nas.lan', path: '/', tls: false}

    it('say the port where it is not the usual one, as that is the one of k3nest', () => {
        const ports = {http: 8080, https: 8443}
        assert.strictEqual(hrefOf(shop, ports), 'http://shop.nas.lan:8080/')
        assert.strictEqual(hrefOf({...shop, tls: true, path: '/cart'}, ports), 'https://shop.nas.lan:8443/cart')
    })

    it('say none where the applications have the usual ones', () => {
        assert.strictEqual(hrefOf(shop), 'http://shop.nas.lan/')
        assert.strictEqual(hrefOf({...shop, tls: true}, {http: 8080, https: 443}), 'https://shop.nas.lan/')
    })
})
