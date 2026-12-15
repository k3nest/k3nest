import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {resourcesIn, wrongValues} from '../helm/manifest.ts'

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
