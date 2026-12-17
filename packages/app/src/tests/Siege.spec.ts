import {after, afterEach, before, describe, it} from 'node:test'
import assert from 'node:assert'
import {getEventListeners} from 'node:events'
import {readdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {Agent, type IncomingMessage, request as httpRequest} from 'node:http'
import {Agent as TLSAgent, request as httpsRequest} from 'node:https'
import {type AddressInfo, connect, type Socket} from 'node:net'
import path from 'node:path'
import {PassThrough} from 'node:stream'
import {setTimeout as sleep} from 'node:timers/promises'
import {connect as connectTLS} from 'node:tls'
import {brotliDecompressSync, gunzipSync} from 'node:zlib'
import {WebSocket} from 'ws'
import {endingWith} from '../web/ending.js'
import {UI_DIRECTORY} from '../web/staticPages.js'
import type {Session} from '../web/types.js'
import {type Answer, type Browser, PASSWORD} from './fixtures/Browser.js'
import {FakeKube} from './fixtures/kube/FakeKube.js'
import type {KubeObject} from './fixtures/kube/objects.js'
import {fillSmall} from './fixtures/kube/samples.js'
import {SupervisorProcess} from './fixtures/SupervisorProcess.js'
import {newStorage} from './fixtures/UI.js'

/**
 * The largest file anybody can ask for
 */
const LARGEST: string = readdirSync(UI_DIRECTORY, {recursive: true})
    .map((name): string => String(name))
    .filter((name: string): boolean => name.endsWith('.js'))
    .sort((one: string, other: string): number => statSync(path.join(UI_DIRECTORY, other)).size - statSync(path.join(UI_DIRECTORY, one)).size)[0]

/**
 * What somebody without an account can do to the supervisor, which owns the virtual machines
 */
for (const secure of [false, true]) describe(`The door under siege, over ${secure ? 'HTTPS' : 'HTTP'}`, {timeout: 120000}, (): void => {
    const env: Record<string, string> = {UI_TLS: secure ? 'self' : 'off'}

    const request: typeof httpsRequest = secure ? httpsRequest : httpRequest

    const origin = (): string => `${secure ? 'https' : 'http'}://localhost:${ui.port}`

    let ui: SupervisorProcess

    const sockets: Socket[] = []

    afterEach(async (): Promise<void> => {
        sockets.splice(0).forEach((socket: Socket): unknown => socket.destroy())
        await ui.stop()
    })

    /**
     * Connect, send something, and read nothing unless it is asked for
     */
    const attack = (text: string, read: boolean = false): Promise<Socket> => new Promise((resolve: (socket: Socket) => void): void => {
        const connected = (): void => {
            socket.write(text)
            resolve(socket)
        }
        const socket: Socket = secure
            ? connectTLS({host: '127.0.0.1', port: ui.port, rejectUnauthorized: false, servername: 'localhost'}, connected)
            : connect(ui.port, '127.0.0.1', connected)
        if (!read) socket.pause()
        socket.on('error', (): void => undefined).on('close', (): void => resolve(socket))
        sockets.push(socket)
    })

    const ask = (encoding: string = 'br'): string => `GET /${LARGEST} HTTP/1.1\r\nHost: localhost:${ui.port}\r\nAccept-Encoding: ${encoding}\r\n\r\n`

    const held = (): string => `POST /api/session HTTP/1.1\r\nHost: localhost:${ui.port}\r\nOrigin: ${origin()}\r\nContent-Type: application/json\r\nContent-Length: 100\r\n\r\n{`

    const closed = (socket: Socket): Promise<number> => new Promise((resolve: (time: number) => void): void => {
        const started: number = Date.now()
        if (socket.destroyed) return resolve(0)
        socket.once('close', (): void => resolve(Date.now() - started))
    })

    const memory = async (): Promise<number> => Math.round((await ui.call('process', 'memoryUsage')).rss / 1024 / 1024)

    it('answers one request at a time, and keeps little for who does not read', async (): Promise<void> => {
        ui = await SupervisorProcess.start({env: env})
        const before: number = await memory()
        let most: number = 0
        for (let round: number = 0; round < 8; round++) {
            await Promise.all(Array.from({length: 25}, (): Promise<Socket> => attack(ask().repeat(40))))
            most = Math.max(most, await memory())
        }
        await sleep(500)
        most = Math.max(most, await memory())
        assert.ok(most - before < 150, `${before} MiB, then ${most}`)
        //A connection that asks for the next thing only after it has read the last is left alone, however fast it is
        const agent: Agent = secure ? new TLSAgent({keepAlive: true, maxSockets: 1, rejectUnauthorized: false}) : new Agent({keepAlive: true, maxSockets: 1})
        const ports: Set<number> = new Set()
        for (let count: number = 0; count < 200; count++) {
            const name: string = count % 3 ? 'health' : LARGEST
            const length: number = await new Promise((resolve, reject): void => {
                request({agent: agent, host: '127.0.0.1', port: ui.port, path: `/${name}`, servername: 'localhost', headers: {Host: `localhost:${ui.port}`}}, (response: IncomingMessage): void => {
                    let received: number = 0
                    ports.add((response.socket.address() as AddressInfo).port)
                    response.on('data', (data: Buffer): void => void (received += data.length)).on('end', (): void => resolve(received)).on('error', reject)
                }).on('error', reject).end()
            })
            if (name === LARGEST) assert.strictEqual(length, statSync(path.join(UI_DIRECTORY, LARGEST)).size)
        }
        assert.strictEqual(ports.size, 1)
        agent.destroy()
    })

    it('gives out what was compressed when the pages were built, and compresses nothing itself', async (): Promise<void> => {
        ui = await SupervisorProcess.start({env: env})
        const content: Buffer = readFileSync(path.join(UI_DIRECTORY, LARGEST))
        const get = (encoding: string | undefined, name: string = LARGEST): Promise<{ response: IncomingMessage, body: Buffer }> => new Promise((resolve, reject): void => {
            request({host: '127.0.0.1', port: ui.port, path: `/${name}`, agent: false, rejectUnauthorized: false, servername: 'localhost', headers: {Host: `localhost:${ui.port}`, ...(encoding ? {'Accept-Encoding': encoding} : {})}}, (response: IncomingMessage): void => {
                const chunks: Buffer[] = []
                response.on('data', (data: Buffer): unknown => chunks.push(data)).on('end', (): void => resolve({response: response, body: Buffer.concat(chunks)})).on('error', reject)
            }).on('error', reject).end()
        })
        for (const [accepted, encoding, decode] of [['gzip, deflate, br, zstd', 'br', brotliDecompressSync], ['gzip', 'gzip', gunzipSync], [undefined, undefined, undefined], ['br;q=0, identity', undefined, undefined]] as const) {
            const {response, body} = await get(accepted)
            assert.strictEqual(response.headers['content-encoding'], encoding, accepted)
            assert.match(response.headers['content-type']!, /javascript/)
            assert.strictEqual(response.headers.vary, 'Accept-Encoding')
            assert.match(response.headers['cache-control']!, /immutable/)
            assert.ok((decode ? decode(body) : body).equals(content), accepted)
        }
        const page = await get('br', '')
        assert.strictEqual(page.response.headers['content-encoding'], 'br')
        assert.match(String(page.response.headers['content-security-policy']), /'sha256-/)
        assert.match(brotliDecompressSync(page.body).toString(), /<!DOCTYPE html>/)
        //Neither is a file of its own, nor is anything outside
        for (const name of [`${LARGEST}.br`, '../package.json', '%2e%2e/package.json', '_next', '_next/static']) assert.strictEqual((await get(undefined, name)).response.statusCode, 404, name)
        assert.strictEqual((await get('br', 'api/setup')).response.headers['content-encoding'], undefined)
        //As somebody types it. And no way to another server
        const typed = await get(undefined, 'overview?ns=shop')
        assert.deepStrictEqual([typed.response.statusCode, typed.response.headers.location], [308, '/overview/?ns=shop'])
        for (const name of ['/overview', '/evil.example', '/evil.example/%2e%2e', '\\evil.example', 'none?x=/overview']) assert.strictEqual((await get(undefined, name)).response.statusCode, 404, name)
    })

    it('does not wait for a body that does not come, nor for answers that nobody reads', async (): Promise<void> => {
        const pages: string = newStorage()
        writeFileSync(path.join(pages, 'index.html'), '<html></html>')
        //More than the systems on both sides keep for a connection
        writeFileSync(path.join(pages, 'large.bin'), Buffer.alloc(40 * 1024 * 1024))
        ui = await SupervisorProcess.start({env: env, components: {guard: {publicPatience: 700}, front: {stalled: 1500, pagesDirectory: pages}}})
        const times: number[] = await Promise.all([
            attack(held(), true).then(closed),
            //A byte now and then
            attack(held(), true).then((socket: Socket): Promise<number> => {
                const timer: NodeJS.Timeout = setInterval((): unknown => socket.writable && socket.write(' '), 200)
                return closed(socket).finally((): void => clearInterval(timer))
            })
        ])
        for (const time of times) assert.ok(time >= 600 && time < 1300, times.join())
        assert.strictEqual(await ui.call('front', 'connections'), 0)
        await attack(`GET /large.bin HTTP/1.1\r\nHost: localhost:${ui.port}\r\n\r\n`)
        const started: number = Date.now()
        await sleep(300)
        assert.strictEqual(await ui.call('front', 'connections'), 1)
        while (await ui.call('front', 'connections')) {
            assert.ok(Date.now() - started < 6000, 'it is still held')
            await sleep(100)
        }
        rmSync(pages, {recursive: true})
    })

    it('stays open for everybody while somebody takes all the places', async (): Promise<void> => {
        ui = await SupervisorProcess.start({env: env})
        const alice: Browser = await ui.administrator()
        const secret: string = await ui.link()
        //On a connection of hers, which stays open
        const followed: Socket = await attack(`POST /api/session/active HTTP/1.1\r\nHost: localhost:${ui.port}\r\nOrigin: ${origin()}\r\nCookie: ${alice.cookie}\r\nX-K3nest-Key: ${alice.key}\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{`, true)
        await sleep(200)
        for (let round: number = 0; round < 24; round++) {
            await Promise.all(Array.from({length: 50}, (): Promise<Socket> => attack(held())))
            if (round % 6 === 5) {
                assert.strictEqual((await alice.send('/api/session')).status, 200, `after ${(round + 1) * 50} connections`)
                assert.strictEqual((await ui.browser().send('/api/setup')).status, 200)
            }
        }
        assert.ok(!followed.destroyed, 'the connection of somebody who is signed in')
        assert.strictEqual((await ui.browser().enter('/api/enter', {secret: secret, action: 'emergency'})).status, 200, 'the link')
        //Counted in the supervisor: somebody who does not read does not see either that the connection has ended
        const kept: number = (await ui.call('process', 'getActiveResourcesInfo') as string[]).filter((resource: string): boolean => /^(TCP|TLS)S/.test(resource) && !/Server/.test(resource)).length
        assert.ok(kept >= 300 && kept <= 420, String(kept))
        const lines: number = ui.output.split('\n').filter((line: string): boolean => /Management UI: full, with \d+ connections.*127\.0\.0\.1/.test(line)).length
        assert.strictEqual(lines, 1, 'one line, not one for each')
    })
})

/**
 * What somebody can do to everybody else who may look at the cluster, but change nothing
 */
describe('The gateway under siege', {timeout: 60000}, (): void => {
    const PODS: string = '/api/v1/namespaces/shop/pods'

    const storage: string = newStorage()

    let kube: FakeKube

    let ui: SupervisorProcess

    let alice: Browser

    /**
     * Several sessions of one person
     */
    const vic: Browser[] = []

    /**
     * Somebody else, who is no administrator either
     */
    let wanda: Browser

    const open = async (browser: Browser): Promise<WebSocket | string> => {
        const {status, body} = await browser.send('/api/tickets', {method: 'POST', body: {kind: 'channel', target: {type: 'live'}}})
        if (status !== 200) return body.errno!
        const socket: WebSocket = new WebSocket(`wss://127.0.0.1:${ui.port}/api/channel/${body.data.ticket}`, [], {rejectUnauthorized: false, origin: browser.origin, headers: {Cookie: browser.cookie, Host: `localhost:${ui.port}`}})
        socket.on('error', (): void => undefined)
        await new Promise((resolve): unknown => socket.on('open', resolve).on('close', resolve))
        return socket
    }

    before(async (): Promise<void> => {
        kube = await new FakeKube().start()
        fillSmall(kube)
        writeFileSync(`${storage}/kubeconfig`, kube.kubeconfig)
        ui = await SupervisorProcess.start({storage: storage, kube: {address: '127.0.0.1', port: kube.port, kubeconfig: `${storage}/kubeconfig`}})
        alice = await ui.administrator()
        vic.push(await ui.person('vic', 'viewer'))
        wanda = await ui.person('wanda', 'viewer')
        for (let count: number = 0; count < 3; count++) {
            const browser: Browser = ui.browser()
            await browser.enter('/api/session', {username: 'vic', password: PASSWORD})
            vic.push(browser)
        }
        while ((await alice.send(`/api/k8s${PODS}`)).status !== 200) await sleep(50)
    })

    after(async (): Promise<void> => {
        await ui.stop()
        await kube.stop()
    })

    it('gives one person their part only, in however many sessions', async (): Promise<void> => {
        const opened: (WebSocket | string)[] = []
        for (let count: number = 0; count < 20; count++) opened.push(await open(vic[count % vic.length]))
        const channels: WebSocket[] = opened.filter((one): one is WebSocket => typeof one !== 'string')
        assert.deepStrictEqual([channels.length, opened.filter((one): boolean => one === 'E_LIMIT').length], [12, 8])
        const ends: string[] = []
        for (const channel of channels) {
            channel.on('message', (data: Buffer): void => void (/"end"/.test(String(data)) && ends.push(String(data))))
            for (let id: number = 1; id <= 50; id++) channel.send(JSON.stringify({op: 'watch', id: id, path: PODS, from: kube.objects.version}))
        }
        await sleep(1000)
        assert.strictEqual(ends.length, 12 * 50 - 200, 'the watches')
        //Everybody else goes on
        for (const [browser, name] of [[alice, 'late'], [wanda, 'later']] as const) {
            const followed: WebSocket | string = await open(browser)
            assert.ok(typeof followed !== 'string', String(followed))
            channels.push(followed)
            const told: Promise<string> = new Promise((resolve): unknown => followed.on('message', (data: Buffer): void => void (/ADDED|"end"/.test(String(data)) && resolve(String(data)))))
            followed.send(JSON.stringify({op: 'watch', id: 1, path: PODS, from: kube.objects.version}))
            await sleep(100)
            kube.objects.put({apiVersion: 'v1', kind: 'Pod', metadata: {name: name, namespace: 'shop'}} as KubeObject)
            assert.match(await told, new RegExp(`"${name}"`))
        }
        for (const channel of channels) channel.terminate()
    })

    it('lets an administrator read Secrets whatever somebody else makes it write down', async (): Promise<void> => {
        const secrets: string = '/api/k8s/api/v1/namespaces/shop/secrets'
        const secret: string = `${secrets}/${JSON.parse((await alice.send(secrets)).text).rows[0].cells[0]}`
        assert.strictEqual((await alice.send(secret)).status, 200)
        const logged: number = ui.output.length
        for (const ask of [
            (browser: Browser): Promise<Answer> => browser.send(secret),
            (browser: Browser): Promise<Answer> => browser.send('/api/k8s/apis/authentication.k8s.io/v1/selfsubjectreviews', {method: 'POST', body: {apiVersion: 'authentication.k8s.io/v1', kind: 'SelfSubjectReview'}}),
            (browser: Browser): Promise<Answer> => browser.send('/api/k8s/api/v1/namespaces/shop/configmaps', {method: 'POST', body: {metadata: {name: 'x'}}})
        ]) {
            let going: boolean = true
            const statuses: Set<number> = new Set()
            const flood: Promise<unknown> = Promise.all(Array.from({length: 30}, async (_value: unknown, index: number): Promise<void> => {
                while (going) statuses.add((await ask(vic[index % vic.length])).status)
            }))
            for (let count: number = 0; count < 20; count++) {
                assert.strictEqual((await alice.send(secret)).status, 200)
                await sleep(30)
            }
            going = false
            await flood
            assert.ok([...statuses].every((status: number): boolean => [201, 403].includes(status)), [...statuses].join())
        }
        await ui.call('audit', 'written')
        const lines: string[] = ui.output.slice(logged).split('\n').filter((line: string): boolean => line.includes('"name":"vic"'))
        assert.ok(lines.length <= 42, `${lines.length} lines in the log of the container`)
const readings: number = ui.output.slice(logged).split('\n').filter((line: string): boolean => /"kube\.secret\.read","result":200,.*"name":"alice"/.test(line)).length
        assert.ok(readings >= 60 && readings <= 61, `${readings} of the 60 readings of the administrator`)
    })

    it('does not ask Kubernetes as often as somebody likes', async (): Promise<void> => {
        const [{metadata: {name}}] = kube.objects.list(kube.objects.type('', 'v1', 'pods')!, 'shop')
        const reviews = (): number => kube.requests.filter(({url}): boolean => url.includes('selfsubjectaccessreviews')).length
        const before: number = reviews()
        const statuses: number[] = []
        for (let round: number = 0; round < 10; round++) statuses.push(...await Promise.all(Array.from({length: 40}, async (_value: unknown, index: number): Promise<number> => (await vic[index % vic.length].send('/api/tickets', {
            method: 'POST', body: {kind: 'channel', target: {type: 'kube', path: `${PODS}/${name}/log?follow=true`}}
        })).status)))
        assert.deepStrictEqual([...new Set(statuses)].sort(), [200, 429])
        //40 for each of the sessions, and what was on the way at the same time
        assert.ok(reviews() - before <= 240, `${reviews() - before} questions`)
        assert.strictEqual((await alice.send('/api/tickets', {method: 'POST', body: {kind: 'channel', target: {type: 'live'}}})).status, 200)
    })

    it('leaves nothing behind at a session for each request', (): void => {
        const session: AbortController = new AbortController()
        for (let count: number = 0; count < 5; count++) {
            const stream: PassThrough = new PassThrough()
            const signal: AbortSignal = endingWith({signal: session.signal} as Session, stream)
            assert.strictEqual(getEventListeners(session.signal, 'abort').length, 1)
            assert.strictEqual(signal.aborted, false)
            stream.emit('close')
            assert.strictEqual(signal.aborted, true)
            assert.strictEqual(getEventListeners(session.signal, 'abort').length, 0)
        }
        const signal: AbortSignal = endingWith({signal: session.signal} as Session, new PassThrough())
        session.abort('signedOut')
        assert.strictEqual(signal.reason, 'signedOut')
    })
})
