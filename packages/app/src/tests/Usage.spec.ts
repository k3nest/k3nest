import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {UsageRing} from '../lib/usage.js'

const M = 60_000

describe('the history of the usage', (): void => {
    it('has one time line for all, with nothing where one was not measured', (): void => {
        const ring: UsageRing = new UsageRing(10 * M)
        ring.add(1 * M, new Map([['shop/a', {cpu: 0.1, memory: 100}]]))
        ring.add(2 * M, new Map([['shop/a', {cpu: 0.2, memory: 200}], ['shop/b', {cpu: 0.3, memory: 300}]]))
        ring.add(3 * M, new Map([['shop/b', {cpu: 0.4, memory: 400}], ['other/c', {cpu: 1, memory: 1}]]))
        const all = ring.history(30_000, (name: string): boolean => name.startsWith('shop/'))
        assert.deepEqual(all, {every: 30_000, at: [M, 2 * M, 3 * M], series: {'shop/a': {cpu: [0.1, 0.2, null], memory: [100, 200, null]}, 'shop/b': {cpu: [null, 0.3, 0.4], memory: [null, 300, 400]}}})
    })

    it('gives what came after a time, and forgets what is older than it keeps, and who is gone', (): void => {
        const ring: UsageRing = new UsageRing(3 * M)
        ring.add(1 * M, new Map([['shop/gone', {cpu: 1, memory: 1}]]))
        for (const at of [2, 3, 4, 5]) ring.add(at * M, new Map([['shop/a', {cpu: at, memory: at}]]))
        assert.deepEqual(ring.history(1, (): boolean => true), {every: 1, at: [3 * M, 4 * M, 5 * M], series: {'shop/a': {cpu: [3, 4, 5], memory: [3, 4, 5]}}})
        assert.deepEqual(ring.history(1, (): boolean => true, 4 * M), {every: 1, at: [5 * M], series: {'shop/a': {cpu: [5], memory: [5]}}})
        assert.deepEqual(ring.history(1, (): boolean => true, 5 * M), {every: 1, at: [], series: {}})
    })
})
