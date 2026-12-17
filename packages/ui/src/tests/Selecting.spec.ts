import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {testOf} from '../demo/selector.ts'
import {cellText, andField, labelsInOrder, shortOf, withLabel} from '../lists/terms.ts'

describe('the selectors of a list', () => {
    it('take one more label, each once', () => {
        assert.equal(withLabel(undefined, 'app', 'web'), 'app=web')
        assert.equal(withLabel('tier!=db', 'app', 'web'), 'tier!=db,app=web')
        assert.equal(withLabel('app=web, tier in (a,b)', 'app', 'web'), 'app=web, tier in (a,b)')
        assert.equal(withLabel('app in (web,api)', 'app', 'web'), 'app in (web,api),app=web')
        assert.equal(withLabel('', 'node-role.kubernetes.io/control-plane', ''), 'node-role.kubernetes.io/control-plane=')
    })

    it('never take the place of what a list asks for by itself', () => {
        assert.deepEqual(andField('type!=helm.sh/release.v1', 'metadata.name=a'), {fieldSelector: 'type!=helm.sh/release.v1,metadata.name=a'})
        assert.deepEqual([andField('type=Warning', undefined), andField(undefined, undefined), andField(undefined, '')], [{fieldSelector: 'type=Warning'}, {}, {}])
    })

    it('are short without the domain of a key, and never without saying so', () => {
        assert.deepEqual([shortOf('app', 'web'), shortOf('app.kubernetes.io/part-of', 'shop'), shortOf('node-role.kubernetes.io/control-plane', '')], ['app=web', '…/part-of=shop', '…/control-plane'])
    })

    it('show what Kubernetes wrote by itself last', () => {
        assert.deepEqual(labelsInOrder({'pod-template-hash': '1', app: 'web', 'controller-revision-hash': '2', tier: 'front'}).map(([key]) => key), ['app', 'tier', 'pod-template-hash', 'controller-revision-hash'])
        assert.deepEqual(labelsInOrder(undefined), [])
    })

    it('mean in the demonstration what they mean to kubectl', () => {
        const fits = (selector: string): string => [{app: 'web', tier: 'front'}, {app: 'db'}, {tier: 'back'}].map((labels) => Number(testOf(selector)!(labels as Record<string, string>))).join('')
        for (const [selector, which] of [['', '111'], ['app=web', '100'], ['app==web', '100'], ['app!=web', '011'], ['app', '110'], ['!app', '001'], ['app in (web, db)', '110'], ['app notin (web,db)', '001'], ['app in (web,db),tier=front', '100'], ['tier!=back,app', '110']]) assert.equal(fits(selector), which, selector)
        for (const selector of ['app=', 'app in (web']) assert.equal(selector === 'app=' ? typeof testOf(selector) : testOf(selector), selector === 'app=' ? 'function' : undefined, selector)
        for (const selector of ['=web', 'app=we b', 'app>1', '((']) assert.equal(testOf(selector), undefined, selector)
    })
})

describe('a cell of a list', () => {
    it('is a text, also where the API gives a list', () => {
        assert.deepEqual(['a', 5, null, undefined, '["a.test","b.test"]', '[]', '[1,2]', '[{"a":1}]', '[not json]'].map(cellText), ['a', '5', '', '', 'a.test, b.test', '', '1, 2', '[{"a":1}]', '[not json]'])
    })
})
