import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {FORMATS} from '../i18n/format.ts'
import {share} from '../lib/share.ts'

describe('share', () => {
    it('keeps what is equal, and only that', () => {
        const before = {list: [{a: 1}, {a: 2}], same: {b: [1, 2]}}
        const after = share(before, {list: [{a: 1}, {a: 3}], same: {b: [1, 2]}})
        assert.notEqual(after, before)
        assert.equal(after.same, before.same)
        assert.equal(after.list[0], before.list[0])
        assert.deepEqual(after.list[1], {a: 3})
    })

    it('gives the same object when nothing changed', () => {
        const before = {a: [1, {b: undefined}]}
        assert.equal(share(before, {a: [1, {b: undefined}]}), before)
    })

    it('sees what is gone, and what is undefined now', () => {
        assert.deepEqual(share([1, 2, 3], [1, 2]), [1, 2])
        const before: Record<string, number> = {a: 1, b: 2}
        assert.deepEqual(share(before, {a: 1}), {a: 1})
        assert.notEqual(share({} as object, {a: undefined}), before)
    })
})

describe('formats', () => {
    it('tells how long in both languages', () => {
        assert.equal(FORMATS.zh.span(6 * 60_000), '6 分钟')
        assert.equal(FORMATS.en.span(26 * 3_600_000), '26 h')
        assert.equal(FORMATS.en.exact(134_000), '2 min 14 s')
        assert.equal(FORMATS.zh.ago(1000), '刚刚')
        //The clock of the browser may be behind the one of the cluster
        assert.equal(FORMATS.en.span(-5000), '0 s')
    })

    it('tells sizes as Kubernetes does', () => {
        assert.equal(FORMATS.en.bytes(3.1 * 2 ** 30), '3.1 GiB')
        assert.equal(FORMATS.en.bytes(512 * 2 ** 20), '512 MiB')
        assert.equal(FORMATS.zh.cores(1.24), '1.2 核')
        //Little is not nothing
        assert.equal(FORMATS.en.cores(.02), '<0.1 cores')
        assert.equal(FORMATS.en.cores(0), '0 cores')
    })
})
