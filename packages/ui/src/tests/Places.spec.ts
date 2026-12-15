import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import type {NamespaceSummary} from 'shared/health'
import {usualOf} from '../lib/usual.ts'

describe('The namespace one begins in', () => {
    const one = (name: string, total: number, system: boolean = false): NamespaceSummary => ({name, total, system} as NamespaceSummary)

    it('is one in which people run something, never one of the system while there is another', () => {
        assert.equal(usualOf([one('default', 0), one('shop', 3), one('kube-system', 9, true)]), 'shop')
        assert.equal(usualOf([one('a', 0), one('default', 0), one('kube-system', 9, true)]), 'default')
        assert.equal(usualOf([one('a', 0), one('kube-system', 9, true)]), 'a')
        assert.equal(usualOf([one('kube-system', 9, true)]), 'kube-system')
        assert.equal(usualOf([]), undefined)
    })
})
