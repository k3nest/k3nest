import {afterEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {connect, createServer, type Socket} from 'node:net'
import {connect as connectTLS} from 'node:tls'
import {setTimeout as sleep} from 'node:timers/promises'
import {type Answer, type Browser, PASSWORD} from './fixtures/Browser.js'
import {SupervisorProcess} from './fixtures/SupervisorProcess.js'

const NEXT: string = 'another horse battery'

/**
 * The ways in, and what happens to them when something is broken. Each test launches the supervisor
 */
describe('Signing in', {timeout: 120000}, (): void => {

    let ui: SupervisorProcess

    afterEach(async (): Promise<void> => {
        chmodSync(`${ui.storage}/ui`, 0o700)
        await ui.stop()
    })

    const codes = async (answer: Promise<Answer>): Promise<[number, string | null]> => {
        const {status, body} = await answer
        return [status, body.errno]
    }

    const enter = (browser: Browser, username: string, password: string): Promise<[number, string | null]> => codes(browser.enter('/api/session', {username: username, password: password}))

    const setup = async (): Promise<string> => (await ui.browser().send('/api/setup')).body.data.state

    const log = async (): Promise<string> => {
        await ui.call('audit', 'written')
        return readdirSync(`${ui.storage}/audit`).map((file: string): string => readFileSync(`${ui.storage}/audit/${file}`, 'utf8')).join('')
    }

    it('begins with one administrator, who has to choose a password first', async (): Promise<void> => {
        ui = await SupervisorProcess.start()
        assert.strictEqual(await setup(), 'ready')
        assert.match(ui.output, /with the administrator admin\. Its password has to be changed/)
        const admin: Browser = ui.browser()
        assert.deepStrictEqual(await enter(admin, 'admin', 'k3nest'), [200, null])
        const {identity, mustChangePassword, permissions} = (await admin.send('/api/session')).body.data
        assert.deepStrictEqual([identity.name, identity.role, mustChangePassword, permissions], ['admin', 'administrator', true, []])
        assert.deepStrictEqual(await codes(admin.send('/api/users')), [403, 'E_PASSWORD_CHANGE'])
        assert.deepStrictEqual(await codes(admin.enter('/api/profile/password', {current: 'k3nest', next: 'k3nest'})), [400, 'E_PASSWORD'])
        assert.strictEqual((await admin.enter('/api/profile/password', {current: 'k3nest', next: PASSWORD})).status, 200)
        assert.strictEqual((await admin.send('/api/users')).status, 200)
        assert.deepStrictEqual(await enter(ui.browser(), 'admin', 'k3nest'), [403, 'E_CREDENTIALS'])
        //Only a new directory has it
        await ui.call('accounts', 'create', 'bob', PASSWORD, 'administrator', {mustChangePassword: false})
        const bob: Browser = ui.browser()
        await enter(bob, 'bob', PASSWORD)
        const [{id}] = (await bob.send('/api/users')).body.data.users
        assert.strictEqual((await bob.send(`/api/users/${id}`, {method: 'DELETE'})).status, 200)
        await ui.stop(true)
        ui = await SupervisorProcess.start({storage: ui.storage})
        assert.deepStrictEqual(await enter(ui.browser(), 'admin', 'k3nest'), [403, 'E_CREDENTIALS'])
    })

    it('has links that work once', async (): Promise<void> => {
        ui = await SupervisorProcess.start()
        await ui.administrator()
        const browser: Browser = ui.browser()
        const replaced: string = await ui.link()
        const secret: string = await ui.link()
        const use = (fields: object): Promise<[number, string | null]> => codes(browser.enter('/api/enter', {secret: secret, action: 'password', username: 'alice', password: NEXT, ...fields}))
        assert.deepStrictEqual(await use({secret: replaced}), [403, 'E_LINK'], 'a new link takes the place of the old one')
        assert.deepStrictEqual(await use({secret: 'wrong'}), [403, 'E_LINK'])
        //What is refused does not use it up
        assert.deepStrictEqual(await use({password: 'too short'}), [400, 'E_PASSWORD'])
        assert.deepStrictEqual(await use({password: 'alice in wonderland'}), [400, 'E_PASSWORD'])
        const outcomes: [number, string | null][] = await Promise.all([use({}), use({username: 'admin'}), use({action: 'emergency'})])
        assert.deepStrictEqual(outcomes.map(([status]): number => status).sort(), [200, 403, 403])
        assert.deepStrictEqual(await use({}), [403, 'E_LINK'])
    })

    it('sets a new password with a link, and opens an emergency session', async (): Promise<void> => {
        ui = await SupervisorProcess.start()
        const old: Browser = await ui.administrator()
        const browser: Browser = ui.browser()
        const secret: string = await ui.link()
        assert.deepStrictEqual((await browser.send('/api/enter', {method: 'POST', body: {secret: secret, action: 'look'}})).body.data.administrators, ['admin', 'alice'])
        assert.deepStrictEqual(await codes(browser.enter('/api/enter', {secret: secret, action: 'password', username: 'nobody', password: NEXT})), [400, 'E_USERNAME'])
        assert.strictEqual((await browser.enter('/api/enter', {secret: secret, action: 'password', username: 'alice', password: NEXT})).status, 200)
        assert.strictEqual((await browser.send('/api/session')).body.data.mustChangePassword, false)
        assert.deepStrictEqual(await codes(old.send('/api/session')), [401, 'E_SIGN_IN'])
        assert.deepStrictEqual(await enter(ui.browser(), 'alice', PASSWORD), [403, 'E_CREDENTIALS'])
        const emergency: Browser = ui.browser()
        const {body} = await emergency.enter('/api/enter', {secret: await ui.link(), action: 'emergency'})
        const {identity, endsAt, freshUntil, now} = body.data.session
        assert.deepStrictEqual([identity.role, identity.emergency], ['administrator', true])
        assert.deepStrictEqual([endsAt, freshUntil].map((time: string): number => Math.round((Date.parse(time) - Date.parse(now)) / 60000)), [60, 15])
        assert.deepStrictEqual(await codes(emergency.send('/api/session/confirm', {method: 'POST', body: {password: NEXT}})), [403, 'E_LINK'])
        assert.match(await log(), /"action":"session.emergency","result":"done","id":"emergency"/)
    })

    it('limits the guesses, and locks nobody out who is in or has a link', async (): Promise<void> => {
        ui = await SupervisorProcess.start({env: {UI_SIGNIN_FAILURES: '3'}})
        const alice: Browser = await ui.administrator()
        const bob: Browser = await ui.person('bob', 'viewer')
        const guesses: [number, string | null][] = await Promise.all(Array.from({length: 12}, (): Promise<[number, string | null]> => enter(ui.browser(), 'alice', 'wrong')))
        assert.strictEqual(guesses.filter(([status]): boolean => status === 403).length, 3, 'all at once get no further than one after the other')
        assert.strictEqual(guesses.filter(([status]): boolean => status === 429).length, 9)
        const closed: Answer = await ui.browser().send('/api/session', {method: 'POST', body: {username: 'ALICE', password: PASSWORD}})
        assert.deepStrictEqual([closed.status, closed.body.errno], [429, 'E_TOO_MANY_ATTEMPTS'])
        assert.ok(Number(closed.headers['retry-after']) > 800)
        assert.strictEqual(closed.body.params.seconds, Number(closed.headers['retry-after']))
        //Who is in goes on, and is asked for the password as before
        assert.deepStrictEqual(await codes(alice.send('/api/session/confirm', {method: 'POST', body: {password: PASSWORD}})), [200, null])
        assert.deepStrictEqual(await enter(ui.browser(), 'bob', PASSWORD), [200, null], 'another account')
        assert.deepStrictEqual(await codes(ui.browser().enter('/api/enter', {secret: await ui.link(), action: 'emergency'})), [200, null])
        //The question has a limit of its own
        for (let count: number = 0; count < 3; count++) assert.deepStrictEqual(await codes(bob.send('/api/session/confirm', {method: 'POST', body: {password: 'wrong'}})), [403, 'E_CREDENTIALS'])
        assert.deepStrictEqual(await codes(bob.send('/api/session/confirm', {method: 'POST', body: {password: PASSWORD}})), [429, 'E_TOO_MANY_ATTEMPTS'])
        assert.deepStrictEqual(await codes(bob.enter('/api/profile/password', {current: PASSWORD, next: NEXT})), [429, 'E_TOO_MANY_ATTEMPTS'])
    })

    it('does not tell who has an account, nor note what was typed for a name', async (): Promise<void> => {
        ui = await SupervisorProcess.start()
        await ui.administrator()
        const time = async (username: string): Promise<[number, string]> => {
            const started: number = Date.now()
            const {text} = await ui.browser().send('/api/session', {method: 'POST', body: {username: username, password: 'wrong'}})
            return [Date.now() - started, text]
        }
        const [known, unknown, strange] = [await time('alice'), await time('my-secret-password-1'), await time('*)(uid=*')]
        assert.strictEqual(known[1], unknown[1])
        assert.strictEqual(known[1], strange[1])
        for (const [milliseconds] of [known, unknown, strange]) assert.ok(milliseconds >= 495 && milliseconds < 900, `${milliseconds} ms`)
        const noted: string = await log()
        assert.match(noted, /"result":"refused","name":"alice"/)
        assert.match(noted, /"result":"refused","address":"127.0.0.1","reason":"unknownName"/)
        assert.doesNotMatch(noted, /my-secret-password|uid=/)
    })

    it('ends a session nobody uses, and every one after its time', async (): Promise<void> => {
        ui = await SupervisorProcess.start({env: {UI_SESSION_IDLE: '1s', UI_SESSION_MAX: '3s'}})
        const [idle, active, polling] = [await ui.administrator(), ui.browser(), ui.browser()]
        for (const browser of [active, polling]) await browser.enter('/api/session', {username: 'alice', password: PASSWORD})
        for (let count: number = 0; count < 4; count++) {
            await sleep(350)
            assert.strictEqual((await active.send('/api/session/active', {method: 'POST'})).status, 200)
            if (count < 2) assert.strictEqual((await polling.send('/api/session', {headers: {'X-K3nest-Polling': '1'}})).status, 200)
        }
        assert.deepStrictEqual(await codes(polling.send('/api/session', {headers: {'X-K3nest-Polling': '1'}})), [401, 'E_SIGN_IN'])
        //Nobody has asked for it: the watch ends it, with whatever it holds open
        await ui.call('sessions', 'sweep')
        assert.match(await log(), /"action":"session.end".*"reason":"idle"/)
        assert.deepStrictEqual(await codes(idle.send('/api/session')), [401, 'E_SIGN_IN'])
        while ((await active.send('/api/session/active', {method: 'POST'})).status === 200) await sleep(200)
        assert.match(await log(), /"action":"session.end".*"reason":"expired"/)
    })

    it('keeps the accounts over a restart, and no session', async (): Promise<void> => {
        ui = await SupervisorProcess.start()
        const browser: Browser = await ui.administrator()
        const {id} = (await browser.send('/api/session')).body.data.identity
        await ui.stop(true)
        ui = await SupervisorProcess.start({storage: ui.storage})
        const again: Browser = ui.browser()
        again.cookie = browser.cookie
        again.key = browser.key
        assert.deepStrictEqual(await codes(again.send('/api/session')), [401, 'E_SIGN_IN'])
        assert.deepStrictEqual(await enter(again, 'alice', PASSWORD), [200, null])
        assert.strictEqual((await again.send('/api/session')).body.data.identity.id, id)
    })

    it('does not start anew with damaged accounts, and still lets a link in', async (): Promise<void> => {
        ui = await SupervisorProcess.start()
        await ui.administrator()
        await ui.stop(true)
        //The second start has made the copy
        ui = await SupervisorProcess.start({storage: ui.storage})
        await ui.stop(true)
        const file: string = `${ui.storage}/ui/accounts.ldif`
        const damaged: string = readFileSync(file, 'utf8').slice(0, -20)
        writeFileSync(file, damaged)
        ui = await SupervisorProcess.start({storage: ui.storage})
        assert.strictEqual(await setup(), 'accountsUnavailable')
        assert.deepStrictEqual(await enter(ui.browser(), 'alice', PASSWORD), [503, 'E_ACCOUNTS'])
        assert.deepStrictEqual(await codes(ui.browser().enter('/api/enter', {secret: await ui.link(), action: 'password', username: 'alice', password: PASSWORD})), [503, 'E_ACCOUNTS'])
        assert.strictEqual(readFileSync(file, 'utf8'), damaged)
        const emergency: Browser = ui.browser()
        assert.strictEqual((await emergency.enter('/api/enter', {secret: await ui.link(), action: 'emergency'})).status, 200)
        assert.strictEqual((await emergency.send('/api/session')).status, 200)
        const {madeAt, damaged: kept} = await ui.call('accounts', 'restore')
        assert.ok(Math.abs(Date.parse(madeAt) - Date.now()) < 60000)
        assert.strictEqual(readFileSync(kept, 'utf8'), damaged)
        assert.deepStrictEqual(await enter(ui.browser(), 'alice', PASSWORD), [200, null])
        await assert.rejects(ui.call('accounts', 'restore'), /not damaged/)
    })

    it('takes a missing file for damaged when there is a copy, and restores the last change', async (): Promise<void> => {
        ui = await SupervisorProcess.start()
        const alice: Browser = await ui.administrator()
        await ui.call('accounts', 'create', 'bob', PASSWORD, 'administrator', {mustChangePassword: false})
        await ui.setRole('bob', 'viewer')
        assert.strictEqual((await alice.enter('/api/profile/password', {current: PASSWORD, next: NEXT})).status, 200)
        await ui.stop(true)
        //The power went in the middle of something
        const file: string = `${ui.storage}/ui/accounts.ldif`
        const [lost, copy] = [readFileSync(file), readFileSync(`${file}.bak`)]
        rmSync(file)
        for (let start: number = 0; start < 2; start++) {
            ui = await SupervisorProcess.start({storage: ui.storage})
            assert.strictEqual(await setup(), 'accountsUnavailable')
            assert.match(ui.output, /accounts\.ldif is missing, but there is a copy/)
            assert.ok(!existsSync(file))
            assert.deepStrictEqual(readFileSync(`${file}.bak`), copy)
            await ui.stop(true)
        }
        ui = await SupervisorProcess.start({storage: ui.storage})
        const {payload} = await ui.control({cmd: 'admin.restoreAccounts'})
        assert.match(payload, /restored as they were at \d{4}-\d\d-\d\dT/)
        assert.doesNotMatch(payload, /damaged file/)
        assert.ok(lost.length > 0)
        assert.deepStrictEqual(await enter(ui.browser(), 'alice', PASSWORD), [403, 'E_CREDENTIALS'], 'the old password does not come back')
        assert.deepStrictEqual(await enter(ui.browser(), 'alice', NEXT), [200, null])
        const bob: Browser = ui.browser()
        await enter(bob, 'bob', PASSWORD)
        assert.strictEqual((await bob.send('/api/session')).body.data.identity.role, 'viewer', 'nor a removed administrator')
    })

    it('reports a copy of the accounts that cannot be renewed', async (): Promise<void> => {
        ui = await SupervisorProcess.start()
        const alice: Browser = await ui.administrator()
        rmSync(`${ui.storage}/ui/accounts.ldif.bak`)
        mkdirSync(`${ui.storage}/ui/accounts.ldif.bak`)
        assert.strictEqual((await alice.enter('/api/profile/password', {current: PASSWORD, next: NEXT})).status, 200)
        await sleep(200)
        assert.match(ui.output, /The copy of the accounts is not as new as they are/)
    })

    it('does not let one account keep the others waiting', async (): Promise<void> => {
        ui = await SupervisorProcess.start()
        await ui.administrator()
        await ui.person('vic', 'viewer')
        const answers: [number, string | null][] = []
        for (let count: number = 0; count < 6; count++) answers.push(...await Promise.all(Array.from({length: 5}, (): Promise<[number, string | null]> => enter(ui.browser(), 'vic', PASSWORD))))
        assert.strictEqual(answers.filter(([status]): boolean => status === 200).length, 19, 'with the one before')
        assert.strictEqual(answers.filter(([, errno]): boolean => errno === 'E_TOO_MANY_ATTEMPTS').length, 11)
        assert.deepStrictEqual(await enter(ui.browser(), 'alice', PASSWORD), [200, null])
    })

    it('lets people in while the disk takes nothing, and reports what is not kept', async (): Promise<void> => {
        ui = await SupervisorProcess.start()
        await ui.administrator()
        chmodSync(`${ui.storage}/ui`, 0o500)
        chmodSync(`${ui.storage}/audit`, 0o500)
        for (const file of readdirSync(`${ui.storage}/audit`)) chmodSync(`${ui.storage}/audit/${file}`, 0o400)
        const browser: Browser = ui.browser()
        assert.deepStrictEqual(await enter(browser, 'alice', 'wrong'), [403, 'E_CREDENTIALS'])
        assert.deepStrictEqual(await enter(browser, 'alice', PASSWORD), [200, null])
        await ui.call('audit', 'written')
        assert.match(String(await ui.call('audit', 'failure')), /EACCES/)
        assert.deepStrictEqual(await codes(browser.enter('/api/profile/password', {current: PASSWORD, next: NEXT})), [503, 'E_ACCOUNTS'])
        assert.strictEqual((await browser.send('/api/session')).status, 200)
        chmodSync(`${ui.storage}/ui`, 0o700)
        chmodSync(`${ui.storage}/audit`, 0o700)
        for (const file of readdirSync(`${ui.storage}/audit`)) chmodSync(`${ui.storage}/audit/${file}`, 0o600)
        assert.deepStrictEqual(await enter(browser, 'alice', PASSWORD), [200, null], 'the old password, as the new one was not kept')
        await ui.call('audit', 'written')
        assert.strictEqual(await ui.call('audit', 'failure'), undefined)
    })

    it('launches without the UI when something in it is missing, and says why', async (): Promise<void> => {
        const taken = createServer().listen(0, '127.0.0.1')
        await new Promise((resolve): unknown => taken.once('listening', resolve))
        const cases: [string, object, RegExp][] = [
            ['no openssl', {env: {PATH: '/nowhere'}}, /openssl/],
            ['port in use', {port: (taken.address() as { port: number }).port}, /EADDRINUSE/],
            ['no certificate of the person', {env: {UI_TLS: 'files', UI_TLS_CERT_FILE: '/nowhere/cert.pem', UI_TLS_KEY_FILE: '/nowhere/key.pem'}}, /ENOENT.*\/nowhere/],
            ['a name that is none', {env: {UI_HOSTNAMES: 'nas_lan:8443'}}, /UI_HOSTNAMES/]
        ]
        for (const [name, options, reason] of cases) {
            ui = await SupervisorProcess.start(options)
            assert.strictEqual(await ui.call('front', 'listening'), false, name)
            assert.match(ui.output, reason, name)
            assert.match(ui.output, /management UI stays closed/, name)
            assert.match((await ui.control({cmd: 'status'})).payload.version, /^\d/, name)
            assert.match((await ui.control({cmd: 'admin.link'})).error.errMsg, /closed/, name)
            await ui.stop()
        }
        taken.close()
        ui = await SupervisorProcess.start({components: {front: {pagesDirectory: '/nowhere'}}})
        assert.strictEqual((await ui.browser().send('/')).status, 503)
        assert.strictEqual((await ui.browser().send('/health')).status, 200)
    })

    it('cuts off who says nothing, or never comes to an end', async (): Promise<void> => {
        ui = await SupervisorProcess.start()
        const open: SupervisorProcess = await SupervisorProcess.start({env: {UI_TLS: 'off'}})
        const ended = (port: number, text: string, secure: boolean = false): Promise<number> => new Promise((resolve): void => {
            const started: number = Date.now()
            const socket: Socket = secure
                ? connectTLS({port: port, host: '127.0.0.1', rejectUnauthorized: false}, (): void => void socket.write(text))
                : connect(port, '127.0.0.1', (): void => void socket.write(text))
            socket.resume().on('error', (): void => undefined).on('close', (): void => resolve(Date.now() - started))
        })
        const slow: string = 'GET / HTTP/1.1\r\nHost: localhost\r\nX-Slow: '
        const times: number[] = await Promise.all([
            ended(ui.port, ''), ended(ui.port, slow), ended(ui.port, slow, true),
            //The start of a TLS handshake
            ended(ui.port, '\x16\x03\x01'),
            ended(open.port, ''), ended(open.port, slow)
        ])
        await open.stop()
        for (const time of times) assert.ok(time > 5000 && time < 16000, times.join(' ms, '))
    })
})
