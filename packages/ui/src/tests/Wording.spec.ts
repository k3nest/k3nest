import {describe, it} from 'node:test'
import assert from 'node:assert/strict'
import {globSync, readFileSync} from 'node:fs'
import path from 'node:path'
import {CODES_EN, CODES_ZH} from '../i18n/codes.ts'
import {en} from '../i18n/en.ts'
import {zh} from '../i18n/zh.ts'

const SOURCES: string = path.join(import.meta.dirname, '..')
const read = (file: string): string => readFileSync(path.join(SOURCES, file), 'utf8')

/**
 * Turns of speech that do not belong in a product, and promises of what is not built
 */
const SPOKEN: readonly string[] = ['还没', '没看懂', '没有看懂', '以后', '将来', '再说', '看一下', '过会儿', '照旧', '东西', '搞', '弄', '太多', '太忙', '好了', '卡住', '你', '咱', '吧', '哦', '啦', '防不了', '填好', '这台']

/**
 * Names that were used beside the ones the rest of the pages have
 */
const OTHER_NAMES: Readonly<Record<string, string>> = {'告警': '警告', '凭证': '凭据', '失联': '无响应', '无须': '无需', '负载均衡类型': 'LoadBalancer 类型', '迁移容器组': '驱逐容器组', '建立快照': '创建快照', '污点容忍': '容忍度', '控制面': '控制平面', '主节点': '控制平面节点'}

const TEXTS: readonly string[] = ['i18n/zh.ts', 'i18n/codes.ts', 'i18n/nodeReasons.ts', 'i18n/reasons.ts']

describe('The Chinese words', () => {
    for (const file of TEXTS) it(`are written, not spoken: ${file}`, () => {
        const found: string[] = read(file).split('\n').flatMap((line: string, i: number) => SPOKEN.filter((word: string) => line.includes(word)).map((word: string) => `${i + 1}: ${word}`))
        assert.deepEqual(found, [])
    })

    for (const file of TEXTS) it(`name one thing in one way: ${file}`, () => {
        const found: string[] = read(file).split('\n').flatMap((line: string, i: number) => Object.entries(OTHER_NAMES).filter(([wrong]: [string, string]) => line.includes(wrong)).map(([wrong, right]: [string, string]) => `${i + 1}: ${wrong}, elsewhere ${right}`))
        assert.deepEqual(found, [])
    })

    for (const file of TEXTS) it(`end with a full stop where they have one inside: ${file}`, () => {
        const texts: string[] = [...read(file).matchAll(/'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\\n]|\\.)*)`/g)].map((found: RegExpMatchArray) => found[1] ?? found[2])
        //What follows a colon or stands in a placeholder at the end brings its own
        assert.deepEqual(texts.filter((text: string) => text.includes('。') && !/[。：}]$/.test(text)), [])
    })
})

describe('The name of the product', () => {
    it('is K3Nest, but for what is typed or looked for as it stands', () => {
        //The command, the service account and the names of what is made in a cluster
        const written: RegExp = /k3nest (admin|node|operations?|status)\b|k3nest-gateway|k3nest:/g
        const found: string[] = [...TEXTS, 'i18n/en.ts'].flatMap((file: string) => read(file).split('\n').flatMap((line: string, i: number) => /^\s*(\*|\/\*|\/\/|import)/.test(line) || !line.replace(written, '').includes('k3nest') ? [] : [`${file}:${i + 1}`]))
        assert.deepEqual(found, [])
    })
})

describe('The pages that anybody can open', () => {
    it('say nothing of how K3Nest is deployed', () => {
        for (const [language, {sign, enter}] of Object.entries({zh, en})) {
            const texts: string = JSON.stringify([sign, enter], (_: string, value: unknown) => typeof value === 'function' ? value('') as string : value)
            assert.doesNotMatch(texts, /docker|container|容器|k3nest admin|主机/i, language)
        }
        //What goes wrong there is shown as well
        const codes: readonly (keyof typeof CODES_ZH)[] = ['E_CREDENTIALS', 'E_NO_ACCESS', 'E_TOO_MANY_ATTEMPTS', 'E_LINK', 'E_DIRECTORY', 'E_DIRECTORY_PASSWORD', 'E_ACCOUNTS', 'E_INTERNAL']
        const format: never = new Proxy({}, {get: () => () => ''}) as never
        for (const words of [CODES_ZH, CODES_EN]) for (const code of codes) assert.doesNotMatch(words[code]({seconds: 5, number: 'a1'}, format), /docker|container|容器|k3nest admin|主机/i, code)
    })
})

describe('The lists that one chooses from', () => {
    it('have either a selection or an action', () => {
        //With a selection React Aria gives it the click, and onAction is never called: nothing would happen
        const wrong: string[] = globSync('**/*.tsx', {cwd: SOURCES}).filter((file: string) => (read(file).match(/<(ListBox|GridList)\b[\s\S]*?>\n/g) ?? []).some((tag: string) => /selectionMode=/.test(tag) && /onAction=/.test(tag)))
        assert.deepEqual(wrong, [])
    })
})

describe('The controls', () => {
    it('are those of parts, never those a browser draws itself: they would look different on every system', () => {
        const native: RegExp = /<(select|option|datalist|textarea|details|summary|progress|meter|dialog|input)\b[^>]*/g
        //A password manager looks for the name of the account in a field that nobody sees
        const wrong: string[] = globSync('**/*.tsx', {cwd: SOURCES}).flatMap((file: string) => (read(file).match(native) ?? []).filter((tag: string) => !/^<input\b.*\bhidden\b/.test(tag)).map((tag: string) => `${file}: ${tag.slice(0, 60)}`))
        assert.deepEqual(wrong, [])
    })
})
