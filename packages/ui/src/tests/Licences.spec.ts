import {describe, it} from 'node:test'
import assert from 'node:assert/strict'
import {existsSync, readFileSync} from 'node:fs'
import path from 'node:path'

const ROOT: string = path.join(import.meta.dirname, '../../../..')
const TEXTS: string = path.join(ROOT, 'packages/ui/public/licence-texts')

interface Entry {
    name: string
    version: string
    licence: string
    file: string
}

describe('The licences', () => {
    const {main, packages} = JSON.parse(readFileSync(path.join(TEXTS, 'index.json'), 'utf8')) as { main: string[], packages: Entry[] }
    const lock = JSON.parse(readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8')).packages as Record<string, { version: string, dev?: boolean, link?: boolean, dependencies?: Record<string, string>, devDependencies?: Record<string, string> }>
    const listed: ReadonlySet<string> = new Set(packages.map(({name, version}: Entry) => `${name}@${version}`))

    it('name everything that runs in the container', () => {
        const missing: string[] = Object.entries(lock).filter(([key, {dev, link}]) => key.includes('node_modules/') && !dev && !link && existsSync(path.join(ROOT, key)))
            .map(([key, {version}]) => `${key.slice(key.lastIndexOf('node_modules/') + 13)}@${version}`).filter((each: string) => !listed.has(each))
        assert.deepEqual(missing, [])
    })

    it('name what the packages ask for themselves, the framework first', () => {
        const names: ReadonlySet<string> = new Set(packages.map(({name}: Entry) => name))
        const wanted: string[] = ['app', 'cli'].flatMap((one: string) => Object.keys(lock[`packages/${one}`].dependencies ?? {})).concat(Object.keys(lock['packages/ui'].devDependencies ?? {})).filter((name: string) => name !== 'shared' && !name.startsWith('@types/'))
        assert.deepEqual(wanted.filter((name: string) => !names.has(name)), [])
        assert.equal(main[0], 'lakutata')
    })

    it('have the text of each', () => {
        assert.deepEqual(packages.filter(({licence, file}: Entry) => !licence || readFileSync(path.join(TEXTS, file), 'utf8').length < 40).map(({name}: Entry) => name), [])
        const {file} = packages.find(({name}: Entry) => name === 'lakutata')!
        assert.match(readFileSync(path.join(TEXTS, file), 'utf8'), /MIT License[\s\S]*Lakutata/)
    })
})
