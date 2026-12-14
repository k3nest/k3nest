import {describe, it} from 'node:test'
import assert from 'node:assert/strict'
import {globSync, readFileSync} from 'node:fs'
import path from 'node:path'

const SOURCES: string = path.join(import.meta.dirname, '..')
const read = (file: string): string => readFileSync(path.join(SOURCES, file), 'utf8')

/**
 * Turns of speech that do not belong in a product, and promises of what is not built
 */
const SPOKEN: readonly string[] = ['还没', '没看懂', '没有看懂', '以后', '将来', '再说', '看一下', '过会儿', '照旧', '东西', '搞', '弄', '太多', '太忙', '好了', '卡住', '你', '咱', '吧', '哦', '啦']

describe('The Chinese words', () => {
    for (const file of ['i18n/zh.ts', 'i18n/codes.ts', 'i18n/nodeReasons.ts', 'i18n/reasons.ts']) it(`are written, not spoken: ${file}`, () => {
        const found: string[] = read(file).split('\n').flatMap((line: string, i: number) => SPOKEN.filter((word: string) => line.includes(word)).map((word: string) => `${i + 1}: ${word}`))
        assert.deepEqual(found, [])
    })
})

describe('The lists that one chooses from', () => {
    it('have either a selection or an action', () => {
        //With a selection React Aria gives it the click, and onAction is never called: nothing would happen
        const wrong: string[] = globSync('**/*.tsx', {cwd: SOURCES}).filter((file: string) => (read(file).match(/<(ListBox|GridList)\b[\s\S]*?>\n/g) ?? []).some((tag: string) => /selectionMode=/.test(tag) && /onAction=/.test(tag)))
        assert.deepEqual(wrong, [])
    })
})
