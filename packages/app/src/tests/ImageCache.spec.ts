import {after, before, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {createHash} from 'node:crypto'
import {existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync} from 'node:fs'
import {createServer, type IncomingMessage, request, type Server, type ServerResponse} from 'node:http'
import type {AddressInfo} from 'node:net'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {ImageCache} from '../components/ImageCache.js'

const PORT: number = Number(process.env.TEST_CACHE_PORT ?? 18071)
const digestOf = (body: string | Buffer): string => `sha256:${createHash('sha256').update(body).digest('hex')}`

const INDEX: string = JSON.stringify({schemaVersion: 2, mediaType: 'application/vnd.oci.image.index.v1+json', manifests: []})
const MANIFEST_TYPE: string = 'application/vnd.oci.image.index.v1+json'
const LAYER: Buffer = Buffer.alloc(3000, 'layer')
const OTHER: Buffer = Buffer.alloc(3000, 'other')
const WRONG: Buffer = Buffer.alloc(100, 'wrong')
const WRONG_DIGEST: string = `sha256:${'0'.repeat(64)}`

interface Seen {
    host: string
    method: string
    url: string
    authorization?: string
}

/**
 * Registries as the real ones answer an anonymous client: a token for anybody, blobs at another host that refuses tokens, and a
 * repository that has moved to another registry with tokens of its own, as registry.k8s.io does
 */
class Registries {
    public readonly seen: Seen[] = []
    public down: boolean = false
    public slowBlob: boolean = false
    protected readonly servers: Server[] = []
    public ports: { a: number, b: number, cdn: number } = {a: 0, b: 0, cdn: 0}

    public async start(): Promise<this> {
        for (const name of ['a', 'b', 'cdn'] as const) {
            const server: Server = createServer((request: IncomingMessage, response: ServerResponse): void => this.answer(name, request, response))
            await new Promise<void>((resolve: () => void): void => void server.listen(0, '127.0.0.1', resolve))
            this.ports[name] = (server.address() as AddressInfo).port
            this.servers.push(server)
        }
        return this
    }

    public async stop(): Promise<void> {
        await Promise.all(this.servers.map((server: Server): Promise<void> => new Promise<void>((resolve: () => void): void => {
            server.closeAllConnections()
            server.close((): void => resolve())
        })))
    }

    protected answer(host: 'a' | 'b' | 'cdn', request: IncomingMessage, response: ServerResponse): void {
        const url: string = request.url ?? '/'
        this.seen.push({host: host, method: request.method ?? '', url: url, ...(request.headers.authorization ? {authorization: request.headers.authorization} : {})})
        if (this.down) return void response.writeHead(503).end()
        const base: string = `http://127.0.0.1:${this.ports[host]}`
        if (host === 'cdn') {
            //Signed addresses: a token sent along is refused, as S3 does
            if (request.headers.authorization) return void response.writeHead(400).end('no tokens here')
            const body: Buffer | undefined = {layer: LAYER, other: OTHER, wrong: WRONG}[url.split('?')[0].slice(6)]
            if (!body) return void response.writeHead(404).end()
            response.writeHead(200, {'Content-Length': body.length})
            if (this.slowBlob) return void setTimeout((): void => void response.end(body), 300)
            return void response.end(body)
        }
        if (url.startsWith('/token')) {
            const scope: string = new URL(url, base).searchParams.get('scope') ?? ''
            if (scope.includes('private')) return void response.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify({token: `${host}-anonymous-no-rights`}))
            return void response.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify({token: `${host}-token`, expires_in: 300}))
        }
        if (request.headers.authorization !== `Bearer ${host}-token`) {
            return void response.writeHead(401, {'WWW-Authenticate': `Bearer realm="${base}/token",service="${host}"`}).end()
        }
        const path: string = url.split('?')[0]
        if (host === 'a' && path.startsWith('/v2/moved/')) return void response.writeHead(307, {Location: `http://127.0.0.1:${this.ports.b}${path.replace('/v2/moved/', '/v2/elsewhere/moved/')}`}).end()
        if (path.includes('/manifests/')) {
            const reference: string = path.split('/manifests/')[1]
            if (reference !== 'v1' && reference !== digestOf(INDEX)) return void response.writeHead(404).end()
            response.writeHead(200, {'Content-Type': MANIFEST_TYPE, 'Content-Length': Buffer.byteLength(INDEX), 'Docker-Content-Digest': digestOf(INDEX)})
            return void response.end(request.method === 'HEAD' ? undefined : INDEX)
        }
        if (path.includes('/blobs/')) {
            const digest: string = path.split('/blobs/')[1]
            const name: string | undefined = digest === digestOf(LAYER) ? 'layer' : digest === digestOf(OTHER) ? 'other' : digest === WRONG_DIGEST ? 'wrong' : undefined
            if (!name) return void response.writeHead(404).end()
            return void response.writeHead(307, {Location: `http://127.0.0.1:${this.ports.cdn}/data/${name}?signature=x`}).end()
        }
        response.writeHead(404).end()
    }
}

