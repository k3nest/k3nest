import {describe, it} from 'node:test'
import assert from 'node:assert'
import {accepts, CACHED_REGISTRIES, challengeOf, registriesConfiguration, scopeOf, toForget, upstreamOf, wantedOf} from '../lib/imageCache.js'

const DIGEST: string = `sha256:${'ab'.repeat(32)}`

describe('What the nodes may ask the image cache', (): void => {
    it('is a manifest, a blob or the base, of a registry named by containerd', (): void => {
        assert.deepStrictEqual(wantedOf('/v2/'), {kind: 'base'})
        assert.deepStrictEqual(wantedOf('/v2/library/alpine/manifests/3.21?ns=docker.io'), {kind: 'manifest', registry: 'docker.io', repository: 'library/alpine', reference: '3.21'})
        assert.deepStrictEqual(wantedOf(`/v2/pause/blobs/${DIGEST}?ns=registry.k8s.io`), {kind: 'blob', registry: 'registry.k8s.io', repository: 'pause', reference: DIGEST})
        assert.deepStrictEqual(wantedOf(`/v2/a/b-c/d_e/manifests/${DIGEST}?ns=localhost.test:5000`), {kind: 'manifest', registry: 'localhost.test:5000', repository: 'a/b-c/d_e', reference: DIGEST})
    })

    it('is nothing else: no way out of its directory, no other host', (): void => {
        for (const url of [
            '/v2/library/alpine/manifests/3.21', '/v2/../../etc/manifests/x?ns=docker.io', '/v2/a/../b/manifests/x?ns=docker.io', '/v2/a/manifests/..?ns=docker.io',
            '/v2/a/blobs/latest?ns=docker.io', '/v2/a/blobs/sha512:00?ns=docker.io', '/v2/A/manifests/x?ns=docker.io', '/v2/a/manifests/x?ns=localhost',
            '/v2/a/manifests/x?ns=127.0.0.1%2Fadmin', '/v2/a/manifests/x?ns=-docker.io', '/v2/a/tags/list?ns=docker.io', '/v2/_catalog?ns=docker.io', '/other'
        ]) assert.strictEqual(wantedOf(url), undefined, url)
    })

    it('goes to the registries at their own addresses', (): void => {
        assert.strictEqual(upstreamOf('docker.io'), 'https://registry-1.docker.io')
        assert.strictEqual(upstreamOf('ghcr.io'), 'https://ghcr.io')
        assert.deepStrictEqual(CACHED_REGISTRIES, ['docker.io', 'registry.k8s.io', 'ghcr.io', 'quay.io'])
    })
})

describe('How the image cache asks a registry', (): void => {
    it('takes the way to a token from the answer 401, over HTTPS', (): void => {
        assert.deepStrictEqual(challengeOf('Bearer realm="https://auth.docker.io/token",service="registry.docker.io"'), {realm: 'https://auth.docker.io/token', service: 'registry.docker.io'})
        assert.deepStrictEqual(challengeOf('Bearer realm="https://ghcr.io/token",service="ghcr.io",scope="repository:user/image:pull"'), {realm: 'https://ghcr.io/token', service: 'ghcr.io', scope: 'repository:user/image:pull'})
        assert.strictEqual(challengeOf('Bearer realm="http://auth.example/token"'), undefined)
        assert.deepStrictEqual(challengeOf('Bearer realm="http://127.0.0.1:1/token"', false), {realm: 'http://127.0.0.1:1/token'})
        assert.strictEqual(challengeOf('Basic realm="registry"'), undefined)
        assert.strictEqual(challengeOf(null), undefined)
        assert.strictEqual(scopeOf('/v2/library/alpine/manifests/3.21'), 'repository:library/alpine:pull')
        assert.strictEqual(scopeOf('/data/abc'), undefined)
    })

    it('serves a manifest that the client takes', (): void => {
        assert.ok(accepts('application/vnd.oci.image.index.v1+json, application/vnd.docker.distribution.manifest.list.v2+json;q=0.9', 'application/vnd.docker.distribution.manifest.list.v2+json'))
        assert.ok(accepts('*/*', 'anything'))
        assert.ok(!accepts('application/vnd.oci.image.manifest.v1+json', 'application/vnd.oci.image.index.v1+json'))
    })
})

describe('What the image cache keeps', (): void => {
    it('forgets what was used longest ago, until a tenth is free', (): void => {
        const kept = [{key: 'a', size: 400, used: 3}, {key: 'b', size: 400, used: 1}, {key: 'c', size: 400, used: 2}]
        assert.deepStrictEqual(toForget(kept, 1200), [])
        assert.deepStrictEqual(toForget(kept, 1000), ['b'])
        assert.deepStrictEqual(toForget(kept, 700), ['b', 'c'])
        assert.deepStrictEqual(toForget([], 0), [])
    })

    it('is where the nodes ask first, with the registry behind it', (): void => {
        assert.strictEqual(registriesConfiguration(['docker.io', 'quay.io'], 'http://10.89.0.1:5000'), [
            'mirrors:', '  "docker.io":', '    endpoint:', '      - "http://10.89.0.1:5000"', '  "quay.io":', '    endpoint:', '      - "http://10.89.0.1:5000"', ''
        ].join('\n'))
    })
})
