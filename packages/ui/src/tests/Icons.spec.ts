import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {fileURLToPath} from 'node:url'
import {describe, it} from 'node:test'
import {icons} from 'lucide-react'
import {COMMON, findIcons, nameOfIcon, PARTS} from '../icons/names.ts'

const names: string[] = Object.keys(icons).map(nameOfIcon)
const official: ReadonlySet<string> = new Set([...readFileSync(fileURLToPath(import.meta.resolve('lucide-react/dist/esm/dynamicIconImports.mjs')), 'utf8').matchAll(/\/icons\/([a-z0-9-]+)\.mjs/g)].map(([, name]) => name))

describe('the icons to choose from', () => {
    it('have the names of the library, each once', () => {
        assert.ok(names.length > 2000, String(names.length))
        assert.equal(new Set(names).size, names.length)
        assert.deepEqual(names.filter((name: string) => !official.has(name)), [])
        //What the shared package takes for a name
        assert.deepEqual(names.filter((name: string) => !/^[a-z][a-z0-9-]{0,63}$/.test(name)), [])
    })

    it('are all there that come first or stand for another word', () => {
        const known: ReadonlySet<string> = new Set(names)
        assert.deepEqual(COMMON.filter((name: string) => !known.has(name)), [])
        assert.equal(new Set(COMMON).size, COMMON.length)
        assert.deepEqual(PARTS.filter((part: string) => !known.has(part)), [])
    })

    it('are found in Chinese and in English, the nearest first', () => {
        const first = (text: string): string | undefined => findIcons(text, names)[0]
        assert.equal(findIcons('  ', names), names)
        assert.deepEqual(['database', 'Redis', 'gateway'].map(first), ['database', 'database-zap', 'door-open'])
        for (const [text, name] of [['数据库', 'database'], ['数据', 'database'], ['支付服务', 'credit-card'], ['监控', 'activity'], ['购物', 'shopping-cart'], ['消息队列', 'rabbit'], ['money', 'banknote'], ['cart', 'shopping-cart']]) assert.ok(findIcons(text, names).includes(name), text)
        assert.ok(findIcons('cloud upload', names).every((name: string) => name.includes('cloud')))
        assert.deepEqual(findIcons('没有这样的东西吧', names), [])
    })
})
