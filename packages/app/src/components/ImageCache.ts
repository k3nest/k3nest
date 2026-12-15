import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {type InterfaceListener, listenOn} from '@lakutata/netif'
import {createHash, randomUUID} from 'node:crypto'
import {createReadStream, createWriteStream, type WriteStream} from 'node:fs'
import {appendFile, mkdir, open, readdir, readFile, rename, rm, stat, utimes, writeFile} from 'node:fs/promises'
import {createServer, type IncomingMessage, type ServerResponse} from 'node:http'
import path from 'node:path'
import {Readable} from 'node:stream'
import type {ReadableStream as WebStream} from 'node:stream/web'
import {syncDirectory} from '../lib/durableFile.js'
import {Gate} from '../lib/gate.js'
import {accepts, challengeOf, type Challenge, DIGEST, type Kept, REGISTRY_NAME, scopeOf, toForget, UNKNOWN, type Wanted, wantedOf} from '../lib/imageCache.js'

/**
 * A registry the cache stands in for, and where it asks it
 */
export interface CachedRegistry {
    name: string
    url: string
}

/**
 * What became of a request, for the log
 */
type Outcome = 'hit' | 'fetched' | 'checked' | 'stale' | 'passed' | 'unknown' | 'busy' | 'failed'

/**
 * What a registry says of a tag
 */
type Answer = { kind: 'found', digest: string } | { kind: 'unknown' } | { kind: 'unreachable' }

/**
 * A manifest is small: anything larger is not one
 */
const MOST_MANIFEST: number = 4 * 1024 * 1024

/**
 * How long a tag is taken as it was, before the registry is asked again, in milliseconds. A HEAD, which Docker Hub does not count
 */
const FRESH: number = 5 * 60000

const SPEAKS: Record<string, string> = {'Docker-Distribution-API-Version': 'registry/2.0'}

/**
 * What the pages ask of the cache
 */
export interface CacheUsage {
    bytes: number
    limit: number
    files: number
}

/**
 * Keeps the images the nodes pull, on the bridge only, so that each is downloaded once by the container. The nodes ask it first and
 * the registry itself when it does not answer (registries.yaml): nothing depends on it. Only what is read without a password is asked
 * for and kept, so a private image is never handed to another. The pods can reach it as the nodes do: it asks only the registries it
 * is given, at their own addresses, and lets only a few download at a time
 */
export class ImageCache extends Component {
    @Inject('log')
    protected readonly log: ILogger

    /**
     * The interface listened on; it may appear later
     */
    @Configurable(DTO.String().required())
    protected readonly interfaceName: string

    @Configurable(DTO.Number().port().required())
    protected readonly port: number

    /**
     * Where the files are kept
     */
    @Configurable(DTO.String().required())
    protected readonly root: string

    /**
     * The file the requests are written to, emptied at each start
     */
    @Configurable(DTO.String().required())
    protected readonly logFile: string

    /**
     * The most that is kept, in bytes. 0: there is no cache, and nothing listens
     */
    @Configurable(DTO.Number().integer().min(0))
    protected readonly limit: number = 0

