import {after, before, describe, it} from 'node:test'
import assert from 'node:assert'
import type {Directory, Entry, LDAPServerEngine} from '@lakutata/ldap-engine'
import {spawn} from 'node:child_process'
import {chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {openDirectory, SUFFIX} from './fixtures/AccountsWriter.js'

const WRITER: string = fileURLToPath(new URL('./fixtures/AccountsWriter.js', import.meta.url))

describe('AccountsFile', {timeout: 60000}, (): void => {

    let directory: string

    let file: string

    before((): void => {
        directory = mkdtempSync(path.join(tmpdir(), 'k3n-'))
        file = path.join(directory, 'accounts.ldif')
    })

    after((): void => {
        chmodSync(directory, 0o700)
        rmSync(directory, {recursive: true, force: true})
    })

    const names = async (opened: Directory): Promise<string[]> => (await opened.find(SUFFIX, {scope: 'one'})).map((entry: Entry): string => entry.first('uid')!)

    const add = (opened: Directory, uid: string): Promise<unknown> => opened.createUser(SUFFIX, {uid: uid, cn: 'x', sn: 'x'})

    it('loses nothing it has confirmed when it is killed while it writes', async (): Promise<void> => {
        const confirmed: Set<string> = new Set()
        for (let round: number = 0; round < 12; round++) {
            const child = spawn(process.execPath, [WRITER, file, `r${round}`], {stdio: ['ignore', 'pipe', 'inherit']})
            let output: string = ''
            child.stdout.on('data', (data: Buffer): void => void (output += data.toString()))
            while (!output) await sleep(5)
            await sleep(Math.random() * 60)
            child.kill('SIGKILL')
            await new Promise((resolve): unknown => child.on('close', resolve))
            output.split('\n').slice(0, -1).forEach((name: string): unknown => confirmed.add(name))
            const opened = await openDirectory(file)
            const found: Set<string> = new Set(await names(opened.directory))
            for (const name of confirmed) assert.ok(found.has(name), `${name} is missing after round ${round}`)
            await opened.server.close()
        }
        assert.ok(confirmed.size > 12, `${confirmed.size} users`)
    })

    it('is read by nobody else', (): void => {
        assert.strictEqual(statSync(file).mode & 0o777, 0o600)
        assert.strictEqual(statSync(`${file}.bak`).mode & 0o777, 0o600)
    })

    it('takes a change back that cannot be written', async (): Promise<void> => {
        const {directory: opened, server}: { directory: Directory, server: LDAPServerEngine } = await openDirectory(file)
        const [before, content] = [await names(opened), readFileSync(file, 'utf8')]
        chmodSync(directory, 0o500)
        await assert.rejects(add(opened, 'lost'), /cannot be written/)
        assert.deepStrictEqual(await names(opened), before)
        assert.strictEqual(readFileSync(file, 'utf8'), content)
        chmodSync(directory, 0o700)
        await add(opened, 'kept')
        assert.strictEqual((await names(opened)).length, before.length + 1)
        await server.close()
    })

    it('refuses a damaged file and leaves it alone', async (): Promise<void> => {
        const content: string = readFileSync(file, 'utf8')
        const copy: string = readFileSync(`${file}.bak`, 'utf8')
        for (const damaged of [content.slice(0, -50), content.replace('cn: x', 'cn: y'), '', 'something else', content.split('\n').slice(1).join('\n')]) {
            writeFileSync(file, damaged)
            await assert.rejects(openDirectory(file), /is damaged/)
            assert.strictEqual(readFileSync(file, 'utf8'), damaged)
            assert.strictEqual(readFileSync(`${file}.bak`, 'utf8'), copy, 'the copy is the last one that could be read')
        }
        writeFileSync(file, content)
        await (await openDirectory(file)).server.close()
    })
})
