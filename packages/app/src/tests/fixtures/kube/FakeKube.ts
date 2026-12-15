import {randomBytes} from 'node:crypto'
import type {IncomingMessage, ServerResponse} from 'node:http'
import {createServer, type Server} from 'node:https'
import type {AddressInfo, Socket} from 'node:net'
import type {Duplex} from 'node:stream'
import {setTimeout as sleep} from 'node:timers/promises'
import type {TLSSocket} from 'node:tls'
import {gzipSync} from 'node:zlib'
import type {KubeStatus} from 'shared/live'
import {type WebSocket, WebSocketServer} from 'ws'
import {makeCertificates, type TestCertificates} from './certificates.js'
import {type Change, jsonPatch, type KubeObject, matches, merge, metadataOf, Objects, Refusal, type ResourceType, status, tableOf, TYPES} from './objects.js'
import {allows, type Attributes, type User} from './rights.js'

/**
 * The test authority and its certificates. They open nothing but this server
 */
const FILES: TestCertificates = makeCertificates()

const ANONYMOUS: string = 'system:anonymous'

/**
 * How the server behaves as a whole.
 *  up            as it should
 *  refuse        nothing listens, every connection is broken
 *  hang          connections are taken, nothing is said: a machine without power, seen from the other side
 *  unauthorized  it knows nobody
 *  notReady      /readyz says that the database does not answer
 */
export type Mode = 'up' | 'refuse' | 'hang' | 'unauthorized' | 'notReady'

/**
 * An answer given instead of the real one
 */
export interface Interference {
    /**
     * The verb of Kubernetes: get, list, watch, create, update, patch, delete
     */
    verb?: string
    /**
     * With the subresource: pods/eviction
     */
    resource?: string
    name?: string
    answer: KubeStatus
    /**
     * How many times, for ever by default
     */
    times?: number
}

export interface RecordedRequest {
    method: string
    url: string
    /**
     * Name, value, name, value, as they came
     */
    rawHeaders: string[]
    /**
     * Whether the connection showed the certificate of the administrator
     */
    certificate: boolean
    user?: User
}

/**
 * Whether a connection showed the certificate of the administrator. authorized alone does not say so: Node.js also calls a TLS
 * session authorized that is taken up again, with or without a certificate
 */
function hasCertificate(socket: TLSSocket): boolean {
    return socket.authorized && socket.getPeerCertificate()?.subject !== undefined
}

interface Call {
    request: IncomingMessage
    url: URL
    user: User
    method: string
    type: ResourceType
    namespace?: string
    name?: string
    subresource?: string
    verb: string
}

/**
 * A Kubernetes API server for tests and for working on the UI: it keeps objects in memory, and knows as much of the real
 * one as the gateway relies on. What it checks, it checks as the real one does: who asks, the rights, every group of an
 * impersonation
 */
export class FakeKube {
    public readonly objects: Objects = new Objects()

    /**
     * Every request, as it came
     */
    public readonly requests: RecordedRequest[] = []

    public readonly interferences: Interference[] = []

    /**
     * The bodies, as they came
     */
    public readonly bodies: string[] = []

    /**
     * In milliseconds, before every answer
     */
    public delay: number = 0

    /**
     * Whether it has never heard of tables, as an API that somebody added to Kubernetes
     */
    public withoutTables: boolean = false

    /**
     * How much was said to who asked for more than anybody can read, in bytes
     */
    public flooded: number = 0

    /**
     * The sizes of the terminals, as they were told
     */
    public readonly sizes: { Width: number, Height: number }[] = []

    /**
     * How a version that is too old is refused: with a status, or with an event in a watch that begins well
     */
    public goneAs: 'status' | 'event' = 'status'

    /**
     * In seconds, whatever is asked for
     */
    public tokenLasts: number = 24 * 3600

    /**
     * Whether the pods that are made begin to run
     */
    public kubelet: boolean = true

    /**
     * In milliseconds, between two lines of a log that is followed
     */
    public logInterval: number = 1000

    /**
     * In milliseconds, between two bookmarks of a watch
     */
    public bookmarkInterval: number = 10000

    #mode: Mode = 'up'

    #server: Server | undefined

    #port: number = 0

    readonly #sockets: Set<Socket> = new Set()

    /**
     * The tokens given out, and until when they hold
     */
    readonly #tokens: Map<string, number> = new Map()

