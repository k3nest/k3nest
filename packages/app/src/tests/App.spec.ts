import {after, before, describe, it} from 'node:test'
import assert from 'node:assert'
import {readFileSync, statSync} from 'node:fs'
import {request} from 'node:http'
import {connect} from 'node:net'
import type {Entrypoint} from 'lakutata/com/entrypoint'
import {PERMISSIONS} from 'shared/access'
import type {Answer, Browser} from './fixtures/Browser.js'
import {UI} from './fixtures/UI.js'

const PORT: number = Number(process.env.TEST_PORT ?? 18083)

const CONTROL_PORT: number = Number(process.env.TEST_CONTROL_PORT ?? 18070)

describe('k3nest', {timeout: 60000}, (): void => {

    let ui: UI

    let browser: Browser

    before(async (): Promise<void> => {
        ui = await UI.launch({port: PORT, controlPort: CONTROL_PORT}, {certificates: {mode: 'self'}})
        browser = ui.browser()
    })

    after(async (): Promise<void> => ui?.stop())

    it('answers the health check', async (): Promise<void> => {
        const {status, body} = await browser.send('/health')
        assert.strictEqual(status, 200)
        assert.deepStrictEqual(body, {errno: null, errMsg: null, params: {}, data: {status: 'ok'}})
    })

    it('serves the pages of the UI as files, with the hashes of their own scripts', async (): Promise<void> => {
        const {status, headers, text} = await browser.send('/')
        assert.strictEqual(status, 200)
        assert.strictEqual(headers['cache-control'], 'no-store')
        assert.match(text, /<title>/)
        const policy: string = String(headers['content-security-policy'])
        const inline: number = [...text.matchAll(/<script>/g)].length
        assert.ok(inline > 0)
        assert.match(policy, /default-src 'none'/)
        assert.doesNotMatch(policy.match(/script-src[^;]*/)![0], /unsafe/)
        assert.ok([...policy.matchAll(/'sha256-/g)].length > 0)
        const script: string = text.match(/\/_next\/static\/[^"]+\.js/)![0]
        assert.match((await browser.send(script)).headers['cache-control']!, /immutable/)
        const missing: Answer = await browser.send('/no/such/page')
        assert.strictEqual(missing.status, 404)
        assert.match(String(missing.headers['content-security-policy']), /'sha256-/)
    })

    it('says with every answer that it is k3nest, and what a browser may do with it', async (): Promise<void> => {
        for (const path of ['/', '/health', '/api/setup', '/api/session', '/api/nothing', '/no/such/page', '/ca.crt']) {
            const {headers} = await browser.send(path)
            assert.strictEqual(headers['x-k3nest'], '1', path)
            assert.strictEqual(headers['x-content-type-options'], 'nosniff', path)
            assert.match(String(headers['content-security-policy']), /frame-ancestors 'none'/, path)
            assert.strictEqual(headers['x-powered-by'], undefined, path)
            assert.strictEqual(headers['strict-transport-security'], undefined, path)
            assert.strictEqual(headers['access-control-allow-origin'], undefined, path)
            if (path !== '/health') assert.strictEqual(headers['cache-control'], 'no-store', path)
        }
    })

    it('sends plain HTTP on the same port to HTTPS', async (): Promise<void> => {
        const ask = (method: string): Promise<[number, string | undefined, unknown]> => new Promise((resolve, reject): void => {
            request({host: '127.0.0.1', port: PORT, path: '/workload/?ns=shop', method: method, headers: {Host: `nas.lan:${PORT}`}, agent: false}, (response): void => {
                response.resume()
                resolve([response.statusCode!, response.headers.location, response.headers['x-k3nest']])
            }).on('error', reject).end(method === 'POST' ? 'password' : undefined)
        })
        assert.deepStrictEqual(await ask('GET'), [308, `https://nas.lan:${PORT}/workload/?ns=shop`, '1'])
        //Its body has crossed the network in clear text
        assert.deepStrictEqual(await ask('POST'), [400, undefined, '1'])
    })

    it('has no action that forgot what it asks for', async (): Promise<void> => {
        const entrypoint: Entrypoint = await ui.object<Entrypoint>('entrypoint')
        const {actions} = entrypoint.getHttpActions()
        assert.ok(actions.length > 5)
        for (const action of actions) {
            assert.strictEqual(action.groups.length, 1, action.name)
            assert.ok(['public', 'signedIn', ...Object.keys(PERMISSIONS)].includes(action.groups[0]), action.name)
        }
        const open: string[] = actions.filter((action): boolean => action.groups[0] === 'public').map((action): string => action.name).sort()
        assert.deepStrictEqual(open, ['BrandController:show', 'HealthController:health', 'SessionController:open', 'SetupController:enter', 'SetupController:state'])
    })

    const control = (message: object, headers: Record<string, string> = {}): Promise<Response> => fetch(`http://127.0.0.1:${CONTROL_PORT}/`, {
        method: 'POST',
        headers: {'Content-Type': 'application/json', ...headers},
        body: JSON.stringify(message)
    })

    const token = (): Record<string, string> => ({Authorization: `Bearer ${readFileSync(`${ui.storage}/run/control.token`, 'utf8')}`})

    it('answers its status on the control channel to who can read its token', async (): Promise<void> => {
        assert.strictEqual(statSync(`${ui.storage}/run/control.token`).mode & 0o777, 0o600)
        const {success, payload} = await (await control({cmd: 'status'}, token())).json() as { success: boolean, payload: Record<string, unknown> }
        assert.strictEqual(success, true)
        assert.match(String(payload.version), /^\d+\.\d+\.\d+/)
    })

    it('makes a one-time link on the control channel, with the certificate to expect', async (): Promise<void> => {
        const {payload} = await (await control({cmd: 'admin.link'}, token())).json() as { payload: Record<string, string> }
        assert.match(payload.url, new RegExp(`^https://localhost:${PORT}/enter/#[\\w-]{43}$`))
        assert.match(payload.certificate, /^([0-9A-F]{2}:){31}[0-9A-F]{2}$/)
        const secret: string = payload.url.split('#')[1]
        assert.strictEqual((await browser.send('/api/enter', {method: 'POST', body: {secret: secret, action: 'look'}})).body.data.state, 'ready')
    })

    it('refuses the control channel to everyone else, such as a page open in a browser', async (): Promise<void> => {
        const attempts: Record<string, string>[] = [
            {},
            {Authorization: 'Bearer wrong'},
            //Sent by a browser without asking first
            {'Content-Type': 'text/plain', Origin: 'https://elsewhere.example'}
        ]
        for (const headers of attempts) {
            const {success, error, payload} = await (await control({cmd: 'admin.link'}, headers)).json() as { success: boolean, error: { errno: string }, payload: unknown }
            assert.deepStrictEqual([success, error.errno, payload], [false, 'E_CONTROL_REFUSED', null])
        }
    })

    it('keeps the control channel and the UI apart', async (): Promise<void> => {
        const {text} = await browser.send('/', {method: 'POST', body: {cmd: 'status'}})
        assert.doesNotMatch(text, /"success":true/)
        assert.strictEqual((await fetch(`http://127.0.0.1:${CONTROL_PORT}/health`)).status, 404)
    })

    it('listens on the loopback only, as it runs no cluster', async (): Promise<void> => {
        const {networkInterfaces} = await import('node:os')
        const address: string | undefined = Object.values(networkInterfaces()).flat().find((entry): boolean => entry?.family === 'IPv4' && !entry.internal)?.address
        if (!address) return
        await assert.rejects(new Promise((resolve, reject): void => void connect(PORT, address, (): void => resolve('connected')).on('error', reject)))
    })
})
