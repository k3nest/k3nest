import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {joined, sumOf, type UsageHistory} from '../usage/index.js'

describe('a history of the usage in the pages', (): void => {
    it('adds the pods of a workload up, where any of them was measured', (): void => {
        const history: UsageHistory = {every: 1, at: [1, 2, 3], series: {a: {cpu: [1, null, 2], memory: [10, null, 20]}, b: {cpu: [null, null, 3], memory: [null, null, 30]}}}
        assert.deepEqual(sumOf(history, ['a', 'b', 'gone']), {cpu: [1, null, 5], memory: [10, null, 50]})
    })

    it('takes what came after it, and keeps no more than it may', (): void => {
        const before: UsageHistory = {every: 1, at: [1, 2], series: {a: {cpu: [1, 2], memory: [1, 2]}}}
        const after: UsageHistory = {every: 1, at: [2, 3, 4], series: {a: {cpu: [2, 3, 4], memory: [2, 3, 4]}, b: {cpu: [null, 30, 40], memory: [null, 30, 40]}}}
        assert.deepEqual(joined(before, after, 10), {every: 1, at: [1, 2, 3, 4], series: {a: {cpu: [1, 2, 3, 4], memory: [1, 2, 3, 4]}, b: {cpu: [null, null, 30, 40], memory: [null, null, 30, 40]}}})
        assert.deepEqual(joined(before, after, 2).at, [2, 3, 4])
        assert.equal(joined(before, {every: 1, at: [2], series: {}}, 10), before)
        assert.equal(joined(undefined, after, 10), after)
    })
})
