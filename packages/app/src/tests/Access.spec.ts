import {before, describe, it, mock} from 'node:test'
import assert from 'node:assert'
import type {IncomingMessage, ServerResponse} from 'node:http'
import {readdirSync, readFileSync} from 'node:fs'
import type {Duplex} from 'node:stream'
import type {LDAPPool} from '@lakutata/ldap-engine'
import type {Entrypoint} from 'lakutata/com/entrypoint'
import {setTimeout as sleep} from 'node:timers/promises'
import type {Accounts} from '../components/Accounts.js'
import type {Authentication} from '../components/People.js'
import type {UserView} from 'shared/access'
import type {Audit} from '../components/Audit.js'
import type {Sessions} from '../components/Sessions.js'
import type {SignIn} from '../components/SignIn.js'
import type {Tickets} from '../components/Tickets.js'
import {AccountsFile} from '../lib/accountsFile.js'
import type {Guard} from '../web/Guard.js'
import type {Session, Target, Ticket} from '../web/types.js'
import {type Answer, type Browser, PASSWORD, switchingProtocols} from './fixtures/Browser.js'
import {UI} from './fixtures/UI.js'

/**
 * Wait for a socket to close
 * @param socket
 * @returns the milliseconds it took
 */
async function closed(socket: Duplex): Promise<number> {
    const started: number = Date.now()
    if (!socket.destroyed) await new Promise<void>((resolve: () => void): unknown => socket.resume().once('close', resolve))
    return Date.now() - started
}

