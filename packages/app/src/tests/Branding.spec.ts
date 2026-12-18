import {Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import assert from 'node:assert'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {after, before, describe, it} from 'node:test'
import {LOGO_LENGTH} from 'shared/brand'
import {Branding, isPicture} from '../components/Branding.js'
import type {Browser} from './fixtures/Browser.js'
import {SupervisorProcess} from './fixtures/SupervisorProcess.js'

const url = (type: string, content: string | Buffer): string => `data:image/${type};base64,${Buffer.from(content).toString('base64')}`

const PNG: string = url('png', Buffer.from('89504e470d0a1a0a0000000d', 'hex'))

const SVG: string = url('svg+xml', '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"/>')

describe('The name and the mark', {timeout: 60000}, (): void => {
    const directory: string = mkdtempSync(path.join(tmpdir(), 'k3n-'))

    after((): void => rmSync(directory, {recursive: true}))

    it('are a picture that can be drawn, and nothing else', (): void => {
        assert.deepStrictEqual([PNG, SVG].map(isPicture), [true, true])
        const refused: string[] = [
            '', 'https://elsewhere.example/a.png', url('png', 'GIF89a'), url('svg+xml', 'hello'), url('gif', 'GIF89a'), url('svg+xml', '<html></html>'),
            'data:text/html;base64,PHN2Zz4=', 'data:image/svg+xml,<svg/>', `${PNG}" onerror="alert(1)`, url('png', Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(LOGO_LENGTH)]))
        ]
        for (const logo of refused) assert.strictEqual(isPicture(logo), false, logo.slice(0, 60))
    })

    it('stay over a restart, and those of k3nest take their place when they cannot be read', async (): Promise<void> => {
        const file: string = path.join(directory, 'ui/brand.json')
        const open = async (): Promise<Branding> => {
            const container: Container = new Container()
            await container.registerNamed('log', Logger, {level: 'silent'})
            return container.set(Branding, {file: file})
        }
        const branding: Branding = await open()
        assert.deepStrictEqual(branding.brand, {name: 'K3Nest'})
        await branding.set({name: ' 我的集群 ', logo: SVG})
        assert.deepStrictEqual((await open()).brand, {name: '我的集群', logo: SVG})
        await assert.rejects(branding.set({name: 'a', logo: 'data:text/html;base64,PHN2Zz4='}), {errno: 'E_LOGO'})
        assert.strictEqual(JSON.parse(readFileSync(file, 'utf8')).name, '我的集群')
        writeFileSync(file, '{"name')
        assert.deepStrictEqual((await open()).brand, {name: 'K3Nest'})
    })

    describe('at the door', (): void => {
        let ui: SupervisorProcess
        let alice: Browser

        before(async (): Promise<void> => {
            ui = await SupervisorProcess.start()
            alice = await ui.administrator()
        })

        after(async (): Promise<void> => ui.stop())

        it('are seen by everybody, and changed by administrators only', async (): Promise<void> => {
            const change = (browser: Browser, body: object): Promise<number> => browser.send('/api/brand', {method: 'PUT', body: body}).then(({status}): number => status)
            assert.deepStrictEqual((await ui.browser().send('/api/brand')).body.data, {name: 'K3Nest'})
            assert.strictEqual(await change(ui.browser(), {name: 'mallory'}), 401)
            assert.strictEqual(await change(await ui.person('olga', 'operator'), {name: 'olga'}), 403)
            for (const body of [{}, {name: ''}, {name: '   '}, {name: 'x'.repeat(31)}, {name: 'a\nb'}, {name: 'a', logo: 'x'}]) assert.strictEqual(await change(alice, body), 400, JSON.stringify(body))
            //As large as one can be
            const large: string = url('png', Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(LOGO_LENGTH / 4 * 3 - 60)]))
            assert.ok(large.length <= LOGO_LENGTH && large.length > LOGO_LENGTH - 100)
            assert.strictEqual(await change(alice, {name: '研发集群', logo: large}), 200)
            assert.deepStrictEqual((await ui.browser().send('/api/brand')).body.data, {name: '研发集群', logo: large})
            assert.strictEqual(await change(alice, {name: 'K3Nest'}), 200)
            assert.deepStrictEqual((await ui.browser().send('/api/brand')).body.data, {name: 'K3Nest'})
        })
    })
})