    readonly #terminals: WebSocketServer = new WebSocketServer({
        noServer: true,
        handleProtocols: (offered: Set<string>): string | false => [...offered].find((name: string): boolean => this.protocols.includes(name)) ?? false
    })

    /**
     * What it speaks in a terminal. One before v1.30 knows no v5
     */
    public protocols: string[] = ['v5.channel.k8s.io', 'v4.channel.k8s.io', 'binary.k8s.io']

    /**
     * Start to listen on the loopback
     * @param port any free one by default
     */
    public async start(port: number = 0): Promise<this> {
        this.#port = port
        await this.listen()
        for (const name of ['default', 'kube-system', 'kube-public', 'kube-node-lease']) {
            this.objects.put({apiVersion: 'v1', kind: 'Namespace', metadata: {name: name, labels: {'kubernetes.io/metadata.name': name}}, status: {phase: 'Active'}})
        }
        return this
    }

    public async stop(): Promise<void> {
        const closed: Promise<unknown> | undefined = this.#server && new Promise((resolve): unknown => this.#server!.close(resolve))
        this.#sockets.forEach((socket: Socket): unknown => socket.destroy())
        await closed
        this.#server = undefined
    }

    public get port(): number {
        return this.#port
    }

    public get mode(): Mode {
        return this.#mode
    }

    public async become(mode: Mode): Promise<void> {
        this.#mode = mode
        if (mode === 'refuse') await this.stop()
        else if (!this.#server) await this.listen()
    }

    /**
     * Make every token given out worthless
     */
    public revokeTokens(): void {
        this.#tokens.clear()
    }

    public get openConnections(): number {
        return this.#sockets.size
    }

    /**
     * The kubeconfig of the administrator, as k3s writes it
     */
    public get kubeconfig(): string {
        const encode = (text: string): string => Buffer.from(text).toString('base64')
        return `apiVersion: v1
clusters:
- cluster:
    certificate-authority-data: ${encode(FILES.authority)}
    server: https://127.0.0.1:6443
  name: default
contexts:
- context:
    cluster: default
    user: default
  name: default
current-context: default
kind: Config
users:
- name: default
  user:
    client-certificate-data: ${encode(FILES.administrator)}
    client-key-data: ${encode(FILES.administratorKey)}
`
    }

    protected async listen(): Promise<void> {
        const server: Server = this.#server = createServer({key: FILES.key, cert: FILES.certificate, ca: FILES.authority, requestCert: true, rejectUnauthorized: false})
        server.on('connection', (socket: Socket): void => {
            this.#sockets.add(socket)
            socket.on('close', (): unknown => this.#sockets.delete(socket))
        })
        server.on('secureConnection', (socket: TLSSocket): unknown => socket.on('error', (): void => undefined))
        server.on('request', (request: IncomingMessage, response: ServerResponse): void => {
            void this.serve(request, response).catch((error: Error): void => {
                const refusal: KubeStatus = error instanceof Refusal ? error.status : status(500, 'InternalError', error.message)
                if (response.headersSent) return void response.destroy()
                if (error instanceof Refusal && error.plain) return this.send(request, response, 404, '404 page not found\n')
                this.send(request, response, refusal.code, refusal, refusal.details?.retryAfterSeconds ? {'Retry-After': String(refusal.details.retryAfterSeconds)} : {})
            })
        })
        server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
            socket.on('error', (): void => undefined)
            try {
                this.upgrade(request, socket, head)
            } catch (error) {
                const refusal: KubeStatus = error instanceof Refusal ? error.status : status(500, 'InternalError', (error as Error).message)
                const body: string = JSON.stringify(refusal)
                socket.end(`HTTP/1.1 ${refusal.code} ${refusal.reason}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`)
            }
        })
        await new Promise<void>((resolve: () => void, reject: (error: Error) => void): unknown => server.once('error', reject).listen(this.#port, '127.0.0.1', resolve))
        this.#port = (server.address() as AddressInfo).port
    }

    // -------------------------------------------------------------------------------------------- who, and what

    protected authenticate(request: IncomingMessage): User {
        const all = (name: string): string[] => request.rawHeaders.filter((_: string, index: number, raw: string[]): boolean => index % 2 === 1 && raw[index - 1].toLowerCase() === name)
            .map((value: string): string => Buffer.from(value, 'latin1').toString('utf8'))
        const record: RecordedRequest = {method: request.method!, url: request.url!, rawHeaders: request.rawHeaders, certificate: hasCertificate(request.socket as TLSSocket)}
        this.requests.push(record)
        const refuse = (): never => {
            throw new Refusal(status(401, 'Unauthorized', 'Unauthorized'))
        }
        if (this.#mode === 'unauthorized') return refuse()
        const socket: TLSSocket = request.socket as TLSSocket
        const token: string | undefined = request.headers.authorization?.match(/^Bearer (.+)$/)?.[1]
        let user: User
        //The certificate comes first, as in the real one: a token on such a connection changes nothing
        if (hasCertificate(socket)) user = {name: 'system:admin', groups: ['system:masters', 'system:authenticated']}
        else if (token && (this.#tokens.get(token) ?? 0) > Date.now()) user = {name: 'system:serviceaccount:kube-system:k3nest-gateway', groups: ['system:serviceaccounts', 'system:serviceaccounts:kube-system', 'system:authenticated']}
        else return refuse()
        //k8s.io/apiserver/pkg/endpoints/filters/impersonation: without a user, groups are an error, but nothing at all is
        //the caller itself. Every one of them has to be allowed
        const [name, uid, groups] = [all('impersonate-user')[0], all('impersonate-uid')[0], all('impersonate-group')]
        if (!name && (uid || groups.length)) throw new Refusal(status(400, 'BadRequest', 'requested uid or groups without impersonating a user'))
        if (name) {
            //An account is asked for as such, however it is written
            const account: string | undefined = name.match(/^system:serviceaccount:[^:]+:(.+)$/)?.[1]
            const wanted: [string, string, string][] = [account ? ['', 'serviceaccounts', account] : ['', 'users', name], ...groups.map((group: string): [string, string, string] => ['', 'groups', group]), ...(uid ? [['authentication.k8s.io', 'uids', uid] as [string, string, string]] : [])]
            for (const [group, resource, value] of wanted) this.require(user, {verb: 'impersonate', group: group, resource: resource, name: value})
            user = {name: name, uid: uid, groups: [...groups, name === ANONYMOUS ? 'system:unauthenticated' : 'system:authenticated']}
        }
        record.user = user
        return user
    }

    protected require(user: User, wanted: Attributes): void {
        if (allows(this.objects, user, wanted)) return
        throw new Refusal(status(403, 'Forbidden', `${wanted.resource}${wanted.name ? ` "${wanted.name}"` : ''} is forbidden: User "${user.name}" cannot ${wanted.verb} resource "${wanted.resource}" in API group "${wanted.group}"${wanted.namespace ? ` in the namespace "${wanted.namespace}"` : ' at the cluster scope'}`, {name: wanted.name, group: wanted.group, kind: wanted.resource}))
    }

    protected interfere(verb: string, resource: string, name?: string): void {
        const index: number = this.interferences.findIndex((one: Interference): boolean => (!one.verb || one.verb === verb) && (!one.resource || one.resource === resource) && (!one.name || one.name === name))
        if (index < 0) return
        const interference: Interference = this.interferences[index]
        if (interference.times !== undefined && --interference.times <= 0) this.interferences.splice(index, 1)
        throw new Refusal(interference.answer)
    }

    /**
     * Cut up a path as requestinfo.go does, and check the rights to it
     */
    protected callOf(request: IncomingMessage, user: User, parts: string[], upgrade: boolean): Call {
        const url: URL = new URL(request.url!, 'https://kube')
        const [root, ...rest] = parts
        const group: string = root === 'api' ? '' : rest.shift()!
        const version: string = rest.shift()!
        let namespace: string | undefined
        if (rest[0] === 'namespaces' && rest.length > 2 && !['status', 'finalize'].includes(rest[2])) [, namespace] = rest.splice(0, 2)
        const [resource, name, subresource] = rest
        const type: ResourceType | undefined = this.objects.type(group, version, resource)
        //Of an API that is not there at all not even a Status comes
        if (!type) throw new Refusal(status(404, 'NotFound', 'the server could not find the requested resource'), !TYPES.some((some: ResourceType): boolean => some.group === group && some.version === version))
        const method: string = request.method!
        const watch: boolean = url.searchParams.has('watch') && !['false', '0'].includes(url.searchParams.get('watch')!)
        const verb: string = method === 'GET' ? (name ? 'get' : watch ? 'watch' : 'list')
            : method === 'DELETE' ? (name ? 'delete' : 'deletecollection')
                : ({POST: 'create', PUT: 'update', PATCH: 'patch'} as Record<string, string>)[method]
        const full: string = subresource ? `${resource}/${subresource}` : resource
        this.require(user, {verb: verb, group: group, resource: full, namespace: namespace, name: name})
        //Since v1.35 a terminal over WebSocket needs the right to create it, though it is a GET
        if (upgrade && ['exec', 'attach'].includes(subresource)) this.require(user, {verb: 'create', group: group, resource: full, namespace: namespace, name: name})
        this.interfere(verb, full, name)
        return {request: request, url: url, user: user, method: method, type: type, namespace: namespace, name: name, subresource: subresource, verb: verb}
    }

    // ------------------------------------------------------------------------------------------------- answering

    /**
     * Whether the form wanted first is this one
     */
    protected accepts(request: IncomingMessage, kind: string): boolean {
        return !this.withoutTables && (request.headers.accept ?? '').split(',')[0].includes(`as=${kind}`)
    }

    protected send(request: IncomingMessage, response: ServerResponse, code: number, body: unknown, headers: Record<string, string> = {}): void {
        let content: Buffer = Buffer.from(typeof body === 'string' ? body : `${JSON.stringify(body)}\n`)
        const compress: boolean = content.length > 128 * 1024 && (request.headers['accept-encoding'] ?? '').includes('gzip')
        if (compress) content = gzipSync(content, {level: 1})
        response.writeHead(code, {
            'Content-Type': typeof body === 'string' ? 'text/plain' : 'application/json',
            'Content-Length': content.length,
            'Audit-Id': randomBytes(8).toString('hex'),
            //As nobody should see them in a browser
            'X-Kubernetes-Pf-Flowschema-Uid': 'internal',
            ...(compress ? {'Content-Encoding': 'gzip'} : {}),
            ...headers
        }).end(content)
    }

    protected async serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
        if (this.#mode === 'hang') return
        const url: URL = new URL(request.url!, 'https://kube')
        //What k3s gives to everybody: its own charts
        if (url.pathname === '/static/charts/') return void response.end('<pre>\n<a href="gateway-api-crd-1.7.1.tgz">x</a>\n<a href="traefik-42.4.101+up42.4.1.tgz">x</a>\n<a href="traefik-crd-41.6.101+up42.4.1.tgz">x</a>\n</pre>')
        if (url.pathname.startsWith('/static/charts/')) return void response.end(`the chart ${decodeURIComponent(url.pathname.slice(15))}`)
        const user: User = this.authenticate(request)
        const parts: string[] = url.pathname.split('/').slice(1).map(decodeURIComponent)
        const body: Buffer = await this.bodyOf(request)
        if (body.length) this.bodies.push(body.toString())
        if (this.delay) await sleep(this.delay)
        const answer = (content: unknown, code: number = 200): void => this.send(request, response, code, content)
        if (url.pathname === '/readyz') {
            if (this.#mode === 'notReady') return answer('[+]ping ok\n[-]etcd failed: reason withheld\n[+]log ok\nreadyz check failed\n', 500)
            return answer('ok')
        }
        if (url.pathname === '/version') return answer({major: '1', minor: '37', gitVersion: 'v1.37.3+k3s1', platform: 'linux/arm64'})
        if (parts[0] === 'openapi') return answer({openapi: '3.0.0', info: {title: 'Kubernetes', version: 'v1.37.3+k3s1'}, paths: {}})
        if (url.pathname === '/api') return answer({kind: 'APIVersions', versions: ['v1']})
        if (url.pathname === '/apis') {
            const groups: string[] = [...new Set(TYPES.map(({group}): string => group).filter(Boolean))]
            return answer({kind: 'APIGroupList', apiVersion: 'v1', groups: groups.map((group: string): object => this.describe(group))})
        }
        if (!['api', 'apis'].includes(parts[0])) throw new Refusal(status(404, 'NotFound', 'the server could not find the requested resource'))
        const [group, version, ...rest] = parts[0] === 'api' ? ['', ...parts.slice(1)] : parts.slice(1)
        if (version === undefined) return answer(this.describe(group))
        if (!rest.length) {
            const resources: ResourceType[] = TYPES.filter((type: ResourceType): boolean => type.group === group && type.version === version)
            return answer({
                kind: 'APIResourceList', apiVersion: 'v1', groupVersion: group ? `${group}/${version}` : version,
                resources: resources.map(({resource, kind, namespaced}): object => ({name: resource, singularName: kind.toLowerCase(), namespaced: namespaced, kind: kind, verbs: ['create', 'delete', 'get', 'list', 'patch', 'update', 'watch']}))
            })
        }
        if (group === 'authentication.k8s.io' && rest[0] === 'tokenreviews') {
            this.require(user, {verb: 'create', group: group, resource: 'tokenreviews'})
            const {token} = JSON.parse(body.toString()).spec as { token: string }
            return answer({kind: 'TokenReview', apiVersion: 'authentication.k8s.io/v1', status: (this.#tokens.get(token) ?? 0) > Date.now() ? {authenticated: true} : {error: 'it is not known'}}, 201)
        }
        if (group === 'authentication.k8s.io') return answer({kind: 'SelfSubjectReview', apiVersion: 'authentication.k8s.io/v1', status: {userInfo: {username: user.name, uid: user.uid, groups: user.groups}}}, 201)
        if (group === 'authorization.k8s.io') return answer(this.review(user, rest[0], JSON.parse(body.toString())), 201)
        const call: Call = this.callOf(request, user, parts, false)
        if (call.verb === 'watch') return this.watch(call, response)
        if (call.verb === 'list') return this.list(call, response)
        if (call.verb === 'get') return this.read(call, response)
        const {result, code} = await this.write(call, body)
        this.send(request, response, code, result, call.url.searchParams.get('fieldValidation') === 'Warn' ? {Warning: '299 - "unknown field \\"spec.colour\\""'} : {})
    }

    protected describe(group: string): object {
        const versions: object[] = [...new Set(TYPES.filter((type: ResourceType): boolean => type.group === group).map(({version}): string => version))].map((version: string): object => ({groupVersion: `${group}/${version}`, version: version}))
        return {kind: 'APIGroup', apiVersion: 'v1', name: group, versions: versions, preferredVersion: versions[0]}
    }

    protected async bodyOf(request: IncomingMessage): Promise<Buffer> {
        const chunks: Buffer[] = []
        for await (const chunk of request) chunks.push(chunk as Buffer)
        return Buffer.concat(chunks)
    }

    protected review(user: User, resource: string, review: { spec: { resourceAttributes?: Record<string, string>, namespace?: string } }): object {
        if (resource === 'selfsubjectaccessreviews') {
            const {group = '', resource: plain, subresource, verb, namespace, name} = review.spec.resourceAttributes ?? {}
            const allowed: boolean = allows(this.objects, user, {verb: verb, group: group, resource: subresource ? `${plain}/${subresource}` : plain, namespace: namespace, name: name})
            return {...review, status: {allowed: allowed, ...(allowed ? {} : {reason: 'no rule allows it'})}}
        }
        return {...review, status: {resourceRules: [], nonResourceRules: [], incomplete: true}}
    }

    protected chosen({url, type, namespace}: Call): KubeObject[] {
        return this.objects.list(type, namespace).filter((object: KubeObject): boolean => matches(object, url.searchParams.get('fieldSelector') ?? '', url.searchParams.get('labelSelector') ?? ''))
    }

    protected list(call: Call, response: ServerResponse): void {
        const {request, url, type} = call
        const objects: KubeObject[] = this.chosen(call)
        const start: number = Number(url.searchParams.get('continue') ?? 0)
        const end: number = start + (Number(url.searchParams.get('limit')) || objects.length)
        const page: KubeObject[] = objects.slice(start, end)
        const metadata: object = {resourceVersion: this.objects.version, ...(end < objects.length ? {continue: String(end), remainingItemCount: objects.length - end} : {})}
        if (this.accepts(request, 'Table')) return this.send(request, response, 200, {...tableOf(type, page, url.searchParams.get('includeObject') ?? 'Metadata', this.objects.version), metadata: metadata})
        if (this.accepts(request, 'PartialObjectMetadataList')) return this.send(request, response, 200, {kind: 'PartialObjectMetadataList', apiVersion: 'meta.k8s.io/v1', metadata: metadata, items: page.map(metadataOf)})
        this.send(request, response, 200, {kind: `${type.kind}List`, apiVersion: type.group ? `${type.group}/${type.version}` : type.version, metadata: metadata, items: page})
    }

    protected found({type, namespace, name}: Call): KubeObject {
        const object: KubeObject | undefined = this.objects.get(type, namespace, name!)
        if (!object) throw new Refusal(status(404, 'NotFound', `${type.resource} "${name}" not found`, {name: name, group: type.group, kind: type.resource}))
        return object
    }

    protected read(call: Call, response: ServerResponse): void {
        const {request, url, type, subresource} = call
        const object: KubeObject = this.found(call)
        if (subresource === 'log') {
            if (url.searchParams.get('container') === 'flood') return this.pour(response)
            if (!url.searchParams.has('follow')) return this.send(request, response, 200, this.logLines(object, Number(url.searchParams.get('tailLines') ?? 20)).join(''))
            response.writeHead(200, {'Content-Type': 'text/plain'})
            response.on('close', this.followLog(object, (line: string): unknown => response.write(line)))
            return
        }
        if (subresource === 'scale') return this.send(request, response, 200, this.scaleOf(object))
        this.send(request, response, 200, this.accepts(request, 'Table') ? tableOf(type, [object], url.searchParams.get('includeObject') ?? 'Metadata', this.objects.version) : object)
    }

    protected scaleOf(object: KubeObject): object {
        return {kind: 'Scale', apiVersion: 'autoscaling/v1', metadata: object.metadata, spec: {replicas: object.spec?.replicas ?? 0}, status: {replicas: object.status?.replicas ?? 0}}
    }

    protected watch(call: Call, response: ServerResponse): void {
        const {request, url, type, namespace} = call
        const [fields, labels] = [url.searchParams.get('fieldSelector') ?? '', url.searchParams.get('labelSelector') ?? '']
        const form = (object: KubeObject): unknown => this.accepts(request, 'Table') ? tableOf(type, [object], url.searchParams.get('includeObject') ?? 'Metadata', object.metadata.resourceVersion ?? '')
            : this.accepts(request, 'PartialObjectMetadata') ? metadataOf(object) : object
        const write = (kind: string, object: unknown): void => {
            //Who does not keep up is cut off, as by the real one
            if (response.writableLength > 8 * 1024 * 1024) return void response.destroy()
            if (!response.destroyed) response.write(`${JSON.stringify({type: kind, object: object})}\n`)
        }
        const pending: Change[] = []
        let listener = (change: Change): unknown => pending.push(change)
        const stop: (() => void) | undefined = this.objects.follow(Number(url.searchParams.get('resourceVersion')), (change: Change): unknown => listener(change))
        if (!stop && this.goneAs === 'status') throw new Refusal(status(410, 'Expired', 'too old resource version'))
        response.writeHead(200, {'Content-Type': 'application/json'}).flushHeaders()
        if (!stop) {
            write('ERROR', status(410, 'Expired', 'too old resource version'))
            return void response.end()
        }
        listener = ({type: changed, kind, object, before}: Change): void => {
            if (changed !== type || (namespace && object.metadata.namespace !== namespace)) return
            const now: boolean = kind !== 'DELETED' && matches(object, fields, labels)
            const then: boolean = !!before && matches(before, fields, labels)
            if (now) write(then ? 'MODIFIED' : 'ADDED', form(object))
            //As it was when it was last in the list, at the version of the change: a pod that has succeeded is still running here
            else if (then) write('DELETED', form({...before!, metadata: {...before!.metadata, resourceVersion: object.metadata.resourceVersion}}))
        }
        pending.forEach(listener)
        const bookmark = (): unknown => write('BOOKMARK', form({apiVersion: type.group ? `${type.group}/${type.version}` : type.version, kind: type.kind, metadata: {name: '', resourceVersion: this.objects.version}} as KubeObject))
        const bookmarks: NodeJS.Timeout | undefined = url.searchParams.get('allowWatchBookmarks') === 'true' ? setInterval(bookmark, this.bookmarkInterval) : undefined
        const seconds: number = Number(url.searchParams.get('timeoutSeconds') ?? 1800)
        const end: NodeJS.Timeout = setTimeout((): unknown => response.end(), seconds * 1000)
        response.on('close', (): void => {
            stop()
            clearInterval(bookmarks)
            clearTimeout(end)
        })
    }

    protected async write(call: Call, body: Buffer): Promise<{ result: unknown, code: number }> {
        const {request, url, type, namespace, name, subresource, method} = call
        const dry: boolean = url.searchParams.has('dryRun')
        const keep = (object: KubeObject): KubeObject => {
            if (dry) return object
            if (type.resource === 'pods' && type.group === '' && !object.status && this.kubelet) setTimeout((): void => this.run(object.metadata.namespace!, object.metadata.name), 50).unref()
            //As the controllers do a moment later
            if (type.resource === 'namespaces') this.objects.put({apiVersion: 'v1', kind: 'ServiceAccount', metadata: {name: 'default', namespace: object.metadata.name}})
            return this.objects.put(object, type)
        }
        if (method === 'DELETE') {
            const object: KubeObject = this.found(call)
            if (!dry) this.objects.remove(type, namespace, name!)
            return {result: type.resource === 'pods' ? object : {kind: 'Status', apiVersion: 'v1', metadata: {}, status: 'Success', details: {name: name, kind: type.resource, uid: object.metadata.uid}}, code: 200}
        }
        const sent = await this.parse(request, body)
        if (method === 'POST' && subresource) {
            const object: KubeObject = this.found(call)
            if (subresource === 'token') {
                const token: string = randomBytes(24).toString('base64url')
                const expires: number = Date.now() + this.tokenLasts * 1000
                this.#tokens.set(token, expires)
                return {result: {...sent, status: {token: token, expirationTimestamp: new Date(expires).toISOString()}}, code: 201}
            }
            if (subresource === 'eviction') {
                const {preconditions, dryRun} = sent.deleteOptions ?? {}
                if (preconditions?.uid && preconditions.uid !== object.metadata.uid) throw new Refusal(status(409, 'Conflict', 'the UID in the precondition does not match'))
                if (!dryRun) this.objects.remove(type, namespace, name!)
                return {result: {kind: 'Status', apiVersion: 'v1', metadata: {}, status: 'Success', code: 201}, code: 201}
            }
            throw new Refusal(status(404, 'NotFound', 'the server could not find the requested resource'))
        }
        if (method === 'POST') {
            this.refuseUnknown(call, '', sent)
            const object: KubeObject = {...sent, metadata: {...sent.metadata, ...(type.namespaced ? {namespace: namespace} : {}), name: sent.metadata.name ?? `${sent.metadata.generateName}${randomBytes(3).toString('hex').slice(0, 5)}`}}
            if (this.objects.get(type, namespace, object.metadata.name)) throw new Refusal(status(409, 'AlreadyExists', `${type.resource} "${object.metadata.name}" already exists`, {name: object.metadata.name, kind: type.resource}))
            return {result: keep(object), code: 201}
        }
        const content: string = (request.headers['content-type'] ?? '').split(';')[0]
        this.refuseUnknown(call, content, sent)
        if (method === 'PATCH' && content === 'application/apply-patch+yaml' && !this.objects.get(type, namespace, name!)) {
            return {result: keep({...sent, metadata: {...sent.metadata, name: name!, ...(type.namespaced ? {namespace: namespace} : {})}}), code: 201}
        }
        const object: KubeObject = this.found(call)
        if (subresource === 'scale') {
            const scale = this.scaleOf(object) as { spec: { replicas: number } }
            const {spec} = (method === 'PUT' ? sent : merge(scale, sent, false)) as { spec: { replicas: number } }
            const changed: KubeObject = keep({...object, spec: {...object.spec, replicas: spec.replicas}})
            return {result: this.scaleOf(changed), code: 200}
        }
        if (method === 'PUT') {
            if (sent.metadata?.resourceVersion && sent.metadata.resourceVersion !== object.metadata.resourceVersion) {
                throw new Refusal(status(409, 'Conflict', `Operation cannot be fulfilled on ${type.resource} "${name}": the object has been modified; please apply your changes to the latest version and try again`, {name: name, kind: type.resource}))
            }
            return {result: keep(sent as KubeObject), code: 200}
        }
        if (content === 'application/json-patch+json') return {result: keep(jsonPatch(object, sent as unknown as { op: string, path: string }[], body.toString()) as KubeObject), code: 200}
        //A role of a binding cannot be changed
        if (object.roleRef && sent.roleRef && JSON.stringify(object.roleRef) !== JSON.stringify(sent.roleRef)) throw new Refusal(status(422, 'Invalid', `${type.kind} "${name}" is invalid: roleRef: cannot change roleRef`))
        return {result: keep(merge(object, sent, content !== 'application/merge-patch+json') as KubeObject), code: 200}
    }

    /**
     * Refuse a field that does not exist. This server knows no schemas: the one that does not exist is "colour". Each way to
     * change something has its own answer
     */
    protected refuseUnknown({url, type, namespace, name, method}: Call, content: string, sent: KubeObject): void {
        const operations: { path: string }[] | undefined = Array.isArray(sent) ? sent : undefined
        const field: string | undefined = operations ? operations.find(({path}: { path: string }): boolean => path.endsWith('/colour'))?.path.slice(1).replaceAll('/', '.')
            : 'colour' in sent ? 'colour' : sent.spec && 'colour' in sent.spec ? 'spec.colour' : undefined
        if (!field) return
        const version: string = type.group ? `${type.group}/${type.version}` : type.version
        //Whatever fieldValidation says, and without a reason
        if (content === 'application/apply-patch+yaml') throw new Refusal({
            kind: 'Status', apiVersion: 'v1', status: 'Failure', code: 500, message: `failed to create typed patch object (${namespace ?? ''}/${name}; ${version}, Kind=${type.kind}): .${field}: field not declared in schema`
        })
        if (url.searchParams.get('fieldValidation') !== 'Strict') return
        const why: string = `strict decoding error: unknown field "${field}"`
        if (method !== 'PATCH') throw new Refusal(status(400, 'BadRequest', `${type.kind} in version "${type.version}" cannot be handled as a ${type.kind}: ${why}`))
        const told: string = content === 'application/strategic-merge-patch+json' ? '"map[spec:map[colour:red]]"' : JSON.stringify(JSON.stringify(this.objects.get(type, namespace, name!)))
        throw new Refusal(status(422, 'Invalid', ` "" is invalid: patch: Invalid value: ${told}: ${why}`, {}))
    }

    /**
     * Let a pod run, as the kubelet does. One whose command is to sleep for a moment ends after it
     */
    protected run(namespace: string, name: string): void {
        const pods: ResourceType = this.objects.type('', 'v1', 'pods')!
        const tell = (phase: string, state: object): void => {
            const pod: KubeObject | undefined = this.objects.get(pods, namespace, name)
            if (!pod) return
            const ready: boolean = phase === 'Running'
            this.objects.put({
                ...pod,
                spec: {nodeName: 'node1', ...pod.spec},
                status: {
                    phase: phase,
                    conditions: [{type: 'Ready', status: ready ? 'True' : 'False'}],
                    containerStatuses: (pod.spec?.containers ?? []).map((container: { name: string }): object => ({name: container.name, ready: ready, restartCount: 0, state: state}))
                }
            }, pods)
        }
        const seconds: string | undefined = this.objects.get(pods, namespace, name)?.spec?.containers?.[0]?.command?.join(' ').match(/^sh -c sleep (\d+)$/)?.[1]
        tell('Running', {running: {startedAt: new Date().toISOString()}})
        if (seconds) setTimeout((): void => tell('Succeeded', {terminated: {exitCode: 0, reason: 'Completed', finishedAt: new Date().toISOString()}}), Number(seconds) * 1000).unref()
    }

    /**
     * Read a body. YAML is read where the package for it is there, as for the editor of the UI
     */
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    protected async parse(request: IncomingMessage, body: Buffer): Promise<any> {
        if (!body.length) return {}
        try {
            return JSON.parse(body.toString())
        } catch {
            const name: string = 'yaml'
            const yaml: { parse(text: string): unknown } | undefined = /yaml/.test(request.headers['content-type'] ?? '') ? await import(name).catch((): undefined => undefined) : undefined
            if (!yaml) throw new Refusal(status(400, 'BadRequest', 'the object provided is unrecognized'))
            return yaml.parse(body.toString())
        }
    }

    // ------------------------------------------------------------------------------------------ logs and terminals

    protected logLines(object: KubeObject, lines: number): string[] {
        return Array.from({length: Math.min(lines, 1000)}, (_: unknown, index: number): string => `${new Date(Date.now() - (lines - index) * 1000).toISOString()} ${object.metadata.name} handled request ${index + 1}\n`)
    }

    protected followLog(object: KubeObject, write: (line: string) => unknown): () => void {
        let number: number = 0
        this.logLines(object, 5).forEach(write)
        const timer: NodeJS.Timeout = setInterval((): unknown => write(`${new Date().toISOString()} ${object.metadata.name} handled 请求 ${++number}\n`), this.logInterval)
        return (): void => clearInterval(timer)
    }

    protected upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): void {
        if (this.#mode === 'hang') return
        const user: User = this.authenticate(request)
        const call: Call = this.callOf(request, user, new URL(request.url!, 'https://kube').pathname.split('/').slice(1).map(decodeURIComponent), true)
        const object: KubeObject = this.found(call)
        if (!['exec', 'attach', 'log'].includes(call.subresource ?? '')) throw new Refusal(status(400, 'BadRequest', 'Upgrade request required'))
        this.#terminals.handleUpgrade(request, socket, head, (client: WebSocket): void => {
            client.on('error', (): void => undefined)
            if (call.subresource === 'log') {
                //The real one begins with an empty message
                client.send(Buffer.alloc(0))
                if (call.url.searchParams.get('follow') !== 'true') {
                    this.logLines(object, Number(call.url.searchParams.get('tailLines') ?? 20)).forEach((line: string): void => client.send(Buffer.from(line)))
                    return client.close()
                }
                client.on('close', this.followLog(object, (line: string): void => client.send(Buffer.from(line))))
                return
            }
            this.terminal(client, call)
        })
    }

    /**
     * A shell that knows a few commands
     */
    protected terminal(client: WebSocket, {url, name}: Call): void {
        const command: string[] = url.searchParams.getAll('command')
        const tty: boolean = url.searchParams.get('tty') === 'true'
        const say = (channel: number, text: string): void => client.send(Buffer.concat([Buffer.from([channel]), Buffer.from(tty ? text.replaceAll('\n', '\r\n') : text)]))
        const end = (code: number): void => {
            client.send(Buffer.concat([Buffer.from([3]), Buffer.from(JSON.stringify(code
                ? {metadata: {}, status: 'Failure', message: `command terminated with non-zero exit code: command terminated with exit code ${code}`, reason: 'NonZeroExitCode', details: {causes: [{reason: 'ExitCode', message: String(code)}]}}
                : {metadata: {}, status: 'Success'}))]))
            client.close()
        }
        /**
         * @returns the exit code; undefined when the shell has ended, or goes on saying something
         */
        const run = ([program, ...words]: string[]): number | undefined => {
            if (program === 'exit') {
                end(Number(words[0] ?? 0))
                return undefined
            }
            if (program === 'echo') say(words.includes('>&2') ? 2 : 1, `${words.filter((word: string): boolean => word !== '>&2').join(' ')}\n`)
            else if (program === 'stty') say(1, `${this.sizes.at(-1)?.Height ?? 24} ${this.sizes.at(-1)?.Width ?? 80}\n`)
            else if (program === 'hostname') say(1, `${name}\n`)
            else if (program === 'ls') say(1, 'bin  etc  proc  tmp  usr  var\n')
            else if (program === 'flood') {
                this.flood(client)
                return undefined
            } else if (program) {
                say(2, `sh: ${program}: not found\n`)
                return 127
            }
            return 0
        }
        const runLine = (line: string): number | undefined => {
            let code: number | undefined = 0
            for (const part of line.replaceAll('"', '').split(';')) if (code !== undefined) code = run(part.trim().split(/\s+/))
            return code
        }
        const shell: boolean = /(^|\/)(sh|bash|ash)$/.test(command[0] ?? 'sh')
        if (!shell || command[1] === '-c') {
            const code: number | undefined = shell ? runLine(command[2] ?? '') : run(command)
            if (code !== undefined) end(code)
            return
        }
        const prompt: string = tty ? '/ # ' : ''
        let line: string = ''
        if (prompt) say(1, prompt)
        client.on('message', (data: Buffer): void => {
            const text: string = data.subarray(1).toString('utf8')
            if (data[0] === 4) this.sizes.push(JSON.parse(text))
            //v5: the input is closed
            else if (data[0] === 255) end(0)
            else if (data[0] === 0) {
                if (tty) say(1, text.replaceAll('\r', '\n').replaceAll('\u007f', '\b \b'))
                for (const character of text) {
                    if (character === '\u007f') line = line.slice(0, -1)
                    else if (character !== '\r' && character !== '\n') line += character
                    else {
                        const typed: string = line
                        line = ''
                        if (runLine(typed) === undefined) return
                        if (prompt) say(1, prompt)
                    }
                }
            }
        })
    }

    /**
     * A log without an end, as fast as it is read
     */
    protected pour(response: ServerResponse): void {
        const chunk: Buffer = Buffer.alloc(64 * 1024, 'y\n')
        response.writeHead(200, {'Content-Type': 'text/plain'})
        const go = (): void => {
            if (response.destroyed) return
            do this.flooded += chunk.length
            while (response.write(chunk))
            response.once('drain', go)
        }
        go()
    }

    /**
     * Say more than anybody can read
     */
    protected flood(client: WebSocket): void {
        const chunk: Buffer = Buffer.alloc(32 * 1024, 'y')
        chunk[0] = 1
        const timer: NodeJS.Timeout = setInterval((): void => {
            while (client.readyState === client.OPEN && client.bufferedAmount < 1024 * 1024) {
                this.flooded += chunk.length
                client.send(chunk)
            }
        }, 2)
        client.on('close', (): void => clearInterval(timer))
    }
}