describe('The door of the UI', {timeout: 60000}, (): void => {

    let ui: UI

    let alice: Browser

    let tickets: Tickets

    /**
     * What reached the raw handlers
     */
    const reached: string[] = []

    const codes = async (answer: Promise<Answer>): Promise<[number, string | null]> => {
        const {status, body} = await answer
        return [status, body.errno]
    }

    const ticket = async (browser: Browser, kind: string, target: object): Promise<string> => {
        const {status, text, body} = await browser.send('/api/tickets', {method: 'POST', body: {kind: kind, target: target}})
        assert.strictEqual(status, 200, text)
        return body.data.ticket
    }

    //The last test stops it
    before(async (): Promise<void> => {
        ui = await UI.launch()
        const guard: Guard = await ui.object<Guard>('guard')
        guard.mount('/api/k8s', {
            permission: 'cluster.view',
            mediaTypes: ['application/json', 'application/yaml'],
            handle: (request: IncomingMessage, response: ServerResponse, session: Session): void => {
                reached.push(`${request.method} ${request.url} ${session.identity.name}`)
                request.pipe(response)
            }
        })
        guard.mount('/api/people', {permission: 'users.manage', handle: (_request: IncomingMessage, response: ServerResponse): void => void response.end('people')})
        guard.mount('/api/left', {permission: 'cluster.view', handle: async (_request: IncomingMessage, response: ServerResponse): Promise<void> => {
            response.write('the beginning')
            await new Promise((_resolve, reject): unknown => response.once('close', (): void => reject(new Error('the browser has left'))))
        }})
        guard.mount('/api/broken', {permission: 'cluster.view', handle: async (_request: IncomingMessage, response: ServerResponse): Promise<void> => {
            response.write('the beginning')
            await sleep(20)
            throw new Error('broken in the middle')
        }})
        tickets = await ui.object<Tickets>('tickets')
        tickets.accept('echo', {
            permission: 'cluster.view',
            check: (target: Target): Target => {
                if (target.path === '/forbidden') throw new Error('secret reason')
                return {type: 'echo', path: target.path}
            },
            channel: (issued: Ticket, request: IncomingMessage, socket: Duplex): void => {
                if (issued.target.path === '/broken') throw new Error('broken before the answer')
                socket.write(switchingProtocols(request.headers['sec-websocket-key']!))
                if (issued.target.path === '/breaks') throw new Error('broken after the answer')
                socket.write(`${issued.session.identity.name} ${issued.target.path}`)
                issued.session.signal.addEventListener('abort', (): void => void socket.write(`bye: ${issued.session.signal.reason}`))
            },
            download: (issued: Ticket, _request: IncomingMessage, response: ServerResponse): void => {
                response.setHeader('Content-Disposition', 'attachment')
                response.write(String(issued.target.path))
                if (issued.target.path !== '/endless') response.end()
            }
        })
        tickets.accept('danger', {permission: 'cluster.credentials', check: (target: Target): Target => target, channel: (): void => undefined})
        alice = await ui.administrator()
    })

    it('refuses everything under /api without a session, whether it exists or not', async (): Promise<void> => {
        const stranger: Browser = ui.browser()
        reached.length = 0
        const paths: string[] = [
            '/api', '/api/', '/api/session', '/api/session/', '/API/session', '/Api/K8s/api/v1/pods', '/api/k8s/api/v1/pods', '/api//setup', '/api/setup/more', '/api/setup/../session',
            '/api/%73ession', '/api/nothing', '/api/tickets', '/api/channel/x', '/api/download/x', '/api/k8s', '/api/session?x=/api/setup'
        ]
        for (const path of paths) assert.deepStrictEqual(await codes(stranger.send(path)), [401, 'E_SIGN_IN'], path)
        for (const path of ['/api/session/confirm', '/api/session/active', '/api/profile/password', '/api/tickets', '/api/k8s/api/v1/pods', '/api/setup']) {
            assert.deepStrictEqual(await codes(stranger.send(path, {method: 'POST', body: {}})), [401, 'E_SIGN_IN'], path)
        }
        assert.deepStrictEqual(await codes(stranger.send('/api/session', {method: 'DELETE'})), [401, 'E_SIGN_IN'])
        //What is outside of it answers with a page, and never with an action
        for (const path of ['//api/session', '/%61pi/session']) assert.strictEqual((await stranger.send(path)).status, 404, path)
        assert.deepStrictEqual(reached, [])
    })

    it('tells a stranger nothing but which page to show', async (): Promise<void> => {
        assert.deepStrictEqual((await ui.browser().send('/api/setup')).body.data, {state: 'ready', mode: 'builtin'})
    })

    it('needs the cookie and the key', async (): Promise<void> => {
        const thief: Browser = ui.browser()
        thief.cookie = alice.cookie
        assert.deepStrictEqual(await codes(thief.send('/api/session')), [401, 'E_SIGN_IN'])
        thief.key = 'wrong'
        assert.deepStrictEqual(await codes(thief.send('/api/session')), [401, 'E_SIGN_IN'])
        thief.cookie = ''
        thief.key = alice.key
        assert.deepStrictEqual(await codes(thief.send('/api/session')), [401, 'E_SIGN_IN'])
        assert.strictEqual((await alice.send('/api/session')).body.data.identity.name, 'alice')
    })

    it('gives a cookie that no script and no other site gets', async (): Promise<void> => {
        const {headers} = await ui.browser().enter('/api/session', {username: 'alice', password: PASSWORD})
        assert.match(headers['set-cookie']![0], new RegExp(`^k3nest-${ui.port}=[\\w-]{43}; Path=/; HttpOnly; SameSite=Strict$`))
    })

    it('refuses the writes of other pages, and bodies a form can send', async (): Promise<void> => {
        const body: object = {username: 'alice', password: PASSWORD}
        for (const browser of [ui.browser(), alice]) {
            const path: string = browser === alice ? '/api/session/confirm' : '/api/session'
            assert.deepStrictEqual(await codes(browser.send(path, {method: 'POST', body: body, origin: 'https://elsewhere.example'})), [403, 'E_ORIGIN'])
            //Another port of the same host is the same site for the cookies
            assert.deepStrictEqual(await codes(browser.send(path, {method: 'POST', body: body, headers: {Origin: 'https://localhost', 'Sec-Fetch-Site': 'same-site'}})), [403, 'E_ORIGIN'])
            assert.deepStrictEqual(await codes(browser.send(path, {method: 'POST', body: body, headers: {Origin: 'null', 'Sec-Fetch-Site': undefined}})), [403, 'E_ORIGIN'])
            for (const type of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data', 'application/yaml']) {
                assert.deepStrictEqual(await codes(browser.send(path, {method: 'POST', body: 'password=x', headers: {'Content-Type': type}})), [415, 'E_JSON_ONLY'], type)
            }
        }
    })

    it('does not take a password from an address', async (): Promise<void> => {
        const {status, body} = await ui.browser().send(`/api/session?username=alice&password=${encodeURIComponent(PASSWORD)}`, {method: 'POST', body: {}})
        assert.deepStrictEqual([status, body.errno], [400, 'E_INVALID_VALUE'])
    })

    it('does not repeat a body it cannot read, nor takes a large one from a stranger', async (): Promise<void> => {
        const broken: Answer = await ui.browser().send('/api/session', {method: 'POST', body: '{"username": "alice", "password": hunter2}'})
        assert.deepStrictEqual([broken.status, broken.body.errno], [400, 'E_BODY'])
        assert.doesNotMatch(broken.text, /hunter2/)
        assert.deepStrictEqual(await codes(ui.browser().send('/api/session', {method: 'POST', body: {username: 'x'.repeat(20000), password: 'x'}})), [400, 'E_BODY'])
    })

    it('lets the raw routes through with a session and a permission only', async (): Promise<void> => {
        reached.length = 0
        const answer: Answer = await alice.send('/api/k8s/api/v1/pods?limit=5', {method: 'POST', body: 'kind: Pod', headers: {'Content-Type': 'application/yaml'}})
        assert.deepStrictEqual([answer.status, answer.text], [200, 'kind: Pod'])
        assert.deepStrictEqual(reached, ['POST /api/k8s/api/v1/pods?limit=5 alice'])
        assert.deepStrictEqual(await codes(alice.send('/api/k8s/x', {method: 'POST', body: 'a=b', headers: {'Content-Type': 'text/plain'}})), [415, 'E_JSON_ONLY'])
        assert.strictEqual((await alice.send('/api/k8sx')).status, 404)
    })

    it('opens one WebSocket with a ticket', async (): Promise<void> => {
        const id: string = await ticket(alice, 'channel', {type: 'echo', path: '/logs', extra: 'dropped'})
        const bob: Browser = await ui.person('bob', 'viewer')
        assert.strictEqual(await alice.upgrade('/api/channel/wrong'), 401)
        assert.strictEqual(await alice.upgrade('/api/other'), 404)
        assert.strictEqual(await alice.upgrade('/api/session'), 404)
        assert.strictEqual(await alice.upgrade(`/api/channel/${id}`, {Origin: 'https://elsewhere.example'}), 403)
        assert.strictEqual(await alice.upgrade(`/api/channel/${id}`, {Origin: undefined}), 403)
        assert.strictEqual(await alice.upgrade(`/api/channel/${id}`, {Cookie: undefined}), 401)
        const socket: Duplex | number = await alice.upgrade(`/api/channel/${id}`)
        assert.ok(typeof socket !== 'number')
        assert.strictEqual(String(socket.read() ?? await new Promise((resolve): unknown => socket.once('data', resolve))), 'alice /logs')
        assert.strictEqual(await alice.upgrade(`/api/channel/${id}`), 401, 'used twice')
        assert.strictEqual(await bob.upgrade(`/api/channel/${await ticket(alice, 'channel', {type: 'echo'})}`), 401, 'somebody else')
        assert.strictEqual(await alice.upgrade(`/api/channel/${await ticket(alice, 'download', {type: 'echo'})}`), 401, 'of the other kind')
        socket.destroy()
    })

    it('closes a WebSocket whose handler fails, in HTTP only before the answer', async (): Promise<void> => {
        assert.strictEqual(await alice.upgrade(`/api/channel/${await ticket(alice, 'channel', {type: 'echo', path: '/broken'})}`), 500)
        const socket: Duplex | number = await alice.upgrade(`/api/channel/${await ticket(alice, 'channel', {type: 'echo', path: '/breaks'})}`)
        assert.ok(typeof socket !== 'number')
        let received: string = ''
        socket.on('data', (data: Buffer): void => void (received += data.toString()))
        await closed(socket)
        assert.strictEqual(received, '')
        assert.strictEqual((await alice.send('/api/session')).status, 200)
    })

    it('lets one of two win that use a ticket at the same time', async (): Promise<void> => {
        const id: string = await ticket(alice, 'channel', {type: 'echo'})
        const outcomes: (Duplex | number)[] = await Promise.all(Array.from({length: 8}, (): Promise<Duplex | number> => alice.upgrade(`/api/channel/${id}`)))
        assert.strictEqual(outcomes.filter((outcome): boolean => outcome === 401).length, 7)
        outcomes.forEach((outcome): void => void (typeof outcome !== 'number' && outcome.destroy()))
    })

    it('gives a download for a ticket, once, without the key', async (): Promise<void> => {
        const link: Browser = ui.browser()
        link.cookie = alice.cookie
        const id: string = await ticket(alice, 'download', {type: 'echo', path: '/file'})
        assert.deepStrictEqual(await codes(link.send(`/api/download/${id}`, {method: 'HEAD'})), [401, undefined])
        assert.deepStrictEqual(await codes(link.send(`/api/channel/${id}`)), [401, 'E_SIGN_IN'])
        const {status, text, headers} = await link.send(`/api/download/${id}`)
        assert.deepStrictEqual([status, text, headers['content-disposition'], headers['x-content-type-options']], [200, '/file', 'attachment', 'nosniff'])
        assert.deepStrictEqual(await codes(link.send(`/api/download/${id}`)), [401, 'E_SIGN_IN'])
    })

    it('says why there is no ticket, and nothing about its own errors', async (): Promise<void> => {
        const ask = (target: unknown, kind: string = 'channel'): Promise<Answer> => alice.send('/api/tickets', {method: 'POST', body: {kind: kind, target: target}})
        assert.deepStrictEqual(await codes(ask({type: 'unknown'})), [404, 'E_TARGET_UNKNOWN'])
        assert.deepStrictEqual(await codes(ask({type: 'danger'}, 'download')), [404, 'E_TARGET_UNKNOWN'])
        assert.deepStrictEqual(await codes(ask({type: 'echo'}, 'other')), [400, 'E_INVALID_VALUE'])
        assert.deepStrictEqual(await codes(ask({})), [400, 'E_INVALID_VALUE'])
        const failed: Answer = await ask({type: 'echo', path: '/forbidden'})
        assert.deepStrictEqual([failed.status, failed.body.errno], [500, 'E_INTERNAL'])
        assert.doesNotMatch(failed.text, /secret reason/)
    })

    it('ends what is open with the session', async (): Promise<void> => {
        const browser: Browser = ui.browser()
        await browser.enter('/api/session', {username: 'alice', password: PASSWORD})
        const socket: Duplex | number = await browser.upgrade(`/api/channel/${await ticket(browser, 'channel', {type: 'echo'})}`)
        assert.ok(typeof socket !== 'number')
        let received: string = ''
        socket.on('data', (data: Buffer): void => void (received += data.toString()))
        const unused: string = await ticket(browser, 'channel', {type: 'echo'})
        const download: Promise<unknown> = ui.browser().send(`/api/download/${await ticket(browser, 'download', {type: 'echo', path: '/endless'})}`, {headers: {Cookie: browser.cookie}}).catch((error: Error): string => error.message)
        await sleep(50)
        const {cookie, key} = browser
        const answer: Answer = await browser.send('/api/session', {method: 'DELETE'})
        assert.strictEqual(answer.status, 200)
        assert.match(answer.headers['set-cookie']![0], /Max-Age=0/)
        //The handler had a moment to say goodbye, then the door closed it
        assert.ok(await closed(socket) < 3000)
        assert.match(received, /bye: signedOut$/)
        assert.match(String(await download), /aborted|hang up/)
        browser.cookie = cookie
        browser.key = key
        assert.deepStrictEqual(await codes(browser.send('/api/session')), [401, 'E_SIGN_IN'])
        assert.strictEqual(await browser.upgrade(`/api/channel/${unused}`), 401)
        assert.strictEqual((await alice.send('/api/session')).status, 200, 'another session of the same person')
    })

    it('ends every session of somebody whose password or role changes', async (): Promise<void> => {
        const accounts: Accounts = await ui.object<Accounts>('accounts')
        const [one, two]: Browser[] = [await ui.person('carol', 'operator'), ui.browser()]
        await two.enter('/api/session', {username: 'carol', password: PASSWORD})
        const socket: Duplex | number = await two.upgrade(`/api/channel/${await ticket(two, 'channel', {type: 'echo'})}`)
        assert.ok(typeof socket !== 'number')
        const changed: Answer = await one.enter('/api/profile/password', {current: PASSWORD, next: 'another horse battery'})
        assert.strictEqual(changed.status, 200, changed.text)
        assert.deepStrictEqual(await codes(two.send('/api/session')), [401, 'E_SIGN_IN'])
        assert.ok(await closed(socket) < 3000)
        assert.strictEqual((await one.send('/api/session')).status, 200, 'who changed it goes on')
        await ui.setRole('carol', 'viewer')
        assert.deepStrictEqual(await codes(one.send('/api/session')), [401, 'E_SIGN_IN'])
        await one.enter('/api/session', {username: 'carol', password: 'another horse battery'})
        assert.strictEqual((await one.send('/api/session')).body.data.identity.role, 'viewer')
        await accounts.remove((await accounts.users()).find(({name}: UserView): boolean => name === 'carol')!.id)
        assert.deepStrictEqual(await codes(one.enter('/api/session', {username: 'carol', password: 'another horse battery'})), [403, 'E_CREDENTIALS'])
        //The one that k3nest begins with is still there
        await accounts.remove((await accounts.users()).find(({name}: UserView): boolean => name === 'admin')!.id)
        await assert.rejects(ui.setRole('alice', 'viewer'), {errno: 'E_LAST_ADMINISTRATOR'})
    })

    /**
     * Keep the check of a password waiting once it is made, until something else has happened
     * @param begin what checks it
     * @param meanwhile
     */
    const checked = async <T>(begin: () => Promise<T>, meanwhile: () => Promise<unknown>): Promise<T> => {
        const pool: LDAPPool = (await ui.object<Accounts>('accounts') as unknown as { client: LDAPPool }).client
        const authenticate = pool.authenticate.bind(pool)
        let [go, arrived]: (() => void)[] = []
        const held: Promise<void> = new Promise((resolve: () => void): void => void (go = resolve))
        const made: Promise<void> = new Promise((resolve: () => void): void => void (arrived = resolve))
        pool.authenticate = async (options: Parameters<typeof authenticate>[0]): ReturnType<typeof authenticate> => {
            const result = await authenticate(options)
            pool.authenticate = authenticate
            arrived()
            await held
            return result
        }
        const begun: Promise<T> = begin()
        await made
        await meanwhile()
        go!()
        return begun
    }

    it('lets nobody in with what was right before a change', async (): Promise<void> => {
        const accounts: Accounts = await ui.object<Accounts>('accounts')
        const next: string = 'another horse battery'
        await accounts.create('grace', PASSWORD, 'administrator', {mustChangePassword: false})
        const thief: Browser = ui.browser()
        assert.deepStrictEqual(await codes(checked(
            (): Promise<Answer> => thief.enter('/api/session', {username: 'grace', password: PASSWORD}),
            (): Promise<unknown> => accounts.setPassword('grace', next, {mustChangePassword: false})
        )), [403, 'E_CREDENTIALS'])
        //The password is still right, the role is the one of now
        const grace: Browser = ui.browser()
        const answer: Answer = await checked(
            (): Promise<Answer> => grace.enter('/api/session', {username: 'grace', password: next}),
            (): Promise<unknown> => ui.setRole('grace', 'viewer')
        )
        assert.deepStrictEqual([answer.status, answer.body.data.session.identity.role], [200, 'viewer'])
        //The question within a session that ends meanwhile
        assert.deepStrictEqual(await codes(checked(
            (): Promise<Answer> => grace.send('/api/session/confirm', {method: 'POST', body: {password: next}}),
            (): Promise<unknown> => ui.setRole('grace', 'operator')
        )), [401, 'E_SIGN_IN'])
    })

    it('does nothing for a request whose session has ended while its body came in', async (): Promise<void> => {
        const accounts: Accounts = await ui.object<Accounts>('accounts')
        const entrypoint: Entrypoint = await ui.object<Entrypoint>('entrypoint')
        const routes: Set<string> = new Set(entrypoint.getHttpActions().actions.filter((action): boolean => action.groups[0] !== 'public').map((action): string => action.route))
        const sessions: Sessions = await ui.object<Sessions>('sessions')
        await accounts.create('mallory', PASSWORD, 'administrator', {mustChangePassword: false})
        //What any of them could want. The later ones get as far as the door
        const body: object = {password: PASSWORD, current: PASSWORD, next: 'another horse battery', kind: 'channel', target: {type: 'echo'}}
        const refused: string[] = []
        for (const route of routes) for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
            //Signing in is for strangers
            if (method === 'POST' && route === '/api/session') continue
            const checked: Authentication = await accounts.authenticate('mallory', PASSWORD)
            assert.ok(checked.ok)
            const {cookie, key} = sessions.open(checked.vouched)
            const mallory: Browser = ui.browser()
            mallory.cookie = `k3nest-${ui.port}=${cookie}`
            mallory.key = key
            const finish = await mallory.hold(route.replace(/:\w+/g, 'x'), {method: method, body: body})
            await ui.setRole('mallory', 'viewer')
            const {status, headers, text} = await finish()
            //There is no such action, which is told to anybody who was let in
            if (status === 404) {
                await ui.setRole('mallory', 'administrator')
                continue
            }
            assert.strictEqual(status, 401, `${method} ${route} ${text}`)
            assert.deepStrictEqual([JSON.parse(text).errno, headers['set-cookie']], ['E_SIGN_IN', undefined], `${method} ${route}`)
            refused.push(`${method} ${route}`)
            await ui.setRole('mallory', 'administrator')
        }
        assert.deepStrictEqual(refused.sort(), ['DELETE /api/session', 'DELETE /api/users/:id', 'POST /api/profile/password', 'POST /api/session/active', 'POST /api/session/confirm', 'POST /api/tickets', 'POST /api/users', 'POST /api/users/:id/password', 'PUT /api/brand', 'PUT /api/users/:id/access'])
        assert.strictEqual((await ui.browser().enter('/api/session', {username: 'mallory', password: PASSWORD})).status, 200, 'the password is the same')
    })

    it('changes no password for a session that ended while others were served', async (): Promise<void> => {
        const accounts: Accounts = await ui.object<Accounts>('accounts')
        const signIn: SignIn = await ui.object<SignIn>('signIn')
        const heidi: Browser = await ui.person('heidi', 'administrator')
        const session: Session = (await ui.object<Sessions>('sessions')).byCookie(heidi.cookie.split('=')[1])!
        const demoted: Promise<void> = (await ui.object<Accounts>('accounts')).setAccess(session.identity.id, {role: 'viewer', namespaces: []})
        const changed: Promise<unknown> = signIn.changePassword(session, PASSWORD, 'another horse battery', '127.0.0.1')
        await assert.rejects(changed, {errno: 'E_SIGN_IN'})
        await demoted
        assert.strictEqual((await ui.browser().enter('/api/session', {username: 'heidi', password: PASSWORD})).body.data.session.identity.role, 'viewer')
    })

    it('counts the guesses at an account, however its name is written', async (): Promise<void> => {
        await ui.person('ivan', 'viewer')
        const guess = (username: string, password: string = 'wrong'): Promise<[number, string | null]> => codes(ui.browser().enter('/api/session', {username: username, password: password}))
        const spellings: string[] = ['ivan', 'IVAN', '\uff49van', 'Iv\u24d0n', '\u2170van']
        for (const name of spellings) assert.deepStrictEqual(await guess(name), [403, 'E_CREDENTIALS'], name)
        for (const name of spellings) assert.deepStrictEqual(await guess(name, PASSWORD), [429, 'E_TOO_MANY_ATTEMPTS'], name)
        assert.deepStrictEqual(await guess('iv\ufe0fan', PASSWORD), [403, 'E_CREDENTIALS'])
        await (await ui.object<Audit>('audit')).written()
        const [file] = readdirSync(`${ui.storage}/audit`)
        const noted: string[] = readFileSync(`${ui.storage}/audit/${file}`, 'utf8').split('\n').filter((line: string): boolean => line.includes('"invalidCredentials"') && line.includes('van'))
        assert.strictEqual(noted.filter((line: string): boolean => line.includes('"name":"ivan"')).length, 5)
        assert.strictEqual(noted.length, 5)
    })

    it('survives a raw handler that fails in the middle of its answer', async (): Promise<void> => {
        const rejected: unknown[] = []
        const note = (reason: unknown): unknown => rejected.push(reason)
        process.on('unhandledRejection', note)
        try {
            //One whose browser leaves in the middle, after which nobody knows its session any more
            const leave = await alice.hold('/api/left', {body: {}}, true)
            await leave()
            for (const method of ['GET', 'POST']) await assert.rejects(alice.send('/api/broken', {method: method, ...(method === 'POST' ? {body: {}} : {})}), /aborted|hang up/)
            await sleep(50)
            assert.deepStrictEqual(rejected, [])
        } finally {
            process.off('unhandledRejection', note)
        }
    })

    it('decides by the permissions of the role, and asks for the password before something dangerous', async (): Promise<void> => {
        const dave: Browser = await ui.person('dave', 'viewer')
        assert.deepStrictEqual((await dave.send('/api/session')).body.data.permissions, ['cluster.view'])
        const refused: Answer = await dave.send('/api/tickets', {method: 'POST', body: {kind: 'channel', target: {type: 'danger'}}})
        assert.deepStrictEqual([refused.status, refused.body.errno, refused.body.params], [403, 'E_FORBIDDEN', {permission: 'cluster.credentials'}])
        //The password was typed a moment ago
        await ticket(alice, 'channel', {type: 'danger'})
        const session = (await ui.object<Sessions>('sessions')).byCookie(alice.cookie.split('=')[1]) as unknown as { confirm(typed: boolean): void }
        session.confirm(false)
        assert.deepStrictEqual(await codes(alice.send('/api/tickets', {method: 'POST', body: {kind: 'channel', target: {type: 'danger'}}})), [403, 'E_CONFIRM'])
        assert.strictEqual((await alice.send('/api/session')).body.data.freshUntil, null)
        assert.deepStrictEqual(await codes(alice.send('/api/session/confirm', {method: 'POST', body: {password: 'wrong'}})), [403, 'E_CREDENTIALS'])
        assert.strictEqual((await alice.send('/api/session/confirm', {method: 'POST', body: {password: PASSWORD}})).status, 200)
        await ticket(alice, 'channel', {type: 'danger'})
    })

    it('lets an administrator look at what takes the password to change', async (): Promise<void> => {
        const frank: Browser = await ui.person('frank', 'operator')
        assert.deepStrictEqual(await codes(frank.send('/api/people')), [403, 'E_FORBIDDEN'])
        mock.timers.enable({apis: ['Date'], now: Date.now() + 11 * 60000})
        try {
            assert.strictEqual((await alice.send('/api/people')).text, 'people')
            assert.deepStrictEqual(await codes(alice.send('/api/people', {method: 'POST', body: {}})), [403, 'E_CONFIRM'])
            await alice.send('/api/session/confirm', {method: 'POST', body: {password: PASSWORD}})
            assert.strictEqual((await alice.send('/api/people', {method: 'POST', body: {}})).text, 'people')
        } finally {
            mock.timers.reset()
        }
    })

    it('opens nothing with a ticket or a link that is too old', async (): Promise<void> => {
        const id: string = await ticket(alice, 'channel', {type: 'echo'})
        const {secret} = (await ui.object<SignIn>('signIn')).createLink()
        const look = (): Promise<[number, string | null]> => codes(ui.browser().send('/api/enter', {method: 'POST', body: {secret: secret, action: 'look'}}))
        const started: number = Date.now()
        assert.deepStrictEqual(await look(), [200, null])
        mock.timers.enable({apis: ['Date'], now: started + 30001})
        try {
            assert.strictEqual(await alice.upgrade(`/api/channel/${id}`), 401)
            assert.deepStrictEqual(await look(), [200, null])
            mock.timers.setTime(started + 15 * 60000 + 1000)
            assert.deepStrictEqual(await look(), [403, 'E_LINK'])
        } finally {
            mock.timers.reset()
        }
    })

    it('lets somebody do nothing but change a password that another person chose', async (): Promise<void> => {
        await (await ui.object<Accounts>('accounts')).create('erin', PASSWORD, 'administrator', {mustChangePassword: true})
        const erin: Browser = ui.browser()
        const {body} = await erin.enter('/api/session', {username: 'erin', password: PASSWORD})
        assert.deepStrictEqual([body.data.session.mustChangePassword, body.data.session.permissions], [true, []])
        assert.deepStrictEqual(await codes(erin.send('/api/k8s/api/v1/pods')), [403, 'E_PASSWORD_CHANGE'])
        assert.deepStrictEqual(await codes(erin.send('/api/tickets', {method: 'POST', body: {kind: 'channel', target: {type: 'echo'}}})), [403, 'E_PASSWORD_CHANGE'])
        assert.strictEqual((await erin.enter('/api/profile/password', {current: PASSWORD, next: 'another horse battery'})).status, 200)
        assert.strictEqual((await erin.send('/api/k8s/api/v1/pods')).status, 200)
        await erin.enter('/api/session', {username: 'erin', password: 'another horse battery'})
        assert.strictEqual((await erin.send('/api/session')).body.data.mustChangePassword, false)
    })

    it('keeps accounts made while others sign in', async (): Promise<void> => {
        const accounts: Accounts = await ui.object<Accounts>('accounts')
        const names: string[] = Array.from({length: 12}, (_value: unknown, index: number): string => `user${index}`)
        let done: boolean = false
        const signingIn: Promise<void> = (async (): Promise<void> => {
            while (!done) await accounts.authenticate('alice', PASSWORD)
        })()
        await Promise.all(names.map((name: string): Promise<unknown> => accounts.create(name, PASSWORD, 'viewer', {mustChangePassword: false})))
        done = true
        await signingIn
        await assert.rejects(accounts.create('user3', PASSWORD, 'administrator', {mustChangePassword: false}), /There is a user user3 already/)
        const file: string = `${ui.storage}/ui/accounts.ldif`
        const kept: string[] = AccountsFile.read(file, readFileSync(file, 'utf8')).map((entry): string => entry.dn.toString())
        for (const name of names) assert.ok(kept.some((dn: string): boolean => dn.startsWith(`uid=${name},`)), name)
    })

    it('notes who did what, and no secret', async (): Promise<void> => {
        await (await ui.object<Audit>('audit')).written()
        const [file] = readdirSync(`${ui.storage}/audit`)
        const text: string = readFileSync(`${ui.storage}/audit/${file}`, 'utf8')
        const entries: Record<string, string>[] = text.trim().split('\n').map((line: string): Record<string, string> => JSON.parse(line))
        const has = (fields: Record<string, string>): void => assert.ok(entries.some((entry): boolean => Object.entries(fields).every(([key, value]): boolean => entry[key] === value)), JSON.stringify(fields))
        has({action: 'session.open', name: 'alice', result: 'done', role: 'administrator', address: '127.0.0.1'})
        has({action: 'session.open', name: 'bob', result: 'done', role: 'viewer'})
        has({action: 'session.end', name: 'alice', reason: 'signedOut'})
        has({action: 'session.end', name: 'carol', reason: 'accessChanged'})
        has({action: 'password.change', name: 'carol', result: 'done'})
        has({action: 'request', name: 'dave', reason: 'E_FORBIDDEN', target: 'POST /api/tickets'})
        has({action: 'session.confirm', name: 'alice', result: 'refused'})
        for (const secret of [PASSWORD, 'another horse battery', 'hunter2', alice.key, alice.cookie.split('=')[1]]) assert.ok(!text.includes(secret))
    })

    it('stops with a WebSocket open', async (): Promise<void> => {
        const socket: Duplex | number = await alice.upgrade(`/api/channel/${await ticket(alice, 'channel', {type: 'echo'})}`)
        assert.ok(typeof socket !== 'number')
        const started: number = Date.now()
        await Promise.all([ui.stop(), closed(socket)])
        assert.ok(Date.now() - started < 3000, `${Date.now() - started} ms`)
        await assert.rejects(alice.send('/health'), /ECONNREFUSED/)
    })
})
