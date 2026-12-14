import {after, afterEach, before, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {Application, type ApplicationOptions} from 'lakutata'
import {mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import http, {type IncomingHttpHeaders, type IncomingMessage} from 'node:http'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {fileURLToPath} from 'node:url'
import {gunzipSync} from 'node:zlib'
import type {KubeStatus, LiveMessage} from 'shared/live'
import {goJson, reasonOfStatus} from 'shared/live'
import {WebSocket} from 'ws'
import type {ClusterApi} from '../components/ClusterApi.js'
import type {KubeAuditEntry} from '../web/AuditSink.js'
import type {Topics} from '../web/Topics.js'
import {FakeKube, type RecordedRequest} from './fixtures/kube/FakeKube.js'
import {type KubeObject, status} from './fixtures/kube/objects.js'
import {fillSmall} from './fixtures/kube/samples.js'
import {StandIn, type StandInSession} from './fixtures/StandIn.js'

const PODS: string = '/api/v1/namespaces/shop/pods'

const SECRETS: string = '/api/v1/namespaces/shop/secrets'

/**
 * The value in the Secret of the sample cluster: in base64, and as kubectl apply leaves it in an annotation
 */
const VALUES: RegExp = /sample-value|c2FtcGxlLXZhbHVl/

interface Answer {
    status: number
    headers: IncomingHttpHeaders
    body: Buffer
    text: string
}

interface AskOptions {
    method?: string
    headers?: Record<string, string>
    body?: string | Buffer
    chunked?: boolean
}

async function until(condition: () => unknown, what: string, milliseconds: number = 5000): Promise<void> {
    const end: number = Date.now() + milliseconds
    while (!condition()) {
        if (Date.now() > end) throw new Error(`Not in time: ${what}`)
        await sleep(5)
    }
}

describe('The gateway', {timeout: 120000}, (): void => {
    let kube: FakeKube
    let door: StandIn
    let directory: string
    let app: Application
    let api: ClusterApi
    let session: StandInSession
    let entries: KubeAuditEntry[]
    let quitted: boolean = false

    async function launch(): Promise<void> {
        directory = mkdtempSync(path.join(tmpdir(), 'k3n-'))
        kube = await new FakeKube().start()
        kube.logInterval = 20
        fillSmall(kube)
        writeFileSync(path.join(directory, 'kubeconfig'), kube.kubeconfig)
        door = new StandIn()
        const options: ApplicationOptions = door.application({address: '127.0.0.1', port: kube.port, kubeconfig: path.join(directory, 'kubeconfig')})
        Object.assign(options.components!.clusterApi!, {checkInterval: 50, retryInterval: 20, checkTimeout: 500, connectTimeout: 500, answerTimeout: 2000, verdictLasts: 1})
        Object.assign(options.components!.liveChannel!, {patience: 300, ping: 400})
        Object.assign(options.components!.log!, {level: 'silent'})
        app = await new Promise<Application>((resolve: (app: Application) => void, reject: (error: Error) => void): void => {
            Application.run(options).onLaunched((launched: Application): void => resolve(launched)).onFatalException((error: Error): void => reject(error))
        })
        api = await app.getObject<ClusterApi>('clusterApi')
        await api.ready(AbortSignal.timeout(5000))
    }

    async function quit(): Promise<void> {
        quitted = true
        await app.dispose()
        await kube.stop()
        rmSync(directory, {recursive: true})
    }

    before(launch)

    after((): unknown => app && !quitted && quit())

    beforeEach(async (): Promise<void> => {
        session = door.open('administrator', 'alice')
        entries = []
        door.audit = (entry: KubeAuditEntry): void => void entries.push(entry)
        kube.interferences.length = 0
        kube.delay = 0
        kube.withoutTables = false
        kube.protocols = ['v5.channel.k8s.io', 'v4.channel.k8s.io', 'binary.k8s.io']
        kube.requests.length = 0
    })

    afterEach((): void => {
        for (const open of door.sessions.values()) open.end()
        door.sessions.clear()
    })

    /**
     * Ask as a browser does
     */
    function ask(url: string, {method = 'GET', headers = {}, body, chunked}: AskOptions = {}, by: StandInSession | undefined = session): Promise<Answer> {
        return new Promise((resolve: (answer: Answer) => void, reject: (error: Error) => void): void => {
            const request = http.request({
                host: '127.0.0.1', port: door.port, path: url, method: method,
                headers: {...(by ? {Cookie: `session=${by.id}`} : {}), ...(body && !chunked ? {'Content-Length': Buffer.byteLength(body)} : {}), ...headers}
            }, (response: IncomingMessage): void => {
                const chunks: Buffer[] = []
                response.on('error', reject).on('data', (chunk: Buffer): unknown => chunks.push(chunk)).on('end', (): void => {
                    const content: Buffer = Buffer.concat(chunks)
                    resolve({status: response.statusCode!, headers: response.headers, body: content, text: content.toString('utf8')})
                })
            }).on('error', reject)
            if (chunked && body) request.write(body.slice(0, 10))
            request.end(chunked && body ? body.slice(10) : body)
        })
    }

    const askKube = (url: string, options?: AskOptions, by?: StandInSession): Promise<Answer> => ask(`/api/k8s${url}`, options, by)

    const reasonIn = ({text}: Answer): string => (JSON.parse(text) as KubeStatus).reason!

    /**
     * The requests that came through the gateway for a person
     */
    const passed = (part: string = ''): RecordedRequest[] => kube.requests.filter(({rawHeaders, url}: RecordedRequest): boolean => rawHeaders.includes('Authorization') && url.includes(part))

    const podNames = (): string[] => kube.objects.list(kube.objects.type('', 'v1', 'pods')!, 'shop').map(({metadata}: KubeObject): string => metadata.name)

    describe('passes requests on', (): void => {

        it('with the headers of the person, and nothing of the browser but what says what is wanted', async (): Promise<void> => {
            const answer: Answer = await askKube(`${PODS}?limit=500`, {
                headers: {
                    Accept: 'application/json', 'Accept-Encoding': 'gzip', 'User-Agent': 'browser', Origin: 'https://nas.lan', 'X-K3nest-Key': 'key', Authorization: 'Bearer mine',
                    'Impersonate-User': 'system:admin', 'Impersonate-Group': 'system:masters', 'X-Remote-User': 'root', 'X-Forwarded-For': '1.2.3.4'
                }
            })
            assert.strictEqual(answer.status, 200)
            assert.strictEqual(JSON.parse(answer.text).kind, 'PodList')
            const [{rawHeaders, user}] = passed()
            assert.strictEqual(user!.name, 'k3nest:alice')
            const names: string[] = rawHeaders.filter((_: string, index: number): boolean => index % 2 === 0).map((name: string): string => name.toLowerCase()).sort()
            assert.deepStrictEqual(names, ['accept', 'accept-encoding', 'authorization', 'connection', 'host', 'impersonate-group', 'impersonate-uid', 'impersonate-user'])
            assert.ok(!rawHeaders.some((text: string): boolean => /mine|system:|root|session=/.test(text)))
        })

        it('and gives back what is for a browser, as a thing that is no page', async (): Promise<void> => {
            const {headers} = await askKube(PODS)
            assert.deepStrictEqual([headers['cache-control'], headers['x-content-type-options'], headers['content-security-policy'], headers['content-type']], ['no-store, no-transform', 'nosniff', 'sandbox', 'application/json'])
            assert.ok(headers['audit-id'])
            assert.ok(!Object.keys(headers).some((name: string): boolean => name.startsWith('x-kubernetes')))
        })

        it('only for who is signed in', async (): Promise<void> => {
            const answer: Answer = await new Promise((resolve: (answer: Answer) => void): unknown => http.get({host: '127.0.0.1', port: door.port, path: `/api/k8s${PODS}`}, (response: IncomingMessage): void => {
                response.resume()
                resolve({status: response.statusCode!, headers: response.headers, body: Buffer.alloc(0), text: ''})
            }))
            assert.strictEqual(answer.status, 401)
            assert.strictEqual(passed().length, 0)
        })

        it('without a user never', async (): Promise<void> => {
            for (const role of ['viewer', 'operator', 'administrator'] as const) {
                const by: StandInSession = door.open(role)
                await askKube(PODS, {}, by)
                await askKube(`${PODS}/none`, {method: 'DELETE'}, by)
                await door.issue(by, 'channel', {type: 'kube', path: `${PODS}/${podNames()[0]}/log?follow=true`})
            }
            assert.ok(passed().length >= 9)
            for (const {rawHeaders} of passed()) assert.strictEqual(rawHeaders.filter((name: string): boolean => name === 'Impersonate-User').length, 1)
        })

        it('with the body as it was typed, and every kind of patch', async (): Promise<void> => {
            const url: string = '/apis/apps/v1/namespaces/shop/deployments/web'
            const body: string = '{ "metadata": {"annotations": {"note": "用户  \\u00e9"}} }  \n'
            for (const type of ['application/merge-patch+json', 'application/strategic-merge-patch+json', 'application/apply-patch+yaml; charset=utf-8']) {
                kube.bodies.length = 0
                assert.strictEqual((await askKube(url, {method: 'PATCH', headers: {'Content-Type': type}, body: body, chunked: type.includes('strategic')})).status, 200)
                assert.deepStrictEqual(kube.bodies.filter((text: string): boolean => text.includes('note')), [body])
            }
            assert.strictEqual(kube.objects.get(kube.objects.type('apps', 'v1', 'deployments')!, 'shop', 'web')!.metadata.annotations!.note, '用户  é')
        })

        it('but no form, no body without a type, and none that is too long', async (): Promise<void> => {
            const send = (type: string | undefined, body: string | Buffer, chunked: boolean = false): Promise<Answer> => askKube('/api/v1/namespaces/shop/configmaps', {method: 'POST', headers: type ? {'Content-Type': type} : {}, body: body, chunked: chunked})
            for (const type of ['application/x-www-form-urlencoded', 'text/plain', 'multipart/form-data; boundary=x', undefined]) assert.strictEqual(reasonIn(await send(type, '{}')), 'E_KUBE_TYPE')
            assert.strictEqual(reasonIn(await askKube(PODS, {body: '{}', headers: {'Content-Type': 'application/json'}})), 'E_KUBE_TYPE')
            const long: Buffer = Buffer.alloc(3 * 1024 * 1024 + 1, ' ')
            for (const chunked of [false, true]) {
                //The connection may be gone before all of it is sent
                const answer: Answer | undefined = await send('application/json', long, chunked).catch((): undefined => undefined)
                if (answer) assert.deepStrictEqual([answer.status, reasonIn(answer)], [413, 'E_TOO_LARGE'])
            }
            assert.strictEqual(kube.bodies.filter((text: string): boolean => text.length > 1000000).length, 0)
        })

        it('and the next one on the same connection, whatever became of the body before it', async (): Promise<void> => {
            const agent: http.Agent = new http.Agent({keepAlive: true, maxSockets: 1})
            const send = (method: string, url: string, type: string): Promise<number> => new Promise((resolve: (status: number) => void, reject: (error: Error) => void): void => {
                const request = http.request({host: '127.0.0.1', port: door.port, agent: agent, method: method, path: `/api/k8s${url}`, headers: {Cookie: `session=${session.id}`, ...(type ? {'Content-Type': type} : {})}}, (response: IncomingMessage): void => {
                    response.resume().on('end', (): void => resolve(response.statusCode!)).on('error', reject)
                }).on('error', reject)
                if (type) request.write('{}')
                request.end()
            })
            await kube.become('refuse')
            assert.strictEqual(await send('POST', '/api/v1/namespaces/shop/configmaps', 'application/json'), 503)
            await until((): boolean => api.state.state === 'down', 'down')
            assert.strictEqual(await send('POST', '/api/v1/namespaces/shop/configmaps', 'application/json'), 503)
            assert.strictEqual(await send('POST', '/api/v1/namespaces/shop/configmaps', 'text/plain'), 503)
            await kube.become('up')
            await api.ready(AbortSignal.timeout(5000))
            assert.strictEqual(await send('POST', '/api/v1/namespaces/shop/configmaps', 'text/plain'), 415)
            assert.strictEqual(await send('GET', PODS, ''), 200)
            agent.destroy()
        })

        it('compressed by Kubernetes, not by k3nest', async (): Promise<void> => {
            for (let index: number = 0; index < 300; index++) kube.objects.put({apiVersion: 'v1', kind: 'ConfigMap', metadata: {name: `large-${index}`, namespace: 'blog'}, data: {text: 'x'.repeat(1000)}})
            const answer: Answer = await askKube('/api/v1/namespaces/blog/configmaps', {headers: {'Accept-Encoding': 'gzip'}})
            assert.strictEqual(answer.headers['content-encoding'], 'gzip')
            assert.ok(answer.body.length < 50000)
            assert.strictEqual(JSON.parse(gunzipSync(answer.body).toString()).items.length >= 300, true)
            assert.strictEqual((await askKube('/api/v1/namespaces/blog/configmaps')).headers['content-encoding'], undefined)
        })

        it('and the errors of Kubernetes as they are', async (): Promise<void> => {
            const missing: Answer = await askKube(`${PODS}/none`)
            assert.deepStrictEqual([missing.status, reasonIn(missing)], [404, 'NotFound'])
            assert.deepStrictEqual(reasonOfStatus(JSON.parse(missing.text)).code, 'K8S_NotFound')
            kube.interferences.push({resource: 'pods', times: 1, answer: status(429, 'TooManyRequests', 'slow down', {retryAfterSeconds: 3})})
            const busy: Answer = await askKube(PODS)
            assert.deepStrictEqual([busy.status, busy.headers['retry-after']], [429, '3'])
            //Of an API that is not there comes no Status, and of a JSON patch whose test fails not what it was
            const unknown: Answer = await askKube('/apis/nothing.example/v1/things')
            assert.deepStrictEqual([unknown.status, unknown.text], [404, '404 page not found\n'])
            const patched: Answer = await askKube(`${PODS}/${podNames()[0]}`, {
                method: 'PATCH', headers: {'Content-Type': 'application/json-patch+json'}, body: JSON.stringify([{op: 'test', path: '/metadata/name', value: 'other'}])
            })
            assert.deepStrictEqual([patched.status, reasonIn(patched), JSON.parse(patched.text).message], [422, 'Invalid', 'the server rejected our request due to an error in our request'])
        })

        it('and takes a JSON patch that tests a text only when it is written as Kubernetes writes it', async (): Promise<void> => {
            const url: string = `${PODS}/${podNames()[0]}`
            const send = async (body: string): Promise<number> => (await askKube(url, {method: 'PATCH', headers: {'Content-Type': 'application/json-patch+json'}, body: body})).status
            const run: string = 'cd /www && httpd -f > /dev/null'
            const tested: object[] = [{op: 'test', path: '/metadata/annotations/run', value: run}]
            assert.strictEqual(await send(goJson([{op: 'add', path: '/metadata/annotations', value: {run: run}}])), 200)
            assert.deepStrictEqual([await send(JSON.stringify(tested)), await send(goJson(tested))], [422, 200])
            assert.strictEqual(JSON.parse((await askKube(url)).text).metadata.annotations.run, run)
        })

        it('and tells what is wrong with a field, and not the whole object with it', async (): Promise<void> => {
            const url: string = `${PODS}/${podNames()[0]}?dryRun=All&fieldManager=k3nest&fieldValidation=Strict`
            const refused = async (method: string, type: string, body: unknown): Promise<unknown[]> => {
                const answer: Answer = await askKube(url, {method: method, headers: {'Content-Type': type}, body: JSON.stringify(body)})
                const {code, raw} = reasonOfStatus(JSON.parse(answer.text))
                return [answer.status, code, raw]
            }
            const why: string = 'strict decoding error: unknown field "spec.colour"'
            const patch: object = {spec: {colour: 'red'}}
            assert.deepStrictEqual(await refused('PATCH', 'application/strategic-merge-patch+json', patch), [422, 'K8S_Invalid', why])
            assert.deepStrictEqual(await refused('PATCH', 'application/merge-patch+json', patch), [422, 'K8S_Invalid', why])
            assert.deepStrictEqual(await refused('PATCH', 'application/json-patch+json', [{op: 'add', path: '/spec/colour', value: 'red'}]), [422, 'K8S_Invalid', why])
            assert.deepStrictEqual(await refused('PUT', 'application/json', patch), [400, 'K8S_BadRequest', `Pod in version "v1" cannot be handled as a Pod: ${why}`])
            assert.deepStrictEqual(await refused('PATCH', 'application/apply-patch+yaml', patch), [500, 'K8S_Unknown', `failed to create typed patch object (shop/${podNames()[0]}; v1, Kind=Pod): .spec.colour: field not declared in schema`])
        })

        it('and says when it is not Kubernetes that refuses, but a node behind it', async (): Promise<void> => {
            kube.interferences.push({resource: 'pods/log', answer: status(401, 'Unauthorized', 'the kubelet wants to know who asks')})
            const tokens = (): number => kube.requests.filter(({url}): boolean => url.endsWith('/token')).length
            const before: number = tokens()
            const answer: Answer = await askKube(`${PODS}/${podNames()[0]}/log`)
            assert.deepStrictEqual([answer.status, reasonIn(answer)], [502, 'E_CLUSTER_BEHIND'])
            kube.interferences.splice(0)
            assert.strictEqual((await askKube(`${PODS}/${podNames()[0]}/log`)).status, 200)
            assert.strictEqual(tokens(), before)
            await sleep(20)
        })

        it('and never a 401 of Kubernetes, which would sign the person out', async (): Promise<void> => {
            kube.revokeTokens()
            const answer: Answer = await askKube(PODS)
            assert.deepStrictEqual([answer.status, reasonIn(answer)], [502, 'E_CLUSTER_CREDENTIAL'])
            await until((): boolean => {
                try {
                    return !!api.as({user: 'k3nest:a', groups: ['k3nest:viewers']})
                } catch {
                    return false
                }
            }, 'another token')
            assert.strictEqual((await askKube(PODS)).status, 200)
        })

        it('and says at once when the cluster is down', async (): Promise<void> => {
            await kube.become('refuse')
            const [first] = await Promise.all([askKube(PODS), until((): boolean => api.state.state === 'down', 'down')])
            assert.strictEqual(first.status, 503)
            const begun: number = Date.now()
            const answer: Answer = await askKube(PODS)
            assert.ok(Date.now() - begun < 200)
            const told: KubeStatus = JSON.parse(answer.text)
            assert.deepStrictEqual([answer.status, answer.headers['retry-after'], told.kind, told.reason], [503, '2', 'Status', 'E_CLUSTER_DOWN'])
            assert.deepStrictEqual(reasonOfStatus(told), {code: 'E_CLUSTER_DOWN', params: {since: api.state.since, cause: 'E_API_UNREACHABLE'}, raw: told.message})
            await kube.become('up')
            await api.ready(AbortSignal.timeout(5000))
            assert.strictEqual((await askKube(PODS)).status, 200)
        })

        it('and lets go of Kubernetes when the browser goes, or the session ends', async (): Promise<void> => {
            for (const leave of [(request: http.ClientRequest): unknown => request.destroy(), (): void => session.end()]) {
                kube.flooded = 0
                let gone: boolean = false
                const request = http.get({host: '127.0.0.1', port: door.port, path: `/api/k8s${PODS}/${podNames()[0]}/log?container=flood`, headers: {Cookie: `session=${session.id}`}}, (response: IncomingMessage): void => void response.on('error', (): void => undefined).resume())
                request.on('error', (): void => undefined).on('close', (): void => void (gone = true))
                await until((): boolean => kube.flooded > 1024 * 1024, 'some of the log')
                leave(request)
                await until((): boolean => gone, 'the end at the browser')
                await sleep(50)
                const said: number = kube.flooded
                await sleep(50)
                assert.strictEqual(kube.flooded, said)
            }
        })

        it('and keeps Kubernetes waiting for a browser that does not read', async (): Promise<void> => {
            kube.flooded = 0
            const response: IncomingMessage = await new Promise((resolve: (response: IncomingMessage) => void): unknown => http.get({host: '127.0.0.1', port: door.port, path: `/api/k8s${PODS}/${podNames()[0]}/log?container=flood`, headers: {Cookie: `session=${session.id}`}}, resolve))
            response.on('error', (): void => undefined)
            await sleep(500)
            const said: number = kube.flooded
            await sleep(500)
            assert.ok(kube.flooded - said < 1024 * 1024, `${kube.flooded - said} bytes more`)
            assert.ok(said < 16 * 1024 * 1024, `${said} bytes`)
            response.destroy()
        })

        it('but not more than some at the same time', async (): Promise<void> => {
            kube.delay = 300
            const answers: Answer[] = await Promise.all(Array.from({length: 45}, (): Promise<Answer> => askKube(PODS)))
            assert.strictEqual(answers.filter((answer: Answer): boolean => answer.status === 429 && reasonIn(answer) === 'E_LIMIT').length, 5)
            kube.delay = 0
            assert.strictEqual((await askKube(PODS)).status, 200)
        })
    })

    describe('keeps Secrets', (): void => {

        it('out of lists, whatever form is asked for', async (): Promise<void> => {
            for (const accept of ['application/json', 'application/json;as=Table;v=v1;g=meta.k8s.io,application/json', 'application/yaml', 'application/json;as=PartialObjectMetadataList;v=v1;g=meta.k8s.io']) {
                for (const query of ['', '?includeObject=Object', '?includeObject=Metadata']) {
                    const answer: Answer = await askKube(`${SECRETS}${query}`, {headers: {Accept: accept, 'Accept-Encoding': 'gzip'}})
                    assert.strictEqual(answer.status, 200)
                    assert.doesNotMatch(answer.text, VALUES)
                    assert.deepStrictEqual(JSON.parse(answer.text).rows.map(({cells}: { cells: unknown[] }): unknown[] => cells.slice(0, 3)), [['db', 'Opaque', 1]])
                }
            }
            assert.strictEqual(reasonIn(await askKube('/api/v1/secrets')), 'E_SECRETS_NAMESPACE')
        })

        it('to itself when Kubernetes does not answer with a table', async (): Promise<void> => {
            kube.withoutTables = true
            const answer: Answer = await askKube(SECRETS)
            assert.deepStrictEqual([answer.status, reasonIn(answer)], [502, 'E_CLUSTER_ANSWER'])
            assert.doesNotMatch(answer.text, VALUES)
        })

        it('from who may not read them, and says so in the words of Kubernetes', async (): Promise<void> => {
            const viewer: StandInSession = door.open('viewer')
            for (const url of [SECRETS, `${SECRETS}/db`]) {
                const answer: Answer = await askKube(url, {}, viewer)
                assert.deepStrictEqual([answer.status, reasonIn(answer)], [403, 'Forbidden'])
            }
            assert.deepStrictEqual(entries.map(({action, target, result}: KubeAuditEntry): unknown => [action, target, result]), [['kube.secret.read', `${SECRETS}/db`, 403]])
        })

        it('in mind when one is read, before it is given', async (): Promise<void> => {
            assert.match((await askKube(`${SECRETS}/db`)).text, VALUES)
            assert.deepStrictEqual(entries, [{session: session, action: 'kube.secret.read', target: `${SECRETS}/db`, result: 200, params: {}}])
            door.audit = (): void => {
                throw new Error('The disk is full')
            }
            const answer: Answer = await askKube(`${SECRETS}/db`)
            assert.deepStrictEqual([answer.status, reasonIn(answer)], [500, 'E_AUDIT'])
            assert.doesNotMatch(answer.text, VALUES)
        })

        it('back until it is written down who gets it, and no refusal waits for that', async (): Promise<void> => {
            const viewer: StandInSession = door.open('viewer')
            let write: (() => void) | undefined
            const noted: unknown[] = []
            door.audit = ({result}: KubeAuditEntry, confirmed: boolean): void | Promise<void> => {
                noted.push([result, confirmed])
                if (confirmed) return new Promise((resolve: () => void): void => void (write = resolve))
            }
            let answered: boolean = false
            const reading: Promise<Answer> = askKube(`${SECRETS}/db`).finally((): void => void (answered = true))
            await until((): unknown => write, 'the entry')
            await sleep(100)
            assert.strictEqual(answered, false)
            assert.strictEqual((await askKube(`${SECRETS}/db`, {}, viewer)).status, 403)
            assert.deepStrictEqual(noted, [[200, true], [403, false]])
            write!()
            assert.match((await reading).text, VALUES)
        })

        it('from who changed one, when that cannot be written down, and says that it was done', async (): Promise<void> => {
            door.audit = (): void => {
                throw new Error('The disk is full')
            }
            const answer: Answer = await askKube(`${SECRETS}/db`, {method: 'PATCH', headers: {'Content-Type': 'application/merge-patch+json'}, body: JSON.stringify({metadata: {labels: {a: 'b'}}})})
            assert.deepStrictEqual([answer.status, reasonIn(answer), JSON.parse(answer.text).details.params], [500, 'E_AUDIT', {done: 1}])
            assert.doesNotMatch(answer.text, VALUES)
        })

        it('no questions in mind, which change nothing', async (): Promise<void> => {
            for (const [url, kind] of [['/apis/authentication.k8s.io/v1/selfsubjectreviews', 'SelfSubjectReview'], ['/apis/authorization.k8s.io/v1/selfsubjectrulesreviews', 'SelfSubjectRulesReview'], ['/apis/authorization.k8s.io/v1/selfsubjectaccessreviews', 'SelfSubjectAccessReview']]) {
                const answer: Answer = await askKube(url, {method: 'POST', headers: {'Content-Type': 'application/json'}, body: JSON.stringify({kind: kind, spec: {}})})
                assert.strictEqual(answer.status, 201, answer.text)
            }
            assert.deepStrictEqual(entries, [])
        })

        it('out of the entries about what was changed', async (): Promise<void> => {
            const body: string = JSON.stringify({data: {password: 'bmV3LXZhbHVl'}})
            await askKube(`${SECRETS}/db?dryRun=All`, {method: 'PATCH', headers: {'Content-Type': 'application/merge-patch+json'}, body: body})
            await askKube('/apis/authorization.k8s.io/v1/selfsubjectrulesreviews', {method: 'POST', headers: {'Content-Type': 'application/json'}, body: '{"spec":{"namespace":"shop"}}'})
            await askKube(`${PODS}/${podNames()[0]}`)
            assert.deepStrictEqual(entries, [{session: session, action: 'kube.write', target: `${SECRETS}/db`, result: 200, params: {method: 'PATCH', dryRun: 'All'}}])
        })
    })

    /**
     * A page with its live channel
     */
    async function page(by: StandInSession = session): Promise<{ socket: WebSocket, got: LiveMessage[], send(message: object): void, of(id: number): unknown[], end(id: number): string | undefined, closed(): number | undefined }> {
        const ticket: string = await door.issue(by, 'channel', {type: 'live'})
        const socket: WebSocket = new WebSocket(`ws://127.0.0.1:${door.port}/api/channel/${ticket}`)
        const got: LiveMessage[] = []
        let code: number | undefined
        socket.on('message', (data: Buffer): unknown => got.push(JSON.parse(data.toString('utf8'))))
        socket.on('close', (closing: number): void => void (code = closing)).on('error', (): void => undefined)
        await new Promise<void>((resolve: () => void, reject: (error: Error) => void): unknown => socket.once('open', resolve).once('error', reject))
        return {
            socket: socket,
            got: got,
            send: (message: object): void => socket.send(JSON.stringify(message)),
            of: (id: number): unknown[] => got.flatMap((message: LiveMessage): unknown[] => 'id' in message && message.id === id && 'event' in message ? [message.event] : []),
            end: (id: number): string | undefined => got.flatMap((message: LiveMessage): string[] => 'id' in message && message.id === id && 'end' in message ? [message.end.reason] : [])[0],
            closed: (): number | undefined => code
        }
    }

    const pod = (name: string, text: string = ''): KubeObject => ({apiVersion: 'v1', kind: 'Pod', metadata: {name: name, namespace: 'shop', annotations: {text: text}}, spec: {nodeName: 'node1'}, status: {phase: 'Running'}})

    describe('keeps a page up to date', (): void => {

        it('with the events of several lists, as Kubernetes tells them', async (): Promise<void> => {
            const {send, of, end, socket} = await page()
            const from: string = kube.objects.version
            send({op: 'watch', id: 1, path: PODS, from: from})
            send({op: 'watch', id: 2, path: PODS, from: from, as: 'table', includeObject: 'None', fieldSelector: 'metadata.name=two'})
            send({op: 'watch', id: 3, path: PODS, from: from, as: 'metadata'})
            kube.objects.put(pod('one', '用户 "quoted"  '))
            kube.objects.put(pod('two'))
            kube.objects.remove(kube.objects.type('', 'v1', 'pods')!, 'shop', 'one')
            await until((): boolean => of(1).length === 3 && of(2).length === 1 && of(3).length === 3, 'the events')
            const events = of(1) as { type: string, object: KubeObject }[]
            assert.deepStrictEqual(events.map(({type, object}): string[] => [type, object.metadata.name]), [['ADDED', 'one'], ['ADDED', 'two'], ['DELETED', 'one']])
            assert.strictEqual(events[0].object.metadata.annotations!.text, '用户 "quoted"  ')
            assert.strictEqual((of(2) as { object: { rows: { cells: string[] }[] } }[])[0].object.rows[0].cells[0], 'two')
            assert.strictEqual((of(3) as { object: KubeObject }[])[0].object.spec, undefined)
            send({op: 'stop', id: 1})
            await until((): boolean => passed('watch=1').length === 3, 'all the watches')
            await sleep(50)
            kube.objects.put(pod('three'))
            await until((): boolean => of(3).length === 4, 'the event')
            assert.strictEqual(of(1).length, 3)
            assert.strictEqual(end(1), undefined)
            assert.ok(passed('watch=1').every(({url}: RecordedRequest): boolean => url.includes('allowWatchBookmarks=true')))
            socket.close()
        })

        it('with what leaves a list as it last was in it, not as it is now', async (): Promise<void> => {
            const {send, of, socket} = await page()
            send({op: 'watch', id: 1, path: PODS, from: kube.objects.version, fieldSelector: 'status.phase!=Succeeded,metadata.name=ending'})
            for (const phase of ['Running', 'Succeeded']) kube.objects.put({...pod('ending'), status: {phase: phase}})
            await until((): boolean => of(1).length === 2, 'the events')
            const [, left] = of(1) as { type: string, object: KubeObject }[]
            assert.deepStrictEqual([left.type, left.object.status.phase], ['DELETED', 'Running'])
            socket.close()
        })

        it('and tells why something ends', async (): Promise<void> => {
            const {send, of, end, got, socket} = await page(door.open('viewer'))
            const from: string = kube.objects.version
            kube.objects.put(pod('late'))
            kube.objects.compact()
            send({op: 'watch', id: 1, path: PODS, from: from})
            send({op: 'watch', id: 2, path: SECRETS, from: kube.objects.version})
            send({op: 'watch', id: 3, path: '/api/v1/nodes/node1/proxy', from: '1'})
            send({op: 'watch', id: 4, path: `${PODS}/late`, from: '1'})
            send({op: 'watch', id: 5, path: PODS, from: '1&x=1'})
            send({op: 'watch', id: 6, path: '/apis/example.com/v1/things', from: '1'})
            send({op: 'topic', id: 7, topic: 'nothing'})
            send({op: 'dance', id: 8})
            await until((): boolean => [1, 2, 3, 4, 5, 6, 7, 8].every((id: number): unknown => end(id)), 'the ends')
            assert.deepStrictEqual([1, 2, 3, 4, 5, 6, 7, 8].map(end), ['gone', 'denied', 'refused', 'refused', 'refused', 'refused', 'refused', 'refused'])
            const denied = got.find((message: LiveMessage): boolean => 'id' in message && message.id === 2) as { end: { status: KubeStatus } }
            assert.match(denied.end.status.message!, /cannot watch resource "secrets"/)
            //The other way to be too late: the page sees the event itself
            kube.goneAs = 'event'
            send({op: 'watch', id: 9, path: PODS, from: from})
            await until((): unknown => end(9), 'the end')
            assert.strictEqual((of(9) as { object: KubeStatus }[])[0].object.code, 410)
            kube.goneAs = 'status'
            //An event nobody could show
            send({op: 'watch', id: 10, path: PODS, from: kube.objects.version})
            await until((): boolean => passed('watch=1').length >= 5, 'the watch')
            await sleep(50)
            kube.objects.put(pod('huge', 'x'.repeat(5 * 1024 * 1024)))
            await until((): unknown => end(10), 'the end')
            assert.strictEqual(end(10), 'limit')
            kube.objects.remove(kube.objects.type('', 'v1', 'pods')!, 'shop', 'huge')
            socket.close()
        })

        it('without the values of Secrets', async (): Promise<void> => {
            const {send, of, end, got, socket} = await page()
            const secret = (value: string): KubeObject => ({apiVersion: 'v1', kind: 'Secret', metadata: {name: 'watched', namespace: 'shop', annotations: {value: value}}, type: 'Opaque', data: {password: value}})
            send({op: 'watch', id: 1, path: SECRETS, from: kube.objects.version, as: 'object', includeObject: 'Object'})
            kube.objects.put(secret('sample-value'))
            await until((): boolean => of(1).length === 1, 'the event')
            assert.deepStrictEqual((of(1) as { object: { kind: string, rows: object[] } }[])[0].object.rows.map((row: { cells?: unknown[], object?: unknown }): unknown[] => [row.cells!.slice(0, 3), row.object]), [[['watched', 'Opaque', 1], null]])
            kube.withoutTables = true
            send({op: 'watch', id: 2, path: SECRETS, from: kube.objects.version})
            await until((): boolean => passed('watch=1').length === 2, 'the watch')
            await sleep(50)
            kube.objects.put(secret('sample-value-2'))
            await until((): unknown => end(2), 'the end')
            assert.strictEqual(end(2), 'refused')
            assert.doesNotMatch(JSON.stringify(got), VALUES)
            kube.objects.remove(kube.objects.type('', 'v1', 'secrets')!, 'shop', 'watched')
            socket.close()
        })

        it('with the state of the cluster, and what others provide', async (): Promise<void> => {
            const topics: Topics = await app.getObject<Topics>('topics')
            const listeners: Set<(change?: object) => void> = new Set()
            let nodes: object[] = [{name: 'node1'}]
            topics.provide('nodes', {
                all: (): object[] => nodes,
                subscribe: (listener: (change?: object) => void): () => void => {
                    listeners.add(listener)
                    return (): unknown => listeners.delete(listener)
                }
            })
            const {send, of, end, socket} = await page()
            send({op: 'topic', id: 1, topic: 'cluster'})
            send({op: 'topic', id: 2, topic: 'nodes'})
            send({op: 'watch', id: 3, path: PODS, from: kube.objects.version})
            await until((): boolean => of(1).length === 1 && of(2).length === 1 && passed('watch=1').length === 1, 'the topics')
            nodes = [{name: 'node1'}, {name: 'node2'}]
            listeners.forEach((listener): void => listener({name: 'node2'}))
            listeners.forEach((listener): void => listener())
            await until((): boolean => of(2).length === 3, 'the changes')
            assert.deepStrictEqual(of(2), [{all: [{name: 'node1'}]}, {changed: {name: 'node2'}}, {all: nodes}])
            await kube.become('refuse')
            await until((): unknown => end(3) && of(1).length >= 2, 'the end')
            //It broke before anybody knew why
            assert.ok(['closed', 'down'].includes(end(3)!))
            send({op: 'watch', id: 4, path: PODS, from: '1'})
            await until((): unknown => end(4), 'the other end')
            assert.strictEqual(end(4), 'down')
            await kube.become('up')
            await api.ready(AbortSignal.timeout(5000))
            await until((): boolean => of(1).length >= 3, 'the cluster again')
            const seen: string[] = (of(1) as { all: { api: { state: string } } }[]).map(({all}): string => all.api.state)
            assert.deepStrictEqual(seen.filter((state: string, index: number): boolean => state !== seen[index - 1]), ['ready', 'down', 'ready'])
            socket.close()
            await until((): boolean => listeners.size === 0, 'the topic to be left')
        })

        it('and has a page that does not keep up start over, instead of holding what it missed', async (): Promise<void> => {
            const {send, of, got, socket} = await page()
            send({op: 'topic', id: 1, topic: 'cluster'})
            send({op: 'watch', id: 2, path: PODS, from: kube.objects.version})
            await until((): boolean => passed('watch=1').length === 1 && of(1).length === 1, 'the watch')
            await sleep(50)
            const stream = (socket as unknown as { _socket: { pause(): void, resume(): void } })._socket
            stream.pause()
            const before: number = process.memoryUsage().arrayBuffers
            //300 MB of events, while nobody reads
            for (let round: number = 0; round < 300; round++) {
                kube.objects.put(pod('busy', String(round).repeat(1024).padEnd(1024 * 1024, 'x')))
                if (round % 25 === 0) kube.objects.compact()
                await sleep(1)
            }
            kube.objects.compact()
            await sleep(400)
            stream.resume()
            await until((): boolean => got.some((message: LiveMessage): boolean => 'op' in message && message.op === 'resync'), 'the resync')
            assert.ok(of(2).length < 60, `${of(2).length} events`)
            assert.ok(process.memoryUsage().arrayBuffers - before < 300 * 1024 * 1024)
            //Everything has ended: it begins again with the same numbers
            send({op: 'watch', id: 2, path: PODS, from: kube.objects.version})
            await until((): boolean => passed('watch=1').length === 2, 'the watch')
            const count: number = of(2).length
            await sleep(50)
            kube.objects.put(pod('busy'))
            await until((): boolean => of(2).length === count + 1, 'an event')
            kube.objects.remove(kube.objects.type('', 'v1', 'pods')!, 'shop', 'busy')
            socket.close()
        })

        it('and cuts off a page that answers nothing any more', async (): Promise<void> => {
            const {socket, closed, send} = await page()
            send({op: 'watch', id: 1, path: PODS, from: kube.objects.version})
            await until((): boolean => passed('watch=1').length === 1, 'the watch')
            ;(socket as unknown as { _socket: { pause(): void, resume(): void } })._socket.pause()
            const connections: number = kube.openConnections
            await until((): boolean => kube.openConnections < connections, 'the end of the watch')
            ;(socket as unknown as { _socket: { resume(): void } })._socket.resume()
            await until((): boolean => closed() !== undefined, 'the end of the channel')
        })

        it('within limits, until the session ends', async (): Promise<void> => {
            const {send, end, got, closed} = await page()
            for (let id: number = 1; id <= 41; id++) send({op: 'watch', id: id, path: PODS, from: kube.objects.version})
            await until((): unknown => end(41), 'the limit')
            assert.strictEqual(end(41), 'limit')
            assert.strictEqual(end(40), undefined)
            await until((): boolean => got.some((message: LiveMessage): boolean => 'op' in message && message.op === 'ping'), 'a ping')
            const others = await Promise.all(Array.from({length: 11}, (): ReturnType<typeof page> => page()))
            await assert.rejects(page(), {errno: 'E_LIMIT'})
            await until((): boolean => passed('watch=1').length === 40, 'the watches')
            session.end()
            await until((): boolean => [closed, ...others.map((other): () => number | undefined => other.closed)].every((code): boolean => code() === 4401), 'the end of all')
            await until((): boolean => kube.openConnections < 30, 'the end of the watches')
        })

        it('but not one that does not speak its language', async (): Promise<void> => {
            for (const message of ['no JSON', '{"op":"topic"}', 'x'.repeat(70000)]) {
                const {socket, closed} = await page()
                socket.send(message)
                await until((): boolean => closed() !== undefined, 'the end')
                assert.ok([1007, 1009].includes(closed()!))
            }
        })
    })

    /**
     * Open a terminal or a log, as a page does with its ticket
     */
    async function open(target: string, protocols: string[] = ['v5.channel.k8s.io', 'v4.channel.k8s.io'], by: StandInSession = session): Promise<{ socket: WebSocket, text(channel?: number): string, closed(): number | undefined }> {
        const ticket: string = await door.issue(by, 'channel', {type: 'kube', path: target})
        const socket: WebSocket = new WebSocket(`ws://127.0.0.1:${door.port}/api/channel/${ticket}`, protocols)
        const messages: Buffer[] = []
        let code: number | undefined
        socket.on('message', (data: Buffer): unknown => messages.push(data)).on('close', (closing: number): void => void (code = closing))
        await new Promise<void>((resolve: () => void, reject: (error: Error) => void): unknown => socket.once('open', resolve).once('error', reject))
        socket.on('error', (): void => undefined)
        return {
            socket: socket,
            text: (channel?: number): string => Buffer.concat(messages.filter((message: Buffer): boolean => channel === undefined || message[0] === channel).map((message: Buffer): Buffer => channel === undefined ? message : message.subarray(1))).toString('utf8'),
            closed: (): number | undefined => code
        }
    }

    const typed = (text: string, channel: number = 0): Buffer => Buffer.concat([Buffer.from([channel]), Buffer.from(text)])

    const terminal = (): string => `${PODS}/${podNames()[0]}/exec?command=sh&stdin=true&stdout=true&stderr=true&tty=true&container=web`

    describe('opens terminals and logs', (): void => {

        it('with what is typed, the size, and how it ended', async (): Promise<void> => {
            const {socket, text, closed} = await open(terminal())
            assert.strictEqual(socket.protocol, 'v5.channel.k8s.io')
            kube.sizes.length = 0
            socket.send(typed('{"Width":120,"Height":40}', 4))
            socket.send(typed('echo 你好\r'))
            await until((): boolean => text(1).split('你好').length === 3, 'the echo')
            assert.deepStrictEqual(kube.sizes, [{Width: 120, Height: 40}])
            assert.ok(session.touched >= 1)
            socket.send(typed('exit 3\r'))
            await until((): boolean => closed() !== undefined, 'the end')
            assert.strictEqual(JSON.parse(text(3)).details.causes[0].message, '3')
            assert.strictEqual(closed(), 1005)
            const [request] = passed('/exec')
            assert.strictEqual(request.user!.name, 'k3nest:alice')
            assert.ok(!request.rawHeaders.some((name: string): boolean => /^(cookie|origin)$/i.test(name)))
            assert.ok(!request.url.includes('channel'))
            await until((): boolean => entries.length === 2, 'the entries')
            assert.deepStrictEqual(entries.map(({action, target, params}: KubeAuditEntry): unknown => [action, target, Object.keys(params!)]), [
                ['kube.exec.open', `${PODS}/${podNames()[0]}/exec`, ['container']], ['kube.exec.close', `${PODS}/${podNames()[0]}/exec`, ['container', 'seconds']]
            ])
            assert.doesNotMatch(JSON.stringify(entries.map(({params}: KubeAuditEntry): unknown => params)), /echo|"sh"/)
        })

        it('also on a Kubernetes that speaks v4 only', async (): Promise<void> => {
            kube.protocols = ['v4.channel.k8s.io']
            const {socket, text} = await open(terminal())
            assert.strictEqual(socket.protocol, 'v4.channel.k8s.io')
            socket.send(typed('hostname\r'))
            await until((): boolean => text(1).includes(`${podNames()[0]}\r\n`), 'the name')
            socket.close()
        })

        it('with the lines of a log as they come', async (): Promise<void> => {
            const {socket, text} = await open(`${PODS}/${podNames()[0]}/log?follow=true&tailLines=5`, ['binary.k8s.io'])
            assert.strictEqual(socket.protocol, 'binary.k8s.io')
            await until((): boolean => text().includes('请求 3\n'), 'the lines')
            assert.ok(!entries.some((entry: KubeAuditEntry): boolean => entry.session === session))
            //Nobody does anything: the pongs of a browser are not typing
            assert.strictEqual(session.touched, 0)
            const connections: number = kube.openConnections
            socket.close()
            await until((): boolean => kube.openConnections < connections, 'the end of the log')
        })

        it('only for who may, with the reason in words', async (): Promise<void> => {
            const viewer: StandInSession = door.open('viewer')
            await assert.rejects(open(terminal(), undefined, viewer), {errno: 'E_KUBE_DENIED', statusCode: 403, params: {verb: 'create', resource: 'pods/exec', namespace: 'shop'}})
            assert.strictEqual(passed('/exec').length, 0)
            const {socket} = await open(`${PODS}/${podNames()[0]}/log?follow=true`, ['binary.k8s.io'], viewer)
            socket.close()
            await assert.rejects(open(`${PODS}/${podNames()[0]}/portforward`), {errno: 'E_KUBE_PATH'})
            //Refused by Kubernetes after all: the page gets no 101
            await assert.rejects(open(`${PODS}/none/exec?command=sh`), /404/)
            await assert.rejects(open(terminal(), ['chat']), /400/)
        })

        it('and keeps the container waiting for a page that does not read', async (): Promise<void> => {
            kube.flooded = 0
            const {socket} = await open(`${PODS}/${podNames()[0]}/exec?command=flood&stdout=true`)
            ;(socket as unknown as { _socket: { pause(): void } })._socket.pause()
            await sleep(500)
            const said: number = kube.flooded
            await sleep(300)
            assert.ok(kube.flooded - said < 1024 * 1024)
            assert.ok(said < 16 * 1024 * 1024, `${said} bytes`)
            socket.terminate()
        })

        it('until the session ends, or the limit is reached', async (): Promise<void> => {
            const opened = await Promise.all(Array.from({length: 8}, (): ReturnType<typeof open> => open(terminal())))
            await assert.rejects(open(terminal()), {errno: 'E_LIMIT'})
            const connections: number = kube.openConnections
            session.end()
            await until((): boolean => opened.every(({closed}): boolean => closed() === 1006), 'the end of all')
            await until((): boolean => kube.openConnections <= connections - 8, 'the end at the containers')
        })

        it('and nothing when it cannot be written down', async (): Promise<void> => {
            door.audit = (): void => {
                throw new Error('The disk is full')
            }
            await assert.rejects(open(terminal()), /500/)
        })

        it('and gives a log as a file', async (): Promise<void> => {
            const name: string = podNames()[0]
            const ticket: string = await door.issue(session, 'download', {type: 'kube', path: `${PODS}/${name}/log?tailLines=3&container=web`})
            const answer: Answer = await ask(`/api/download/${ticket}`)
            assert.deepStrictEqual([answer.status, answer.headers['content-disposition'], answer.text.split('\n').length], [200, `attachment; filename="${name}-web.log"`, 4])
            assert.strictEqual((await ask(`/api/download/${ticket}`)).status, 401)
            await assert.rejects(door.issue(session, 'download', {type: 'kube', path: `${PODS}/${name}/exec?command=sh`}), {errno: 'E_KUBE_PATH'})
        })
    })

    it('never asks with the rights of the supervisor for a browser', (): void => {
        const directoryOfWeb: string = fileURLToPath(new URL('../web', import.meta.url))
        for (const file of readdirSync(directoryOfWeb).filter((name: string): boolean => name.endsWith('.js'))) assert.doesNotMatch(readFileSync(path.join(directoryOfWeb, file), 'utf8'), /asSupervisor|\.supervisor/, file)
    })

    //The last one: an application cannot be launched again in the same process
    it('ends within two seconds with everything open', async (): Promise<void> => {
        const live = await page()
        live.send({op: 'watch', id: 1, path: PODS, from: kube.objects.version})
        live.send({op: 'topic', id: 2, topic: 'cluster'})
        const [shell, log] = [await open(terminal()), await open(`${PODS}/${podNames()[0]}/log?follow=true`, ['binary.k8s.io'])]
        const list = http.get({host: '127.0.0.1', port: door.port, path: `/api/k8s${PODS}/${podNames()[0]}/log?container=flood`, headers: {Cookie: `session=${session.id}`}}, (response: IncomingMessage): void => void response.on('error', (): void => undefined).resume())
        list.on('error', (): void => undefined)
        await until((): boolean => live.of(2).length === 1 && kube.flooded > 0, 'all to be open')
        const begun: number = Date.now()
        await quit()
        assert.ok(Date.now() - begun < 2000, `${Date.now() - begun} ms`)
        await until((): boolean => [live, shell, log].every(({closed}): boolean => closed() !== undefined), 'the end of all')
    })
})