describe('The image cache', (): void => {
    const directory: string = mkdtempSync(path.join(tmpdir(), 'k3nest-cache-'))
    const root: string = path.join(directory, 'images')
    let registries: Registries
    let container: Container
    let cache: ImageCache

    //A connection of its own each time, as the cache is started again in between
    const ask = (url: string, method: string = 'GET'): Promise<{ status: number, body: Buffer, type: string | null, digest: string | null, length: string | null }> => new Promise((resolve, reject): void => {
        const call = request({host: '127.0.0.1', port: PORT, path: url, method: method, agent: false, headers: {Accept: `${MANIFEST_TYPE}, application/vnd.oci.image.manifest.v1+json`}}, (answer: IncomingMessage): void => {
            const chunks: Buffer[] = []
            answer.on('data', (chunk: Buffer): void => void chunks.push(chunk))
            answer.on('error', reject)
            answer.on('end', (): void => {
                const header = (name: string): string | null => (answer.headers[name] as string | undefined) ?? null
                resolve({status: answer.statusCode ?? 0, body: Buffer.concat(chunks), type: header('content-type'), digest: header('docker-content-digest'), length: header('content-length')})
            })
        })
        call.on('error', reject).end()
    })
    const upstream = (host?: string): Seen[] => registries.seen.filter((one: Seen): boolean => !host || one.host === host)
    const launch = async (limit: number = 1024 * 1024): Promise<void> => {
        container = new Container()
        await container.registerNamed('log', Logger, {level: 'error'})
        cache = await container.set(ImageCache, {
            //Not strict: macOS cannot refuse the connections of the other interfaces
            interfaceName: process.platform === 'linux' ? 'lo' : 'lo0', port: PORT, root: root, logFile: path.join(directory, 'image-cache.log'), limit: limit, strict: false, secure: false,
            registries: [{name: 'a.test', url: `http://127.0.0.1:${registries.ports.a}`}], answerTimeout: 3000, stallTimeout: 3000
        })
    }

    before(async (): Promise<void> => {
        registries = await new Registries().start()
        await launch()
    })

    beforeEach((): void => {
        registries.seen.length = 0
        registries.down = false
        registries.slowBlob = false
    })

    after(async (): Promise<void> => {
        await container.destroy()
        await registries.stop()
        rmSync(directory, {recursive: true})
    })

    it('answers as a registry, for the registries it is given only', async (): Promise<void> => {
        assert.deepStrictEqual([(await ask('/v2/')).status, (await ask('/v2/')).body.toString()], [200, '{}'])
        const elsewhere = await ask('/v2/lib/app/manifests/v1?ns=docker.io')
        assert.strictEqual(elsewhere.status, 404)
        assert.match(elsewhere.body.toString(), /MANIFEST_UNKNOWN/)
        for (const url of ['/v2/../etc/manifests/v1?ns=a.test', '/v2/lib/app/manifests/v1?ns=127.0.0.1:1', '/v2/lib/app/tags/list?ns=a.test']) assert.strictEqual((await ask(url)).status, 404, url)
        assert.strictEqual((await ask('/v2/lib/app/manifests/v1?ns=a.test', 'DELETE')).status, 405)
        assert.deepStrictEqual(upstream(), [], 'no registry was asked')
    })

    it('keeps a manifest, and asks again for its tag only after a while', async (): Promise<void> => {
        const first = await ask('/v2/lib/app/manifests/v1?ns=a.test')
        assert.deepStrictEqual([first.status, first.body.toString(), first.type, first.digest, first.length], [200, INDEX, MANIFEST_TYPE, digestOf(INDEX), String(Buffer.byteLength(INDEX))])
        //The tag with a HEAD, which Docker Hub does not count; the manifest with a GET by its digest, once
        assert.deepStrictEqual(upstream().filter(({url}: Seen): boolean => !url.startsWith('/token')).map(({method, url}: Seen): string => `${method} ${url}`), [
            'HEAD /v2/lib/app/manifests/v1', 'HEAD /v2/lib/app/manifests/v1', `GET /v2/lib/app/manifests/${digestOf(INDEX)}`
        ])
        registries.seen.length = 0
        const head = await ask('/v2/lib/app/manifests/v1?ns=a.test', 'HEAD')
        assert.deepStrictEqual([head.status, head.digest, head.length, head.body.length], [200, digestOf(INDEX), String(Buffer.byteLength(INDEX)), 0])
        assert.deepStrictEqual((await ask(`/v2/lib/app/manifests/${digestOf(INDEX)}?ns=a.test`)).body.toString(), INDEX)
        assert.deepStrictEqual(upstream(), [], 'from the cache')
    })

    it('serves the tag it knew when the registry does not answer', async (): Promise<void> => {
        const file: string = path.join(root, 'tags', 'a.test', 'lib', 'app', 'v1.json')
        writeFileSync(file, JSON.stringify({digest: digestOf(INDEX), checked: 0}))
        registries.down = true
        const stale = await ask('/v2/lib/app/manifests/v1?ns=a.test')
        assert.deepStrictEqual([stale.status, stale.body.toString()], [200, INDEX])
        assert.strictEqual((await ask('/v2/lib/other/manifests/v1?ns=a.test')).status, 404, 'what it never had')
        //Written down after the answer
        const log = (): string => readFileSync(path.join(directory, 'image-cache.log'), 'utf8')
        for (let i: number = 0; i < 40 && !/ stale\n/.test(log()); i++) await new Promise((resolve) => setTimeout(resolve, 50))
        assert.match(log(), /GET a\.test\/lib\/app manifest v1 200 stale/)
    })

    it('fetches a blob once, from where the registry sends it, without giving its token away', async (): Promise<void> => {
        const first = await ask(`/v2/lib/app/blobs/${digestOf(LAYER)}?ns=a.test`)
        assert.deepStrictEqual([first.status, first.body.equals(LAYER), first.digest], [200, true, digestOf(LAYER)])
        await cache.settled()
        const cdn: Seen[] = upstream('cdn')
        assert.strictEqual(cdn.length, 1)
        assert.strictEqual(cdn[0].authorization, undefined, 'no token to another host')
        registries.seen.length = 0
        const again = await ask(`/v2/lib/app/blobs/${digestOf(LAYER)}?ns=a.test`)
        assert.deepStrictEqual([again.status, again.body.equals(LAYER)], [200, true])
        assert.deepStrictEqual(upstream(), [])
        assert.ok(existsSync(path.join(root, 'blobs', 'sha256', digestOf(LAYER).slice(7))))
    })

    it('downloads once for two nodes that ask at the same time', async (): Promise<void> => {
        registries.slowBlob = true
        const both = await Promise.all([ask(`/v2/lib/app/blobs/${digestOf(OTHER)}?ns=a.test`), ask(`/v2/lib/app/blobs/${digestOf(OTHER)}?ns=a.test`)])
        assert.deepStrictEqual(both.map(({status, body}): [number, boolean] => [status, body.equals(OTHER)]), [[200, true], [200, true]])
        assert.strictEqual(upstream('cdn').length, 1)
    })

    it('keeps nothing that is not what its digest says', async (): Promise<void> => {
        await ask(`/v2/lib/app/blobs/${WRONG_DIGEST}?ns=a.test`)
        await cache.settled()
        assert.ok(!existsSync(path.join(root, 'blobs', 'sha256', WRONG_DIGEST.slice(7))))
        assert.deepStrictEqual(readdirSync(path.join(root, 'partial')), [])
    })

    it('follows a repository to another registry, which gives a token of its own', async (): Promise<void> => {
        const moved = await ask('/v2/moved/app/manifests/v1?ns=a.test')
        assert.deepStrictEqual([moved.status, moved.body.toString()], [200, INDEX])
        const b: Seen[] = upstream('b').filter(({url}: Seen): boolean => url.startsWith('/v2/'))
        assert.ok(b.length > 0)
        assert.ok(b.every(({authorization}: Seen): boolean => authorization === undefined || authorization === 'Bearer b-token'), 'the token of a stays with a')
    })

    it('says it has nothing of what needs more than an anonymous token, and keeps nothing of it', async (): Promise<void> => {
        const before: number = cache.usage.files
        assert.strictEqual((await ask('/v2/private/app/manifests/v1?ns=a.test')).status, 404)
        assert.strictEqual((await ask(`/v2/private/app/blobs/${digestOf('secret')}?ns=a.test`)).status, 404)
        assert.strictEqual(cache.usage.files, before)
    })

    it('forgets what is damaged on the disk, and downloads it again', async (): Promise<void> => {
        //As a power cut could leave it, were it not written down to the disk before it gets its name
        //Checked again after a start, before it is sent the first time
        await container.destroy()
        writeFileSync(path.join(root, 'blobs', 'sha256', digestOf(LAYER).slice(7)), '')
        await launch()
        const again = await ask(`/v2/lib/app/blobs/${digestOf(LAYER)}?ns=a.test`)
        assert.deepStrictEqual([again.status, again.body.equals(LAYER), upstream('cdn').length], [200, true, 1], 'downloaded anew at once')
        //Damaged while it runs: the node gets an error once, and it anew when it asks again
        await cache.settled()
        writeFileSync(path.join(root, 'blobs', 'sha256', digestOf(LAYER).slice(7)), '')
        assert.notDeepStrictEqual((await ask(`/v2/lib/app/blobs/${digestOf(LAYER)}?ns=a.test`)).body, LAYER)
        assert.ok((await ask(`/v2/lib/app/blobs/${digestOf(LAYER)}?ns=a.test`)).body.equals(LAYER))
        writeFileSync(path.join(root, 'blobs', 'sha256', digestOf(INDEX).slice(7)), 'not a manifest')
        const manifest = await ask(`/v2/lib/app/manifests/${digestOf(INDEX)}?ns=a.test`)
        assert.deepStrictEqual([manifest.status, manifest.body.toString()], [200, INDEX], 'a manifest is checked before it is sent')
    })

    it('forgets what was used longest ago, when it keeps something and at a start', async (): Promise<void> => {
        await container.destroy()
        rmSync(root, {recursive: true})
        await launch(3500)
        await ask(`/v2/lib/app/blobs/${digestOf(LAYER)}?ns=a.test`)
        //It is kept after it was sent: the second one could be there first
        await cache.settled()
        await sleep(5)
        await ask(`/v2/lib/app/blobs/${digestOf(OTHER)}?ns=a.test`)
        await cache.settled()
        const kept = (): string[] => readdirSync(path.join(root, 'blobs', 'sha256')).sort()
        assert.deepStrictEqual(kept(), [digestOf(OTHER).slice(7)], 'the layer went for the other one')
        //At a start, with less room than is used: the order is that of the files
        await container.destroy()
        const blob = (name: string): string => path.join(root, 'blobs', 'sha256', name)
        writeFileSync(blob(digestOf(LAYER).slice(7)), LAYER)
        writeFileSync(blob('f'.repeat(64)), Buffer.alloc(1000))
        utimesSync(blob(digestOf(LAYER).slice(7)), 3000, 3000)
        utimesSync(blob(digestOf(OTHER).slice(7)), 1000, 1000)
        utimesSync(blob('f'.repeat(64)), 4000, 4000)
        await launch(6500)
        assert.deepStrictEqual(kept(), [digestOf(LAYER).slice(7), 'f'.repeat(64)].sort())
        assert.ok(cache.usage.bytes <= cache.usage.limit)
        registries.seen.length = 0
        assert.deepStrictEqual([(await ask(`/v2/lib/app/blobs/${digestOf(LAYER)}?ns=a.test`)).status, upstream('cdn').length], [200, 0])
    })
})
