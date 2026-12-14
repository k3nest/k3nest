import {afterEach, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {ClusterSpec} from '../components/ClusterSpec.js'
import {Secrets} from '../components/Secrets.js'

describe('Secrets', (): void => {
    let directory: string
    const containers: Container[] = []

    /**
     * The component as each start of the container makes it
     */
    async function open(): Promise<Secrets> {
        const container: Container = new Container()
        containers.push(container)
        await container.registerNamed('log', Logger, {level: 'silent'})
        await container.registerNamed('spec', ClusterSpec, {storage: directory})
        return container.set(Secrets)
    }

    const file = (name: string): string => `${directory}/cluster/${name}`

    beforeEach((): void => void (directory = mkdtempSync(path.join(tmpdir(), 'k3n-'))))

    afterEach(async (): Promise<void> => {
        for (const container of containers.splice(0)) await container.destroy()
        rmSync(directory, {recursive: true})
    })

    it('makes two tokens and a key once, for root only', async (): Promise<void> => {
        const secrets: Secrets = await open()
        await secrets.ensure(false)
        const {server, agent} = await secrets.tokens()
        assert.match(server, /^[0-9a-f]{48}$/)
        assert.notStrictEqual(server, agent)
        for (const name of ['token', 'agent-token', 'ssh/id_ed25519']) assert.strictEqual(statSync(file(name)).mode & 0o777, 0o600)
        const again: Secrets = await open()
        await again.ensure(true)
        assert.deepStrictEqual(await again.tokens(), {server: server, agent: agent})
    })

    it('never makes the secrets of a cluster that exists again', async (): Promise<void> => {
        await (await open()).ensure(false)
        rmSync(file('agent-token'))
        const secrets: Secrets = await open()
        await secrets.ensure(true)
        assert.ok(!existsSync(file('agent-token')))
        await assert.rejects(secrets.tokens())
        rmSync(file('ssh/id_ed25519'))
        await assert.rejects((await open()).ensure(true), {errno: 'E_SETUP', message: /id_ed25519 is missing/})
    })

    it('takes the tokens out of a text, from the start on', async (): Promise<void> => {
        await (await open()).ensure(false)
        const secrets: Secrets = await open()
        await secrets.ensure(true)
        const token: string = readFileSync(file('token'), 'utf8')
        assert.strictEqual(secrets.redact(`a ${token} b ${readFileSync(file('agent-token'), 'utf8')}`), 'a *** b ***')
        //An empty file is no token
        writeFileSync(file('token'), '')
        const damaged: Secrets = await open()
        await damaged.ensure(true)
        assert.strictEqual(damaged.redact('text'), 'text')
    })
})
