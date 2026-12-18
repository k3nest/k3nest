import {after, afterEach, before, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import https from 'node:https'
import {createServer, type IncomingMessage, type Server, type ServerResponse} from 'node:http'
import {existsSync, mkdtempSync, readFileSync, rmSync, statSync} from 'node:fs'
import type {AddressInfo} from 'node:net'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {AUTHORITY, tailnetExportOf, type TailnetSettings, type TailnetView} from 'shared/tailnet'
import {createAuthority, createServerCertificate} from '../lib/certificates.js'
import type {Router, RouterStatus} from '../components/Tailnet.js'
import {Tailnet} from '../components/Tailnet.js'
import {Headscale} from '../lib/headscale.js'

const KEY: string = 'hskey-api-AbCdEfGh-0123456789abcdefghijklmnop'

/**
 * headscale as far as k3nest asks it: a key, its expiry, the policy and the members
 */
class FakeHeadscale {
    public server: Server

    public url: string = ''

    public expiration: string = new Date(Date.now() + 90 * 86400_000).toISOString()

    public policy: string | null = null

    public members: Record<string, unknown>[] = []

    public seen: { method: string, path: string, authorization?: string }[] = []

    constructor() {
        this.server = createServer((request: IncomingMessage, response: ServerResponse): void => this.answer(request, response))
    }

    public async listen(): Promise<void> {
        await new Promise<void>((resolve: () => void): void => void this.server.listen(0, '127.0.0.1', resolve))
        this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`
    }

    protected answer(request: IncomingMessage, response: ServerResponse): void {
        this.seen.push({method: request.method!, path: request.url!, ...(request.headers.authorization ? {authorization: request.headers.authorization} : {})})
        const send = (status: number, body: unknown): void => {
            response.writeHead(status, {'content-type': 'application/json'})
            response.end(JSON.stringify(body))
        }
        if (request.url === '/version') return send(200, {version: 'v0.29.8'})
        if (request.headers.authorization !== `Bearer ${KEY}`) return send(401, {code: 16, message: 'Unauthorized'})
        if (request.url === '/api/v1/apikey' && request.method === 'POST') return send(200, {apiKey: 'hskey-api-another-0123456789abcdefgh'})
        if (request.url === '/api/v1/apikey') return send(200, {apiKeys: [{id: '1', prefix: 'hskey-api-AbCdEfGh-***', expiration: this.expiration}]})
        if (request.url === '/api/v1/policy') return this.policy === null ? send(500, {code: 2, message: 'reading policy from path "": open : no such file or directory'}) : send(200, {policy: this.policy})
        if (request.url === '/api/v1/node') return send(200, {nodes: this.members})
        send(404, {message: 'Not Found'})
    }
}

class FakeRouter implements Router {
    public joined: { settings: TailnetSettings, fresh: boolean }[] = []

    public left: number = 0

    public refuse: Error | undefined

    #status: RouterStatus | undefined

    public async join(settings: TailnetSettings, _server: Headscale, fresh: boolean): Promise<RouterStatus> {
        this.joined.push({settings, fresh})
        if (this.refuse) throw this.refuse
        this.#status = {address: '100.64.0.1', nodeKey: 'nodekey:router', online: true, hostname: `${settings.name}-router`, advertised: ['10.89.0.0/24'], approved: ['10.89.0.0/24'], relays: [{code: 'home', name: 'Home', official: false}]}
        return this.#status
    }

    public async leave(): Promise<void> {
        this.left++
        this.#status = undefined
    }

    public nodes: string[] = []

    public members(): string[] {
        return this.nodes
    }

    public moved: readonly string[] | undefined

    public ranges(): { machines: string, pods: string } {
        return {machines: '10.89.0.0/24', pods: '10.42.0.0/16'}
    }

    public own(): ReadonlySet<string> {
        return new Set(['nodekey:router'])
    }

    public movable(): boolean {
        return !this.nodes.length
    }

    public async move(taken: readonly string[]): Promise<void> {
        this.moved = taken
    }

    public status(): RouterStatus | undefined {
        return this.#status
    }
}

describe('The network of the external nodes', (): void => {
    const headscale: FakeHeadscale = new FakeHeadscale()
    let directory: string
    let container: Container
    const signal: AbortSignal = new AbortController().signal

    async function open(router?: Router): Promise<Tailnet> {
        container = new Container()
        await container.registerNamed('log', Logger, {level: 'silent'})
        const tailnet: Tailnet = await container.set(Tailnet, {directory: directory})
        if (router) tailnet.attach(router)
        return tailnet
    }

    async function settled(tailnet: Tailnet): Promise<TailnetView> {
        for (let attempt: number = 0; attempt < 100 && tailnet.view().state === 'joining'; attempt++) await sleep(10)
        return tailnet.view()
    }

    before(async (): Promise<void> => headscale.listen())
    after((): void => void headscale.server.close())
    beforeEach((): void => {
        directory = mkdtempSync(path.join(tmpdir(), 'k3n-tailnet-'))
        headscale.policy = null
        headscale.members = []
        headscale.seen = []
    })
    afterEach(async (): Promise<void> => {
        await container?.destroy()
        rmSync(directory, {recursive: true, force: true})
    })

    it('keeps the ranges of the clusters in one network apart', async (): Promise<void> => {
        //Another cluster, which is off, and somebody who offers the whole internet
        headscale.members = [
            {id: '1', name: 'shop-router', nodeKey: 'nodekey:other', online: false, availableRoutes: ['10.89.0.0/24', '10.42.1.0/24'], approvedRoutes: []},
            {id: '2', name: 'exit', nodeKey: 'nodekey:exit', online: true, availableRoutes: ['0.0.0.0/0', '::/0'], approvedRoutes: ['0.0.0.0/0']},
            {id: '3', name: 'k3nest-router', nodeKey: 'nodekey:router', online: true, availableRoutes: ['10.42.0.0/24'], approvedRoutes: []}
        ]
        const router: FakeRouter = new FakeRouter()
        const tailnet: Tailnet = await open(router)
        const settings = {url: headscale.url, name: 'k3nest'}
        const free = await tailnet.test(settings, KEY, signal)
        assert.deepStrictEqual([free.usable, free.findings.find(({code}) => code === 'TAILNET_RANGE_MOVES')?.params], [true, {ranges: '10.89.0.0/24, 10.42.1.0/24'}])
        assert.strictEqual(router.moved, undefined, 'a test changes nothing')
        await tailnet.set(settings, KEY, signal)
        assert.deepStrictEqual(router.moved, ['10.89.0.0/24', '10.42.1.0/24'])
        await settled(tailnet)
        await tailnet.forget()
        //With nodes the ranges are fixed
        router.nodes = ['node1']
        const fixed = await tailnet.test(settings, KEY, signal)
        assert.deepStrictEqual([fixed.usable, fixed.findings.some(({code, level}) => code === 'TAILNET_RANGE_TAKEN' && level === 'blocker')], [false, true])
    })

    it('gives out what connects another k3nest, with a key of its own', async (): Promise<void> => {
        const tailnet: Tailnet = await open(new FakeRouter())
        await assert.rejects(tailnet.export(signal), {errno: 'E_TAILNET_UNSET'})
        await tailnet.set({url: headscale.url, name: 'k3nest'}, KEY, signal)
        const made = await tailnet.export(signal)
        assert.deepStrictEqual(made, {headscale: headscale.url, key: 'hskey-api-another-0123456789abcdefgh'})
        assert.deepStrictEqual(tailnetExportOf(JSON.stringify(made)), made)
        for (const wrong of ['', '{}', JSON.stringify({...made, key: 'x y'}), JSON.stringify({...made, certificate: 'none'}), JSON.stringify({...made, headscale: 'file:///etc'})]) assert.strictEqual(tailnetExportOf(wrong), undefined, wrong)
        await settled(tailnet)
    })

    it('trusts the certificate of a server only with its authority', async (): Promise<void> => {
        const authority = await createAuthority(['127.0.0.1'], directory)
        const own = await createServerCertificate(authority, ['127.0.0.1'], directory, 3640)
        const server = https.createServer({cert: own.pem, key: own.pem}, (_request, response): void => void response.end('{"version":"v0.29.8"}'))
        await new Promise<void>((resolve: () => void): void => void server.listen(0, '127.0.0.1', resolve))
        const url: string = `https://127.0.0.1:${(server.address() as AddressInfo).port}`
        try {
            await assert.rejects(new Headscale(url, KEY).version(), {errno: 'E_CONTROL_SERVER', status: 0})
            assert.strictEqual(await new Headscale(url, KEY, authority.certificate.toString()).version(), 'v0.29.8')
            assert.match(authority.certificate.toString(), AUTHORITY)
        } finally {
            server.close()
        }
    })

    it('tests the server and the key, changing nothing', async (): Promise<void> => {
        const tailnet: Tailnet = await open(new FakeRouter())
        const good = await tailnet.test({url: headscale.url, name: 'k3nest'}, KEY, signal)
        assert.ok(good.usable)
        assert.deepStrictEqual(good.findings.map(({code}) => code), ['TAILNET_SERVER', 'TAILNET_KEY_VALID', 'TAILNET_POLICY_NONE'])
        assert.strictEqual(good.findings[0]!.params!.version, 'v0.29.8')
        const refused = await tailnet.test({url: headscale.url, name: 'k3nest'}, 'hskey-api-wrong-0123456789abcdef', signal)
        assert.ok(!refused.usable)
        assert.ok(refused.findings.some(({code, level}) => code === 'TAILNET_KEY_REFUSED' && level === 'blocker'))
        const nowhere = await tailnet.test({url: 'http://127.0.0.1:9', name: 'k3nest'}, KEY, signal)
        assert.deepStrictEqual(nowhere.findings.map(({code}) => code), ['TAILNET_SERVER_UNREACHABLE'])
        assert.ok(!existsSync(path.join(directory, 'settings.json')) && !existsSync(path.join(directory, 'api-key')), 'nothing kept')
        assert.ok(headscale.seen.every(({method}) => method === 'GET'), 'nothing asked of the server that changes it')
    })

    it('warns of a key that ends soon, a policy without the tag, and a router of the same name', async (): Promise<void> => {
        const tailnet: Tailnet = await open(new FakeRouter())
        headscale.expiration = new Date(Date.now() + 3 * 86400_000).toISOString()
        headscale.policy = '{"acls": [{"action": "accept", "src": ["*"], "dst": ["*:*"]}]}'
        headscale.members = [{id: '4', name: 'k3nest-router', givenName: 'k3nest-router', nodeKey: 'nodekey:other'}]
        const test = await tailnet.test({url: headscale.url, name: 'k3nest'}, KEY, signal)
        headscale.expiration = new Date(Date.now() + 90 * 86400_000).toISOString()
        assert.ok(test.usable, 'warnings only')
        assert.deepStrictEqual(test.findings.filter(({level}) => level === 'warning').map(({code}) => code), ['TAILNET_KEY_ENDING', 'TAILNET_POLICY_TAG', 'TAILNET_NAME_TAKEN'])
    })

    it('cannot be used where there is no router', async (): Promise<void> => {
        const tailnet: Tailnet = await open()
        const test = await tailnet.test({url: headscale.url, name: 'k3nest'}, KEY, signal)
        assert.ok(!test.usable)
        assert.ok(test.findings.some(({code}) => code === 'TAILNET_NO_ROUTER'))
        await assert.rejects(tailnet.set({url: headscale.url, name: 'k3nest'}, KEY, signal), /cannot be used/)
        assert.strictEqual(tailnet.view().routing, false)
    })

    it('keeps the key where only root reads it, never tells it, and joins', async (): Promise<void> => {
        const router: FakeRouter = new FakeRouter()
        const tailnet: Tailnet = await open(router)
        let vouched: number = 0
        await tailnet.set({url: headscale.url, name: 'k3nest'}, KEY, signal, (): void => void vouched++)
        assert.strictEqual(vouched, 1)
        const keyFile: string = path.join(directory, 'api-key')
        assert.strictEqual(readFileSync(keyFile, 'utf8'), KEY)
        assert.strictEqual(statSync(keyFile).mode & 0o777, 0o600)
        const view: TailnetView = await settled(tailnet)
        assert.strictEqual(view.state, 'on')
        assert.ok(view.ready)
        assert.deepStrictEqual(view.router, {hostname: 'k3nest-router', online: true, address: '100.64.0.1'})
        assert.deepStrictEqual(router.joined.map(({fresh}) => fresh), [true])
        assert.ok(!JSON.stringify(view).includes(KEY.slice(10)), 'the key is not in the view')
        //Again after a restart: with what was kept, as the same member
        await container.destroy()
        const again: FakeRouter = new FakeRouter()
        const reopened: Tailnet = await open(again)
        assert.deepStrictEqual(reopened.settings, {url: headscale.url, name: 'k3nest'})
        reopened.resume()
        assert.strictEqual((await settled(reopened)).state, 'on')
        assert.deepStrictEqual(again.joined.map(({fresh}) => fresh), [false])
        //A new key alone changes nothing of the membership
        await reopened.set({url: headscale.url, name: 'k3nest'}, undefined, signal)
        await settled(reopened)
        assert.strictEqual(again.left, 0)
        assert.strictEqual(readFileSync(keyFile, 'utf8'), KEY, 'the key that was kept')
    })

    it('says why it could not join, and tries again when asked', async (): Promise<void> => {
        const router: FakeRouter = new FakeRouter()
        router.refuse = new Error('The control server gives the relays of Tailscale (nyc)')
        const tailnet: Tailnet = await open(router)
        await tailnet.set({url: headscale.url, name: 'k3nest'}, KEY, signal)
        const failed: TailnetView = await settled(tailnet)
        assert.strictEqual(failed.state, 'failed')
        assert.match(failed.failure!.raw ?? '', /relays of Tailscale/)
        assert.ok(!failed.ready)
        router.refuse = undefined
        tailnet.retry()
        assert.strictEqual((await settled(tailnet)).state, 'on')
    })

    it('sends the key it keeps to no other server', async (): Promise<void> => {
        const tailnet: Tailnet = await open(new FakeRouter())
        await tailnet.set({url: headscale.url, name: 'k3nest'}, KEY, signal)
        await settled(tailnet)
        const other: FakeHeadscale = new FakeHeadscale()
        await other.listen()
        try {
            const test = await tailnet.test({url: other.url, name: 'k3nest'}, undefined, signal)
            assert.ok(!test.usable)
            assert.ok(test.findings.some(({code}) => code === 'TAILNET_KEY_MISSING'))
            await assert.rejects(tailnet.set({url: other.url, name: 'k3nest'}, undefined, signal), /cannot be used/)
            assert.ok(other.seen.length > 0, 'it was asked')
            assert.ok(other.seen.every(({authorization}) => authorization === undefined), 'never with the key')
            assert.strictEqual(tailnet.settings!.url, headscale.url, 'nothing changed')
        } finally {
            other.server.close()
        }
    })

    it('leaves and forgets the settings and the key', async (): Promise<void> => {
        const router: FakeRouter = new FakeRouter()
        const tailnet: Tailnet = await open(router)
        await tailnet.set({url: headscale.url, name: 'k3nest'}, KEY, signal)
        await settled(tailnet)
        const view: TailnetView = await tailnet.forget()
        assert.strictEqual(view.state, 'off')
        assert.strictEqual(view.settings, null)
        assert.strictEqual(router.left, 1)
        assert.ok(!existsSync(path.join(directory, 'api-key')))
        assert.ok(!existsSync(path.join(directory, 'settings.json')))
    })

    it('neither leaves nor changes while external nodes are in it', async (): Promise<void> => {
        const router: FakeRouter = new FakeRouter()
        const tailnet: Tailnet = await open(router)
        await tailnet.set({url: headscale.url, name: 'k3nest'}, KEY, signal)
        await settled(tailnet)
        router.nodes = ['lan-box']
        await assert.rejects(tailnet.forget(), {errno: 'E_TAILNET_IN_USE'})
        await assert.rejects(tailnet.set({url: headscale.url, name: 'home-lab'}, undefined, signal), /TAILNET_IN_USE/)
        //Another certificate would make the container leave and join again
        await assert.rejects(tailnet.set({url: headscale.url, name: 'k3nest', authority: (await createAuthority(['127.0.0.1'], directory)).certificate.toString()}, undefined, signal), /TAILNET_IN_USE|UNREACHABLE/)
        assert.strictEqual(router.left, 0)
        assert.strictEqual(tailnet.view().state, 'on')
        assert.deepStrictEqual(tailnet.view().nodes, ['lan-box'])
        //A new key for the same network is no change of it
        await tailnet.set({url: headscale.url, name: 'k3nest'}, KEY, signal)
        assert.strictEqual((await settled(tailnet)).state, 'on')
        assert.strictEqual(router.left, 0)
    })

    it('finds a name by itself that no other cluster has there, and keeps it', async (): Promise<void> => {
        const tailnet: Tailnet = await open(new FakeRouter())
        headscale.members = [{id: '1', name: 'k3nest-router', givenName: 'k3nest-router', nodeKey: 'nodekey:another', tags: ['tag:k3nest']}, {id: '2', name: 'lan-box', givenName: 'lan-box', nodeKey: 'nodekey:box', tags: ['tag:k3nest-2']}]
        await tailnet.set({url: headscale.url}, KEY, signal)
        assert.strictEqual((await settled(tailnet)).settings!.name, 'k3nest-3')
        //The others have left: it stays what it is
        headscale.members = []
        await tailnet.set({url: headscale.url}, KEY, signal)
        assert.strictEqual((await settled(tailnet)).settings!.name, 'k3nest-3')
    })

    it('leaves the old network before it joins another', async (): Promise<void> => {
        const router: FakeRouter = new FakeRouter()
        const tailnet: Tailnet = await open(router)
        await tailnet.set({url: headscale.url, name: 'k3nest'}, KEY, signal)
        await settled(tailnet)
        await tailnet.set({url: headscale.url, name: 'home-lab'}, undefined, signal)
        assert.strictEqual((await settled(tailnet)).router!.hostname, 'home-lab-router')
        assert.strictEqual(router.left, 1)
        assert.deepStrictEqual(router.joined.map(({settings, fresh}) => [settings.name, fresh]), [['k3nest', true], ['home-lab', true]])
    })
})
