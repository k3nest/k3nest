import {afterEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {setTimeout as sleep} from 'node:timers/promises'
import {ingressPorts, uiPort, webComponents} from '../config/web.js'
import {type Answer, type Browser, PASSWORD} from './fixtures/Browser.js'
import {SupervisorProcess} from './fixtures/SupervisorProcess.js'

describe('The front door', {timeout: 60000}, (): void => {

    let ui: SupervisorProcess

    afterEach(async (): Promise<void> => ui?.stop())

    it('opens beyond the machine only where the cluster runs, and not to its nodes and pods', (): void => {
        const front = (cluster: boolean, env: Record<string, string> = {}): Record<string, any> => webComponents({port: 80, storage: '/storage', run: '/run/k3nest', cluster: cluster, netPrefix: '10.90.0'}, env).front as Record<string, any>
        assert.strictEqual(front(false).host, '127.0.0.1')
        assert.strictEqual(front(true).host, '0.0.0.0')
        assert.deepStrictEqual(front(true).refused, ['10.90.0.0/24', '10.42.0.0/16', '100.64.0.0/10'])
        assert.strictEqual(front(true).closedBecause, '')
        assert.match(front(true, {LDAP_URL: 'ldaps://ldap.example.com'}).closedBecause, /LDAP_URL/)
    })

    it('says nothing to the networks it refuses', async (): Promise<void> => {
        ui = await SupervisorProcess.start({components: {front: {refused: ['127.0.0.0/8']}}})
        await assert.rejects(ui.browser().send('/health'), /disconnected|ECONNRESET|hang up/)
        await assert.rejects(ui.browser(false).send('/health'), /ECONNRESET|hang up/)
        assert.match(ui.output, /refused a connection from 127\.0\.0\.1/)
    })

    it('believes a reverse proxy it was told of', async (): Promise<void> => {
        ui = await SupervisorProcess.start({env: {UI_TLS: 'off', UI_TRUSTED_PROXIES: '127.0.0.1, 172.18.0.0/16'}})
        const secret: string = await ui.link()
        const proxied: Browser = ui.browser(false, 'k3nest:8443')
        const ask = (headers: Record<string, string>, origin: string): Promise<Answer> => proxied.send('/api/enter', {
            method: 'POST', body: {secret: secret, action: 'create', username: 'alice', password: PASSWORD}, origin: origin, headers: {'Sec-Fetch-Site': 'same-origin', ...headers}
        })
        const forwarded: Record<string, string> = {'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'nas.example.com', 'X-Forwarded-For': '6.6.6.6, 192.168.1.50, 172.18.0.7'}
        //It serves HTTPS and does not say so: the cookie would be the wrong one, and the reason has to be told
        const unsaid: Answer = await ask({...forwarded, 'X-Forwarded-Proto': ''}, 'https://nas.example.com')
        assert.deepStrictEqual([unsaid.status, unsaid.body.errno], [403, 'E_PROXY'])
        assert.strictEqual((await ask(forwarded, 'https://k3nest:8443')).body.errno, 'E_ORIGIN')
        const entered: Answer = await ask(forwarded, 'https://nas.example.com')
        assert.strictEqual(entered.status, 200, entered.text)
        assert.match(entered.headers['set-cookie']![0], /^__Host-k3nest=[\w-]{43}; Path=\/; Secure; HttpOnly; SameSite=Strict$/)
        proxied.key = entered.body.data.key
        assert.strictEqual((await proxied.send('/api/session', {headers: forwarded})).status, 200)
        await ui.call('audit', 'written')
        //The browser may claim anything: what the proxies added counts. What the process has written arrives a moment later
        const made: RegExp = /"action":"administrator\.create".*"address":"192\.168\.1\.50"/
        for (const deadline: number = Date.now() + 5000; !made.test(ui.output) && Date.now() < deadline;) await sleep(20)
        assert.match(ui.output, made)
    })

    it('believes nobody else', async (): Promise<void> => {
        ui = await SupervisorProcess.start({env: {UI_TLS: 'off'}})
        const secret: string = await ui.link()
        const enter = async (browser: Browser, headers: Record<string, string> = {}): Promise<string | null> => {
            const {body} = await browser.send('/api/enter', {method: 'POST', body: {secret: secret, action: 'look'}, headers: headers})
            return body.errno
        }
        const nas: Browser = ui.browser(false, 'nas.lan:8080')
        assert.strictEqual(await enter(nas, {'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'nas.example.com', Origin: 'https://nas.example.com'}), 'E_ORIGIN')
        assert.strictEqual(await enter(nas, {'X-Forwarded-Proto': 'https', Origin: 'https://nas.lan:8080'}), 'E_PROXY')
        assert.strictEqual(await enter(nas, {'X-Forwarded-Proto': 'https', Origin: 'https://nas.lan:8080', 'Sec-Fetch-Site': 'cross-site'}), 'E_ORIGIN')
        assert.strictEqual(await enter(nas), null)
    })

    it('lets people in over HTTP from anywhere, and keeps other sites out', async (): Promise<void> => {
        ui = await SupervisorProcess.start({env: {UI_TLS: 'off'}})
        const nas: Browser = ui.browser(false, 'nas.lan:8080')
        const entered: Answer = await nas.enter('/api/enter', {secret: await ui.link(), action: 'create', username: 'alice', password: PASSWORD})
        assert.strictEqual(entered.status, 200, entered.text)
        //A browser keeps no cookie with Secure or with the prefix here
        assert.match(entered.headers['set-cookie']![0], /^k3nest-8080=[\w-]{43}; Path=\/; HttpOnly; SameSite=Strict$/)
        assert.strictEqual((await nas.send('/api/session')).status, 200)
        //The cookie alone, as the applications on the other ports of the host get it
        assert.strictEqual((await nas.send('/api/session', {headers: {'X-K3nest-Key': undefined}})).status, 401)
        assert.strictEqual((await nas.send('/api/session/active', {method: 'POST', origin: 'http://nas.lan'})).body.errno, 'E_ORIGIN')
        const {body} = await nas.send('/api/tickets', {method: 'POST', body: {kind: 'channel', target: {type: 'live'}}})
        assert.ok(body.errno === null || body.errno !== 'E_ORIGIN', body.errno ?? '')
        const left: Answer = await nas.send('/api/session', {method: 'DELETE'})
        assert.match(left.headers['set-cookie']![0], /^k3nest-8080=; Path=\/; HttpOnly; SameSite=Strict; Max-Age=0$/)
        assert.match(ui.output, /over HTTP/)
    })

    it('takes a simple password only where it was told to', async (): Promise<void> => {
        const create = async (env: Record<string, string>): Promise<Answer> => {
            ui = await SupervisorProcess.start({env: {UI_TLS: 'off', ...env}})
            return ui.browser().enter('/api/enter', {secret: await ui.link(), action: 'create', username: 'alice', password: '12345678'})
        }
        const refused: Answer = await create({})
        assert.deepStrictEqual([refused.status, refused.body.errno, refused.body.params], [400, 'E_PASSWORD', {reason: 'tooShort'}])
        await ui.stop()
        assert.strictEqual((await create({UI_SIMPLE_PASSWORDS: '1'})).status, 200)
        assert.match(ui.output, /any password is accepted/)
        const alice: Browser = ui.browser()
        assert.strictEqual((await alice.enter('/api/session', {username: 'alice', password: '12345678'})).status, 200)
        assert.strictEqual((await alice.send('/api/profile/password', {method: 'POST', body: {current: '12345678', next: '1234'}})).status, 200)
        assert.strictEqual((await ui.browser().enter('/api/session', {username: 'alice', password: '12345678'})).body.errno, 'E_CREDENTIALS')
    })

    it('tells where it can be opened', async (): Promise<void> => {
        const link = async (env: Record<string, string>, front: object = {}): Promise<string> => {
            ui = await SupervisorProcess.start({env: env, components: {front: front}})
            const {url} = (await ui.control({cmd: 'admin.link'})).payload
            const port: number = ui.port
            await ui.stop()
            return url.split('#')[0].replace(`:${port}/`, ':port/')
        }
        assert.strictEqual(await link({UI_TLS: 'off'}), 'http://localhost:port/enter/')
        assert.strictEqual(await link({UI_TLS: 'off', UI_HOSTNAMES: 'nas.lan', UI_PUBLIC_PORT: '80'}), 'http://nas.lan/enter/')
        assert.strictEqual(await link({UI_TLS: 'off', UI_HOSTNAMES: 'nas.lan:80, 192.168.1.20', UI_PUBLIC_PORT: '8081'}), 'http://192.168.1.20:8081/enter/', 'the first name is none')
        assert.strictEqual(await link({UI_TLS: 'off', UI_HOSTNAMES: 'nas.example.com', UI_TRUSTED_PROXIES: '172.18.0.7'}), 'https://nas.example.com/enter/')
        assert.strictEqual(await link({UI_TLS: 'self', UI_HOSTNAMES: 'nas.lan', UI_PUBLIC_PORT: '443'}), 'https://nas.lan/enter/')
        assert.strictEqual(await link({UI_TLS: 'self', UI_HOSTNAMES: 'nas.lan', UI_PUBLIC_PORT: '80'}), 'https://nas.lan:80/enter/')
    })

    it('has the ports of the web for itself, and the applications others', (): void => {
        assert.deepStrictEqual([uiPort(true, {}), uiPort(true, {UI_TLS: 'off'}), uiPort(true, {UI_TLS: 'self'}), uiPort(false, {})], [80, 80, 443, 8080])
        assert.deepStrictEqual(ingressPorts(true, {}), {http: 8080, https: 8443})
        assert.deepStrictEqual(ingressPorts(true, {HTTP_PORT: '8000', HTTPS_PUBLIC_PORT: '443'}), {http: 8000, https: 443})
        assert.deepStrictEqual(ingressPorts(true, {HTTP_PORT: '0', HTTPS_PORT: '0'}), {http: 80, https: 443})
        assert.deepStrictEqual(ingressPorts(false, {HTTP_PORT: '8000'}), {http: 80, https: 443})
    })
})