    @Configurable(DTO.Array(DTO.Object({name: DTO.String().pattern(REGISTRY_NAME).required(), url: DTO.String().pattern(/^https?:\/\/[^/?#]+$/).required()})))
    protected readonly registries: readonly CachedRegistry[] = []

    /**
     * Whether a connection from another interface is refused by the system. macOS cannot, for the tests
     */
    @Configurable(DTO.Boolean())
    protected readonly strict: boolean = true

    /**
     * Whether the way to a registry, to a token and to a redirection has to be HTTPS. Only the tests ask over HTTP
     */
    @Configurable(DTO.Boolean())
    protected readonly secure: boolean = true

    /**
     * How long a registry may take to answer, in milliseconds
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly answerTimeout: number = 20000

    /**
     * How long a download may stand still
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly stallTimeout: number = 60000

    #listener: InterfaceListener | undefined

    /**
     * What is kept, by the hexadecimal part of its digest
     */
    readonly #kept: Map<string, { size: number, used: number }> = new Map()

    /**
     * The downloads under way: who asks for the same meanwhile waits for it
     */
    readonly #fetching: Map<string, Promise<boolean>> = new Map()

    readonly #tokens: Map<string, { token: string, until: number }> = new Map()

    /**
     * What was found whole since the start: a file is checked before it is sent the first time, as what a power cut or a crash
     * left is found after a start
     */
    readonly #checked: Set<string> = new Set()

    readonly #downloads: Gate = new Gate(6, 64, 30000)

    readonly #aborts: Set<AbortController> = new Set()

    protected async startup(): Promise<void> {
        if (!this.limit) return this.log.info('Image cache: off')
        await mkdir(path.join(this.root, 'blobs', 'sha256'), {recursive: true, mode: 0o700})
        await mkdir(path.join(this.root, 'types'), {recursive: true})
        //What was being downloaded when the supervisor ended is of no use
        await rm(path.join(this.root, 'partial'), {recursive: true, force: true})
        await mkdir(path.join(this.root, 'partial'), {recursive: true})
        await this.load()
        await mkdir(path.dirname(this.logFile), {recursive: true})
        await writeFile(this.logFile, '')
        const server = createServer((request: IncomingMessage, response: ServerResponse): void => {
            this.serve(request, response).catch((error: Error): void => {
                this.log.warn('Image cache: %s', error.message)
                if (!response.headersSent) this.unknown(response, 'manifest')
                else response.destroy()
            })
        })
        server.maxConnections = 64
        server.headersTimeout = 10000
        this.#listener = await listenOn(this.interfaceName, server, {port: this.port, family: 'IPv4', strict: this.strict})
        this.#listener.on('error', (error: Error): void => this.log.error('Image cache: %s', error.message))
        this.#listener.on('listening', (): void => this.logListening())
        if (this.addresses.length) this.logListening()
    }

    protected async destroy(): Promise<void> {
        for (const abort of this.#aborts) abort.abort()
        await this.#listener?.close()
    }

    public get addresses(): string[] {
        return (this.#listener?.addresses ?? []).map((address): string => address.address)
    }

    public get usage(): CacheUsage {
        let bytes: number = 0
        for (const {size} of this.#kept.values()) bytes += size
        return {bytes: bytes, limit: this.limit, files: this.#kept.size}
    }

    /**
     * Resolves once nothing is being downloaded, for the tests
     */
    public async settled(): Promise<void> {
        while (this.#fetching.size) await Promise.all(this.#fetching.values())
    }

    protected logListening(): void {
        this.log.info('Image cache listening on %s port %d (%s), %s at most, for %s', this.interfaceName, this.port, this.addresses.join(', '), `${Math.round(this.limit / 1024 ** 3)} GiB`, this.registries.map(({name}: CachedRegistry): string => name).join(', '))
    }

    protected async load(): Promise<void> {
        const directory: string = path.join(this.root, 'blobs', 'sha256')
        for (const name of await readdir(directory)) {
            if (!/^[a-f0-9]{64}$/.test(name)) continue
            const about = await stat(path.join(directory, name)).catch((): undefined => undefined)
            if (about?.isFile()) this.#kept.set(name, {size: about.size, used: about.mtimeMs})
        }
        //Less room than before
        await this.forget()
    }

    protected blobFile(digest: string): string {
        return path.join(this.root, 'blobs', 'sha256', digest.slice(7))
    }

    protected typeFile(digest: string): string {
        return path.join(this.root, 'types', digest.slice(7))
    }

    protected tagFile(registry: string, repository: string, tag: string): string {
        //Names checked against REPOSITORY and TAG: none leads out of the directory
        return path.join(this.root, 'tags', registry, repository, `${tag}.json`)
    }

    protected has(digest: string): boolean {
        return this.#kept.has(digest.slice(7))
    }

    protected async serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
        const method: string = request.method ?? 'GET'
        const wanted: Wanted | undefined = wantedOf(request.url ?? '/')
        if (method !== 'GET' && method !== 'HEAD') {
            response.writeHead(405, {...SPEAKS, Allow: 'GET, HEAD'}).end()
            return
        }
        if (!wanted) return this.unknown(response, 'manifest')
        if (wanted.kind === 'base') {
            response.writeHead(200, {...SPEAKS, 'Content-Type': 'application/json', 'Content-Length': 2}).end(method === 'HEAD' ? undefined : '{}')
            return
        }
        //Only the registries it is given, at their own addresses: the name comes from whoever asks
        const registry: CachedRegistry | undefined = this.registries.find(({name}: CachedRegistry): boolean => name === wanted.registry)
        let outcome: Outcome = 'unknown'
        if (!registry) this.unknown(response, wanted.kind)
        else outcome = wanted.kind === 'manifest' ? await this.manifest(registry, wanted.repository, wanted.reference, String(request.headers.accept ?? '*/*'), method === 'HEAD', response)
            : await this.blob(registry, wanted.repository, wanted.reference, method === 'HEAD', response)
        const line: string = `${request.socket.remoteAddress ?? '?'} ${method} ${wanted.registry}/${wanted.repository} ${wanted.kind} ${wanted.reference.slice(0, 19)} ${response.statusCode} ${outcome}`
        await appendFile(this.logFile, `${line}\n`).catch((): void => undefined)
    }

    /**
     * containerd takes this as "not here", and asks the registry itself
     */
    protected unknown(response: ServerResponse, kind: 'manifest' | 'blob'): void {
        const body: string = JSON.stringify({errors: [{code: UNKNOWN[kind], message: 'not in the cache'}]})
        response.writeHead(404, {...SPEAKS, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body)}).end(body)
    }

    // ------------------------------------------------------------------------------------------------------------ manifests

    protected async manifest(registry: CachedRegistry, repository: string, reference: string, accept: string, head: boolean, response: ServerResponse): Promise<Outcome> {
        let digest: string
        let outcome: Outcome
        if (DIGEST.test(reference)) {
            digest = reference
            outcome = 'hit'
            if (!await this.whole(digest)) {
                if (!await this.fetchManifest(registry, repository, digest, accept)) {
                    this.unknown(response, 'manifest')
                    return 'unknown'
                }
                outcome = 'fetched'
            }
        } else {
            const file: string = this.tagFile(registry.name, repository, reference)
            const known: { digest: string, checked: number } | undefined = await readFile(file, 'utf8').then((text: string) => JSON.parse(text) as { digest: string, checked: number }, (): undefined => undefined)
            const usable: boolean = !!known && DIGEST.test(known.digest) && await this.whole(known.digest) && accepts(accept, await this.typeOf(known.digest))
            if (usable && Date.now() - known!.checked < FRESH) {
                digest = known!.digest
                outcome = 'hit'
            } else {
                const answer: Answer = await this.askTag(registry, repository, reference, accept)
                if (answer.kind === 'found') {
                    digest = answer.digest
                    outcome = 'checked'
                    if (!await this.whole(digest)) {
                        if (!await this.fetchManifest(registry, repository, digest, accept)) {
                            this.unknown(response, 'manifest')
                            return 'unknown'
                        }
                        outcome = 'fetched'
                    }
                    await this.writeAside(file, JSON.stringify({digest: digest, checked: Date.now()}))
                } else if (answer.kind === 'unreachable' && usable) {
                    //Without the internet, the tag means what it meant
                    digest = known!.digest
                    outcome = 'stale'
                } else {
                    this.unknown(response, 'manifest')
                    return 'unknown'
                }
            }
        }
        await this.send(response, digest, await this.typeOf(digest), head)
        return outcome
    }

    protected async typeOf(digest: string): Promise<string> {
        return (await readFile(this.typeFile(digest), 'utf8').catch((): string => '')).trim() || 'application/vnd.oci.image.manifest.v1+json'
    }

    /**
     * What a tag stands for now. A HEAD: Docker Hub does not count it
     */
    protected async askTag(registry: CachedRegistry, repository: string, tag: string, accept: string): Promise<Answer> {
        try {
            const answer: Response = await this.upstream(registry, `/v2/${repository}/manifests/${tag}`, 'HEAD', accept, AbortSignal.timeout(this.answerTimeout))
            if (answer.status === 401 || answer.status === 403 || answer.status === 404) return {kind: 'unknown'}
            if (!answer.ok) return {kind: 'unreachable'}
            const digest: string | null = answer.headers.get('docker-content-digest')
            if (digest && DIGEST.test(digest)) return {kind: 'found', digest: digest}
            //A registry that does not say it: the manifest itself says
            const got: Response = await this.upstream(registry, `/v2/${repository}/manifests/${tag}`, 'GET', accept, AbortSignal.timeout(this.answerTimeout))
            if (!got.ok) return {kind: got.status >= 500 ? 'unreachable' : 'unknown'}
            const body: Buffer = await this.bounded(got)
            const own: string = `sha256:${createHash('sha256').update(body).digest('hex')}`
            await this.keepManifest(own, body, got.headers.get('content-type'))
            return {kind: 'found', digest: own}
        } catch {
            return {kind: 'unreachable'}
        }
    }

    protected async fetchManifest(registry: CachedRegistry, repository: string, digest: string, accept: string): Promise<boolean> {
        try {
            const got: Response = await this.upstream(registry, `/v2/${repository}/manifests/${digest}`, 'GET', accept, AbortSignal.timeout(this.answerTimeout))
            if (!got.ok) {
                await got.body?.cancel()
                return false
            }
            const body: Buffer = await this.bounded(got)
            if (`sha256:${createHash('sha256').update(body).digest('hex')}` !== digest) {
                this.log.warn('Image cache: the manifest %s of %s/%s is not what its digest says', digest, registry.name, repository)
                return false
            }
            await this.keepManifest(digest, body, got.headers.get('content-type'))
            return true
        } catch {
            return false
        }
    }

    protected async bounded(answer: Response): Promise<Buffer> {
        if (Number(answer.headers.get('content-length') ?? 0) > MOST_MANIFEST) throw new Error('too large for a manifest')
        const body: Buffer = Buffer.from(await answer.arrayBuffer())
        if (body.length > MOST_MANIFEST) throw new Error('too large for a manifest')
        return body
    }

    protected async keepManifest(digest: string, body: Buffer, type: string | null): Promise<void> {
        await this.writeAside(this.typeFile(digest), (type ?? '').split(';')[0].trim())
        await this.writeAside(this.blobFile(digest), body)
        await this.kept(digest, body.length)
    }

    // ------------------------------------------------------------------------------------------------------------ blobs

    protected async blob(registry: CachedRegistry, repository: string, digest: string, head: boolean, response: ServerResponse): Promise<Outcome> {
        if (await this.whole(digest)) {
            await this.send(response, digest, 'application/octet-stream', head)
            return 'hit'
        }
        if (head) {
            const answer: Response | undefined = await this.upstream(registry, `/v2/${repository}/blobs/${digest}`, 'HEAD', undefined, AbortSignal.timeout(this.answerTimeout)).catch((): undefined => undefined)
            if (!answer?.ok) {
                this.unknown(response, 'blob')
                return 'unknown'
            }
            response.writeHead(200, {...SPEAKS, 'Content-Type': 'application/octet-stream', 'Docker-Content-Digest': digest, ...(answer.headers.get('content-length') ? {'Content-Length': answer.headers.get('content-length')!} : {})}).end()
            return 'checked'
        }
        const running: Promise<boolean> | undefined = this.#fetching.get(digest)
        if (running) {
            //One download for both. Who waits too long gets it from the registry
            const done: boolean = await Promise.race([running, new Promise<boolean>((resolve: (done: boolean) => void): void => void setTimeout((): void => resolve(false), this.stallTimeout).unref())])
            if (done && await this.whole(digest)) {
                await this.send(response, digest, 'application/octet-stream', false)
                return 'hit'
            }
            this.unknown(response, 'blob')
            return 'busy'
        }
        let settle: (done: boolean) => void = (): void => undefined
        this.#fetching.set(digest, new Promise<boolean>((resolve: (done: boolean) => void): void => void (settle = resolve)))
        try {
            const outcome: Outcome | undefined = await this.#downloads.pass((): Promise<Outcome> => this.download(registry, repository, digest, response, settle))
            if (outcome === undefined) {
                this.unknown(response, 'blob')
                return 'busy'
            }
            return outcome
        } finally {
            settle(this.has(digest))
            this.#fetching.delete(digest)
        }
    }

    /**
     * Download a blob, and pass it on as it comes: the node checks it as it does what comes from the registry. It is kept once it is
     * whole and what its digest says. A node that leaves before does not stop it
     */
    protected async download(registry: CachedRegistry, repository: string, digest: string, response: ServerResponse, settle: (done: boolean) => void): Promise<Outcome> {
        const abort: AbortController = new AbortController()
        this.#aborts.add(abort)
        let stall: NodeJS.Timeout = setTimeout((): void => abort.abort(), this.stallTimeout)
        try {
            const answer: Response = await this.upstream(registry, `/v2/${repository}/blobs/${digest}`, 'GET', undefined, abort.signal)
            if (!answer.ok || !answer.body) {
                await answer.body?.cancel()
                this.unknown(response, 'blob')
                return 'unknown'
            }
            const length: number | undefined = Number(answer.headers.get('content-length')) || undefined
            response.writeHead(200, {...SPEAKS, 'Content-Type': 'application/octet-stream', 'Docker-Content-Digest': digest, ...(length ? {'Content-Length': length} : {})})
            const source: Readable = Readable.fromWeb(answer.body as WebStream<Uint8Array>)
            //Too large to be kept: passed on only
            if (length && length > this.limit) {
                clearTimeout(stall)
                source.pipe(response)
                await new Promise<void>((resolve: () => void): void => void response.on('close', resolve))
                return 'passed'
            }
            const partial: string = path.join(this.root, 'partial', randomUUID())
            const file: WriteStream = createWriteStream(partial, {mode: 0o600})
            const hash = createHash('sha256')
            let size: number = 0
            source.on('data', (chunk: Buffer): void => {
                hash.update(chunk)
                size += chunk.length
                clearTimeout(stall)
                stall = setTimeout((): void => abort.abort(), this.stallTimeout)
            })
            source.pipe(file)
            source.pipe(response)
            response.on('close', (): void => {
                if (!response.writableFinished) source.unpipe(response)
            })
            const whole: boolean = await new Promise<boolean>((resolve: (whole: boolean) => void): void => {
                source.on('error', (): void => resolve(false))
                file.on('error', (): void => resolve(false))
                file.on('finish', (): void => resolve(true))
            })
            if (!whole) {
                source.destroy()
                file.destroy()
                response.destroy()
                await rm(partial, {force: true})
                return 'failed'
            }
            if (`sha256:${hash.digest('hex')}` !== digest || (length !== undefined && size !== length)) {
                this.log.warn('Image cache: the blob %s of %s/%s is not what its digest says', digest, registry.name, repository)
                await rm(partial, {force: true})
                return 'failed'
            }
            //Whole on the disk before it has its name: after a power cut a name never stands for less
            const handle = await open(partial, 'r+')
            await handle.sync().finally((): Promise<void> => handle.close())
            await rename(partial, this.blobFile(digest))
            await syncDirectory(path.dirname(this.blobFile(digest)))
            await this.kept(digest, size)
            settle(true)
            return 'fetched'
        } catch (error: unknown) {
            if (!response.headersSent) this.unknown(response, 'blob')
            else response.destroy()
            if (!abort.signal.aborted) this.log.warn('Image cache: %s of %s/%s: %s', digest, registry.name, repository, (error as Error).message)
            return 'failed'
        } finally {
            clearTimeout(stall)
            this.#aborts.delete(abort)
        }
    }

    // ------------------------------------------------------------------------------------------------------------ what is kept

    /**
     * Send what is kept. What turns out not to be what its digest says is forgotten: the node then gets an error, and when it
     * asks again it is downloaded anew
     */
    protected async send(response: ServerResponse, digest: string, type: string, head: boolean): Promise<void> {
        const file: string = this.blobFile(digest)
        const size: number = (await stat(file)).size
        response.writeHead(200, {...SPEAKS, 'Content-Type': type, 'Content-Length': size, 'Docker-Content-Digest': digest})
        const entry = this.#kept.get(digest.slice(7))
        if (entry) entry.used = Date.now()
        //So that the order survives a start
        void utimes(file, new Date(), new Date()).catch((): void => undefined)
        if (head) return void response.end()
        const hash = createHash('sha256')
        let read: number = 0
        const whole: boolean = await new Promise<boolean>((resolve: (whole: boolean) => void): void => {
            const stream = createReadStream(file)
            stream.on('data', (chunk: string | Buffer): void => {
                hash.update(chunk)
                read += chunk.length
            })
            stream.on('error', (): void => {
                response.destroy()
                resolve(false)
            })
            stream.on('end', (): void => resolve(true))
            response.on('close', (): void => {
                stream.destroy()
                resolve(false)
            })
            stream.pipe(response)
        })
        if (whole && read === size && `sha256:${hash.digest('hex')}` !== digest) {
            this.log.warn('Image cache: %s was damaged on the disk, and is downloaded again when it is asked for', digest)
            await this.drop(digest)
        }
    }

    /**
     * Whether something is kept, and is what its digest says: checked once after each start. What is not is forgotten
     */
    protected async whole(digest: string): Promise<boolean> {
        if (!this.has(digest)) return false
        if (this.#checked.has(digest)) return true
        const hash = createHash('sha256')
        const read: boolean = await new Promise<boolean>((resolve: (read: boolean) => void): void => {
            createReadStream(this.blobFile(digest)).on('data', (chunk: string | Buffer): void => void hash.update(chunk)).on('error', (): void => resolve(false)).on('end', (): void => resolve(true))
        })
        if (read && `sha256:${hash.digest('hex')}` === digest) {
            this.#checked.add(digest)
            return true
        }
        this.log.warn('Image cache: %s was damaged on the disk, and is downloaded again', digest)
        await this.drop(digest)
        return false
    }

    protected async drop(digest: string): Promise<void> {
        this.#checked.delete(digest)
        this.#kept.delete(digest.slice(7))
        await rm(this.blobFile(digest), {force: true})
        await rm(this.typeFile(digest), {force: true})
    }

    protected async kept(digest: string, size: number): Promise<void> {
        //Checked as it came
        this.#checked.add(digest)
        this.#kept.set(digest.slice(7), {size: size, used: Date.now()})
        await this.forget()
    }

    protected async forget(): Promise<void> {
        const kept: Kept[] = [...this.#kept.entries()].map(([key, {size: bytes, used}]): Kept => ({key: key, size: bytes, used: used}))
        for (const key of toForget(kept, this.limit)) {
            this.#checked.delete(`sha256:${key}`)
            this.#kept.delete(key)
            await rm(path.join(this.root, 'blobs', 'sha256', key), {force: true})
            await rm(path.join(this.root, 'types', key), {force: true})
        }
    }

    protected async writeAside(file: string, content: string | Buffer): Promise<void> {
        await mkdir(path.dirname(file), {recursive: true})
        const partial: string = path.join(this.root, 'partial', randomUUID())
        const handle = await open(partial, 'w', 0o600)
        try {
            await handle.writeFile(content)
            await handle.sync()
        } finally {
            await handle.close()
        }
        await rename(partial, file)
        await syncDirectory(path.dirname(file))
    }

    // ------------------------------------------------------------------------------------------------------------ the registries

    /**
     * Ask a registry, as nobody: with the token it gives to anybody, sent only to the host that asked for it, and along the
     * redirections it makes, to its storage or to another registry, which may want a token of its own
     */
    protected async upstream(registry: CachedRegistry, pathname: string, method: 'GET' | 'HEAD', accept: string | undefined, signal: AbortSignal): Promise<Response> {
        let url: string = `${registry.url}${pathname}`
        const asked: Set<string> = new Set()
        for (let hop: number = 0; hop < 8; hop++) {
            const target: URL = new URL(url)
            const scope: string = scopeOf(target.pathname) ?? ''
            const token: string | undefined = this.tokenOf(`${target.host} ${scope}`)
            const answer: Response = await fetch(url, {
                method: method, redirect: 'manual', signal: signal,
                headers: {'User-Agent': 'k3nest-image-cache', ...(accept ? {Accept: accept} : {}), ...(token ? {Authorization: `Bearer ${token}`} : {})}
            })
            if (answer.status === 401 && !asked.has(target.host)) {
                asked.add(target.host)
                const challenge: Challenge | undefined = challengeOf(answer.headers.get('www-authenticate'), this.secure)
                await answer.body?.cancel()
                if (!challenge || !await this.fetchToken(`${target.host} ${scope}`, challenge, challenge.scope ?? scope, signal)) return new Response(null, {status: 401})
                continue
            }
            const location: string | null = answer.headers.get('location')
            if (answer.status >= 300 && answer.status < 400 && location) {
                await answer.body?.cancel()
                url = new URL(location, url).href
                if (this.secure && !url.startsWith('https://')) return new Response(null, {status: 502})
                continue
            }
            return answer
        }
        return new Response(null, {status: 508})
    }

    protected tokenOf(key: string): string | undefined {
        const known = this.#tokens.get(key)
        return known && known.until > Date.now() ? known.token : undefined
    }

    protected async fetchToken(key: string, {realm, service}: Challenge, scope: string, signal: AbortSignal): Promise<boolean> {
        const query: URLSearchParams = new URLSearchParams({...(service ? {service: service} : {}), ...(scope ? {scope: scope} : {})})
        const answer: Response = await fetch(`${realm}?${query}`, {signal: signal, headers: {'User-Agent': 'k3nest-image-cache'}})
        if (!answer.ok) return false
        const body = await answer.json().catch((): undefined => undefined) as { token?: string, access_token?: string, expires_in?: number } | undefined
        const token: string | undefined = body?.token ?? body?.access_token
        if (!token) return false
        if (this.#tokens.size > 1000) this.#tokens.clear()
        this.#tokens.set(key, {token: token, until: Date.now() + Math.max(30, (body?.expires_in ?? 60) - 10) * 1000})
        return true
    }
}
