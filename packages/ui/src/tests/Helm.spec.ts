import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {resourcesIn, wrongValues} from '../helm/manifest.ts'
import {installHref} from '../helm/model.ts'

describe('what Helm would install', () => {
    it('is read from the manifests, as far as they can be read', () => {
        const manifest: string = ['---', '# Source: a/templates/b.yaml', 'apiVersion: v1', 'kind: Service', 'metadata:', '  name: web', '---', '', '---', 'apiVersion: apps/v1', 'kind: Deployment', 'metadata: {name: web, namespace: other}', '---', 'apiVersion: v1', 'kind: Service', 'metadata: {name: api}'].join('\n')
        assert.deepEqual(resourcesIn(manifest), [{apiVersion: 'apps/v1', kind: 'Deployment', name: 'web', namespace: 'other'}, {apiVersion: 'v1', kind: 'Service', name: 'api'}, {apiVersion: 'v1', kind: 'Service', name: 'web'}])
        assert.deepEqual(resourcesIn(''), [])
    })

    it('takes as values only names with values', () => {
        for (const text of ['', '  \n', '# only a comment', 'a: 1\nb:\n  c: [1]', '{}']) assert.equal(wrongValues(text), undefined, text)
        assert.equal(wrongValues('- a'), 'kind')
        assert.equal(wrongValues('text'), 'kind')
        assert.equal(wrongValues('a: 1\n---\nb: 2'), 'several')
        assert.ok(wrongValues('a: [1')!.length > 0)
    })
})

describe('the address of the form for a new release', () => {
    it('may say where it goes, and which chart follows', () => {
        assert.equal(installHref(), '/helm/install/')
        assert.equal(installHref('k3s/traefik'), '/helm/install/?chart=k3s%2Ftraefik')
        const href: string = installHref('k3s/traefik-crd', {namespace: 'traefik', then: 'k3s/traefik'})
        const query: URLSearchParams = new URL(href, 'http://here').searchParams
        assert.deepEqual([query.get('chart'), query.get('ns'), query.get('then'), query.get('release')], ['k3s/traefik-crd', 'traefik', 'k3s/traefik', null])
        assert.equal(new URL(installHref('longhorn/longhorn', {values: 'a: 1\nb: [x]\n'}), 'http://here').searchParams.get('values'), 'a: 1\nb: [x]\n')
    })
})
