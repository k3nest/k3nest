/**
 * Tries the gateway on a real cluster, point by point: what the tests know from a server that stands in for Kubernetes only.
 * It runs in the container of the cluster, with the components of the image, and lets in persons of its own on a port of the
 * loopback. It works in a namespace of its own, k3nest-try, which it deletes at the end:
 *
 *  docker exec -i -w /opt/k3nest/packages/app <container> node --input-type=module - < scripts/try-gateway.mjs
 *
 * KUBE_ADDRESS, KUBE_PORT and KUBECONFIG: another API server than that of node 1
 */
import {Component, Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {once} from 'node:events'
import {existsSync, readFileSync} from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import {setTimeout as sleep} from 'node:timers/promises'
import {goJson} from 'shared/live'
import {WebSocket} from 'ws'
import {ClusterApi} from './build/components/ClusterApi.js'
import {ClusterRoles} from './build/components/ClusterRoles.js'
import {readKubeconfig} from './build/lib/kube/kubeconfig.js'
import {KubePipe} from './build/web/KubePipe.js'
import {KUBE_ROUTE, KubeProxy} from './build/web/KubeProxy.js'
import {LiveChannel} from './build/web/LiveChannel.js'
import {Topics} from './build/web/Topics.js'

const LOCATION = {address: process.env.KUBE_ADDRESS ?? '10.89.0.11', port: Number(process.env.KUBE_PORT ?? 6443), kubeconfig: process.env.KUBECONFIG ?? '/storage/cluster/kubeconfig'}

const NAMESPACE = 'k3nest-try'

const HERE = `/api/v1/namespaces/${NAMESPACE}`

/**
 * Pods start slowly on software emulation
 */
const PATIENCE = 240000

// ------------------------------------------------------------------------------------------------------------ setup

const entries = []

class Audit extends Component {
    record(entry) {
        entries.push(entry)
    }

    async confirm(entry) {
        entries.push(entry)
    }
}

class Shutdown extends Component {
    stopping = false
}

/**
 * What the operators of the running k3nest have, so that it is not taken from them, and what is tried here
 */
class Rights extends Component {
    given = []

    real = existsSync('/storage/ui/rights.json') ? Object.values(JSON.parse(readFileSync('/storage/ui/rights.json', 'utf8'))).flatMap(({role, namespaces}) => role === 'operator' ? namespaces : []) : []

    get namespaces() {
        return [...new Set([...this.real, ...this.given])]
    }

    give(...namespaces) {
        this.given = namespaces
        this.emit('changed')
    }
}

const container = new Container()
await container.registerNamed('log', Logger, {level: 'warn'})
await container.registerNamed('shutdown', Shutdown)
await container.registerNamed('rights', Rights)
const rights = await container.get('rights')
await container.registerNamed('clusterRoles', ClusterRoles)
await container.registerNamed('clusterApi', ClusterApi, LOCATION)
await container.registerNamed('audit', Audit)
await container.registerNamed('topics', Topics)
const api = await container.get('clusterApi')
const [proxy, pipe, live] = [await container.set(KubeProxy), await container.set(KubePipe), await container.set(LiveChannel)]

/**
 * A person without a sign-in
 */
function person(role, name = role) {
    const end = new AbortController()
    return {
        id: name, identity: {id: `00000000-0000-4000-8000-${Buffer.from(role).toString('hex').slice(0, 12).padStart(12, '0')}`, name: name, displayName: name, role: role, namespaces: role === 'operator' ? [NAMESPACE] : [], emergency: false},
        signal: end.signal, fresh: true, touched: 0, may: () => true, requireFresh: () => undefined, touch() {
            this.touched++
        }, end: () => end.abort()
    }
}

const [viewer, operator, administrator] = [person('viewer'), person('operator'), person('administrator')]

const sessions = new Map([viewer, operator, administrator].map((session) => [session.id, session]))

const tickets = new Map()

const server = http.createServer((request, response) => void proxy.handle(request, response, sessions.get(request.headers.session)))
server.on('upgrade', (request, socket, head) => {
    const ticket = tickets.get(request.url.split('/').at(-1))
    void (ticket.target.type === 'live' ? live : pipe).channel(ticket, request, socket, head)
})
await once(server.listen(0, '127.0.0.1'), 'listening')
const {port} = server.address()

/**
 * A request as the UI makes it
 */
function ask(session, url, {method = 'GET', headers = {}, body, type} = {}) {
    const content = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
    return new Promise((resolve, reject) => {
        const request = http.request({
            host: '127.0.0.1', port: port, path: `${KUBE_ROUTE}${url}`, method: method,
            headers: {Session: session.id, ...(content ? {'Content-Type': type ?? 'application/json', 'Content-Length': Buffer.byteLength(content)} : {}), ...headers}
        }, async (response) => {
            const chunks = []
            for await (const chunk of response) chunks.push(chunk)
            const raw = Buffer.concat(chunks)
            const text = raw.toString('utf8')
            resolve({status: response.statusCode, headers: response.headers, raw: raw, text: text, json: () => JSON.parse(text)})
        }).on('error', reject)
        request.end(content)
    })
}

async function open(session, target, protocols = []) {
    const handler = target.type === 'live' ? live : pipe
    const id = String(Math.random()).slice(2)
    tickets.set(id, {kind: 'channel', session: session, target: await handler.check(target, session, 'channel')})
    const socket = new WebSocket(`ws://127.0.0.1:${port}/api/channel/${id}`, protocols)
    socket.messages = []
    socket.on('message', (data) => socket.messages.push(data)).on('close', (code) => socket.closed = code)
    await Promise.race([once(socket, 'open'), once(socket, 'error').then(([error]) => Promise.reject(error))])
    socket.on('error', () => undefined)
    return socket
}

async function until(condition, what, milliseconds = 20000) {
    const end = Date.now() + milliseconds
    for (;;) {
        const value = await condition()
        if (value) return value
        if (Date.now() > end) throw new Error(`not within ${milliseconds / 1000} s: ${typeof what === 'function' ? what() : what}`)
        await sleep(200)
    }
}

function must(condition, what) {
    if (!condition) throw new Error(what)
}

const same = (found, wanted, what) => must(JSON.stringify(found) === JSON.stringify(wanted), `${what}: ${JSON.stringify(found)} instead of ${JSON.stringify(wanted)}`)

const results = {ok: 0, failed: 0}

/**
 * Try one point. The others go on when it fails
 * @param check returns what is worth knowing
 */
async function point(name, check) {
    const begun = Date.now()
    try {
        const note = await check()
        results.ok++
        console.log(`ok      ${name} (${Date.now() - begun} ms)${note ? `: ${note}` : ''}`)
    } catch (error) {
        results.failed++
        console.log(`FAILED  ${name} (${Date.now() - begun} ms): ${error.errno ? `${error.errno} ${JSON.stringify(error.params ?? {})} ` : ''}${error.message}`)
    }
}

const apply = (session, path, object, query = '') => ask(session, `${path}?fieldManager=try&fieldValidation=Strict${query}`, {method: 'PATCH', body: object, type: 'application/apply-patch+yaml'})

const eventsOf = (socket, id) => socket.messages.map((data) => JSON.parse(data)).filter((message) => message.id === id && message.event).map(({event}) => event)

const endOf = (socket, id) => socket.messages.map((data) => JSON.parse(data)).find((message) => message.id === id && message.end)?.end

const TABLE = 'application/json;as=Table;v=v1;g=meta.k8s.io'

// ------------------------------------------------------------------------------------------------------- connection

await point('the API server answers at its address, with a certificate that names it', async () => {
    await api.ready(AbortSignal.timeout(60000)).catch(() => {
        throw new Error(JSON.stringify(api.state))
    })
    return (await ask(viewer, '/version')).json().gitVersion
})

await point('the nodes are followed', async () => {
    const nodes = await until(() => api.nodes, 'the nodes')
    must(nodes.every(({podCIDR}) => podCIDR), 'a node without addresses for pods')
    return nodes.map(({name, ready, podCIDR, version}) => `${name} ${ready ? 'ready' : 'NOT ready'} ${podCIDR} ${version}`).join(', ')
})

// ------------------------------------------------------------------------------------------------------ the persons

await point('Kubernetes knows each person as k3nest says, also one with a name in Chinese', async () => {
    const chinese = person('operator', '用户')
    sessions.set('utf8', chinese)
    for (const [key, session, group] of [['viewer', viewer, 'viewers'], ['operator', operator, 'operators'], ['administrator', administrator, 'administrators'], ['utf8', chinese, 'operators']]) {
        const answer = await ask({id: key}, '/apis/authentication.k8s.io/v1/selfsubjectreviews', {method: 'POST', body: {apiVersion: 'authentication.k8s.io/v1', kind: 'SelfSubjectReview'}})
        must(answer.status === 201, answer.text)
        const {username, uid, groups} = answer.json().status.userInfo
        same([username, uid, groups], [`k3nest:${session.identity.name}`, session.identity.id, [`k3nest:${group}`, 'system:authenticated']], key)
    }
})

await point('the account of the gateway can do nothing by itself, and take no other group', async () => {
    const {token} = await (await container.get('clusterRoles')).token(api.asSupervisor(), AbortSignal.timeout(30000))
    const {authority} = readKubeconfig(readFileSync(LOCATION.kubeconfig, 'utf8'))
    const status = (headers) => new Promise((resolve, reject) => https.get({
        host: LOCATION.address, port: LOCATION.port, path: '/api/v1/pods?limit=1', ca: authority, agent: false, headers: {Authorization: `Bearer ${token}`, ...headers}
    }, (response) => {
        response.resume()
        resolve(response.statusCode)
    }).on('error', reject))
    same([
        await status({}),
        await status({'Impersonate-User': 'k3nest:a', 'Impersonate-Group': ['k3nest:viewers', 'k3nest:operators']}),
        await status({'Impersonate-User': 'k3nest:a', 'Impersonate-Group': ['k3nest:viewers', 'k3nest:operators:gone']}),
        await status({'Impersonate-User': 'k3nest:a', 'Impersonate-Group': 'k3nest:viewers, k3nest:operators'}),
        await status({'Impersonate-User': 'system:serviceaccount:kube-system:default', 'Impersonate-Group': 'k3nest:administrators'})
    ], [403, 200, 200, 403, 403], 'nobody, two groups, one that nothing names, joined groups, an account')
})

await point('each role can do what it should, and no more', async () => {
    const can = async (session, verb, resource, options = {}) => {
        const [plain, subresource] = resource.split('/')
        const answer = await ask(session, '/apis/authorization.k8s.io/v1/selfsubjectaccessreviews', {method: 'POST', body: {apiVersion: 'authorization.k8s.io/v1', kind: 'SelfSubjectAccessReview', spec: {resourceAttributes: {verb: verb, resource: plain, subresource: subresource, namespace: 'default', ...options}}}})
        return answer.json().status.allowed
    }
    const everywhere = {namespace: undefined}
    const questions = [
        //[verb, resource, options, viewer, operator, administrator]
        ['list', 'pods', everywhere, true, true, true],
        ['get', 'pods/log', {}, true, true, true],
        ['list', 'nodes', everywhere, true, true, true],
        ['list', 'persistentvolumes', everywhere, true, true, true],
        ['list', 'pods', {...everywhere, group: 'metrics.k8s.io'}, true, true, true],
        ['list', 'ingressclasses', {...everywhere, group: 'networking.k8s.io'}, true, true, true],
        ['list', 'customresourcedefinitions', {...everywhere, group: 'apiextensions.k8s.io'}, true, true, true],
        ['list', 'secrets', {}, false, false, true],
        ['create', 'pods/exec', {}, false, false, true],
        ['update', 'deployments', {group: 'apps'}, false, false, true],
        ['patch', 'nodes', everywhere, false, false, true],
        ['get', 'nodes/proxy', everywhere, false, false, true],
        ['create', 'helmcharts', {group: 'helm.cattle.io'}, false, false, true],
        ['impersonate', 'users', everywhere, false, false, true]
    ]
    const wrong = []
    for (const [verb, resource, options, ...wanted] of questions) {
        const found = []
        for (const session of [viewer, operator, administrator]) found.push(await can(session, verb, resource, options))
        if (String(found) !== String(wanted)) wrong.push(`${verb} ${resource}: ${found} instead of ${wanted}`)
    }
    must(!wrong.length, wrong.join('; '))
})

// -------------------------------------------------------------------------------------------------- something to see

let image

const pod = (name, command, more = {}) => ({
    apiVersion: 'v1', kind: 'Pod', metadata: {name: name, namespace: NAMESPACE, labels: {app: 'try'}},
    spec: {terminationGracePeriodSeconds: 1, restartPolicy: 'Never', containers: [{name: 'main', image: image, imagePullPolicy: 'IfNotPresent', command: ['sh', '-c', command]}], ...more}
})

const phase = async (name) => (await ask(administrator, `${HERE}/pods/${name}`)).json().status?.phase

await point('a namespace and pods are made, with what is on the nodes already', async () => {
    const images = (await ask(administrator, '/api/v1/nodes')).json().items.map(({status}) => (status.images ?? []).flatMap(({names}) => names))
    image = images[0]?.find((name) => /busybox/.test(name) && !name.includes('@')) ?? 'busybox'
    await apply(administrator, `/api/v1/namespaces/${NAMESPACE}`, {apiVersion: 'v1', kind: 'Namespace', metadata: {name: NAMESPACE}})
    //The account of the namespace is made a moment after it
    await until(async () => (await ask(administrator, `${HERE}/serviceaccounts/default`)).status === 200, 'the account of the namespace')
    for (const name of ['web-0', 'web-1']) {
        const answer = await apply(administrator, `${HERE}/pods/${name}`, pod(name, 'i=0; while true; do i=$((i+1)); echo "line $i 你好"; sleep 1; done'))
        must(answer.status === 201, answer.text)
    }
    await until(async () => await phase('web-0') === 'Running' && await phase('web-1') === 'Running', 'the pods to run', PATIENCE)
    return image
})

await point('a Secret is listed without its value, and read with it', async () => {
    const answer = await apply(administrator, `${HERE}/secrets/hidden`, {
        apiVersion: 'v1', kind: 'Secret', metadata: {name: 'hidden', namespace: NAMESPACE, annotations: {'kubectl.kubernetes.io/last-applied-configuration': '{"stringData":{"password":"try-value"}}'}}, stringData: {password: 'try-value'}
    })
    must(answer.status === 201, answer.text)
    const hidden = /try-value|dHJ5LXZhbHVl/
    for (const accept of ['application/json', TABLE, 'application/yaml', 'application/json;as=PartialObjectMetadataList;v=v1;g=meta.k8s.io']) {
        const list = await ask(administrator, `${HERE}/secrets?includeObject=Object`, {headers: {Accept: accept, 'Accept-Encoding': 'gzip'}})
        must(list.status === 200 && list.json().kind === 'Table' && !hidden.test(list.text), `${accept}: ${list.status} ${list.text.slice(0, 200)}`)
    }
    must(hidden.test((await ask(administrator, `${HERE}/secrets/hidden`)).text), 'the value is not in the Secret')
    must(entries.some(({action, target}) => action === 'kube.secret.read' && target === `${HERE}/secrets/hidden`), 'reading it is not in the audit log')
    const refused = await ask(viewer, `${HERE}/secrets`)
    same([refused.status, refused.json().reason], [403, 'Forbidden'], 'the viewer')
    const table = (await ask(administrator, `${HERE}/secrets`)).json()
    return `columns ${table.columnDefinitions.map(({name}) => name).join(', ')}; cells ${JSON.stringify(table.rows.find(({cells}) => cells[0] === 'hidden').cells.slice(0, 3))}; object ${table.rows[0].object}`
})

await point('tables, metadata and compression are what the UI counts on', async () => {
    const table = (await ask(viewer, `${HERE}/pods?includeObject=None`, {headers: {Accept: `${TABLE},application/json`}})).json()
    must(table.kind === 'Table' && table.rows.length >= 2, 'no table')
    const metadata = (await ask(viewer, '/apis/apps/v1/replicasets', {headers: {Accept: 'application/json;as=PartialObjectMetadataList;v=v1;g=meta.k8s.io'}})).json()
    must(metadata.kind === 'PartialObjectMetadataList' && metadata.items.every(({spec}) => !spec), 'no metadata')
    const large = await ask(viewer, '/openapi/v3/api/v1', {headers: {'Accept-Encoding': 'gzip'}})
    const list = await ask(administrator, '/api/v1/nodes', {headers: {'Accept-Encoding': 'gzip'}})
    return `openapi ${large.status} ${large.raw.length} bytes ${large.headers['content-encoding'] ?? 'not compressed'}, nodes ${list.raw.length} bytes ${list.headers['content-encoding'] ?? 'not compressed'}; metrics ${(await ask(viewer, '/apis/metrics.k8s.io/v1beta1/pods')).status}`
})

// ---------------------------------------------------------------------------------------------------- live channel

await point('a pod that ends leaves a watch with status.phase!=Succeeded', async () => {
    const list = (await ask(viewer, `${HERE}/pods?fieldSelector=status.phase!%3DSucceeded`)).json()
    const socket = await open(viewer, {type: 'live'})
    const watch = (id, more) => socket.send(JSON.stringify({op: 'watch', id: id, path: `${HERE}/pods`, from: list.metadata.resourceVersion, ...more}))
    watch(1, {fieldSelector: 'status.phase!=Succeeded'})
    watch(2, {as: 'table', includeObject: 'None', labelSelector: 'app in (try)'})
    watch(3, {as: 'metadata'})
    const answer = await apply(administrator, `${HERE}/pods/brief`, pod('brief', 'sleep 2'))
    must(answer.status === 201, answer.text)
    const last = await until(() => eventsOf(socket, 1).findLast(({type}) => type === 'DELETED'), 'DELETED', PATIENCE)
    const [tables, metadata] = [eventsOf(socket, 2), eventsOf(socket, 3)]
    must(tables.length && tables.every(({object}) => object.kind === 'Table'), 'the second is no watch of tables')
    must(tables.every(({object}) => /^\d+$/.test(object.metadata?.resourceVersion)), `a table event without a version: ${JSON.stringify(tables[0].object.metadata)}`)
    must(metadata.length && metadata.every(({object}) => object.kind === 'PartialObjectMetadata' && !object.spec), 'the third is no watch of metadata')
    socket.close()
    return `phase in the DELETED event: ${last.object.status.phase}; ${eventsOf(socket, 1).map(({type}) => type).join(' ')}; columns in the second table event: ${tables[1]?.object.columnDefinitions?.length ?? 'none'}, row object ${JSON.stringify(tables[0].object.rows[0].object)}`
})

await point('a watch of Secrets has tables only, and the refusals have their reasons', async () => {
    const {resourceVersion} = (await ask(administrator, `${HERE}/secrets`)).json().metadata
    const [socket, other] = [await open(administrator, {type: 'live'}), await open(viewer, {type: 'live'})]
    socket.send(JSON.stringify({op: 'watch', id: 1, path: `${HERE}/secrets`, from: resourceVersion}))
    socket.send(JSON.stringify({op: 'watch', id: 2, path: '/api/v1/pods', from: '1'}))
    socket.send(JSON.stringify({op: 'topic', id: 3, topic: 'cluster'}))
    other.send(JSON.stringify({op: 'watch', id: 1, path: `${HERE}/secrets`, from: resourceVersion}))
    await apply(administrator, `${HERE}/secrets/hidden`, {apiVersion: 'v1', kind: 'Secret', metadata: {name: 'hidden', namespace: NAMESPACE}, stringData: {password: 'try-value', more: 'try-value'}})
    const [event] = await until(() => eventsOf(socket, 1).length && eventsOf(socket, 1), 'the event')
    same([event.object.kind, event.object.rows[0].object ?? null], ['Table', null], 'the event')
    //A page goes on from there, as the rows carry no object that has it
    must(/^\d+$/.test(event.object.metadata?.resourceVersion), `no version in ${JSON.stringify(event.object.metadata)}`)
    await until(() => endOf(other, 1), 'the refusal')
    same(endOf(other, 1).reason, 'denied', 'the viewer')
    await until(() => eventsOf(socket, 3).length, 'the topic')
    //Either the watch is refused, or it begins and has an error in it
    const gone = await until(() => endOf(socket, 2) || eventsOf(socket, 2).find(({type}) => type === 'ERROR'), 'the end of a version that is too old').catch(() => undefined)
    const [a, b] = [socket, other]
    a.close()
    b.close()
    return `cells ${JSON.stringify(event.object.rows[0].cells.slice(0, 3))}; from version 1: ${gone ? JSON.stringify(gone).slice(0, 200) : 'still followed'}`
})

// ------------------------------------------------------------------------------------------------- logs, terminals

const channel = (socket, number) => Buffer.concat(socket.messages.filter((data) => data[0] === number).map((data) => data.subarray(1))).toString('utf8')

await point('a log is followed over a WebSocket', async () => {
    const socket = await open(viewer, {type: 'kube', path: `${HERE}/pods/web-0/log?follow=true&tailLines=2&timestamps=true`}, ['binary.k8s.io'])
    const lines = () => Buffer.concat(socket.messages).toString('utf8').split('\n').filter(Boolean)
    await until(() => lines().length >= 5, 'five lines')
    must(lines().every((line) => /^\d{4}-.*line \d+ 你好$/.test(line)), lines().join(' | '))
    socket.close()
    const plain = await ask(viewer, `${HERE}/pods/web-0/log?tailLines=3`)
    must(plain.status === 200 && plain.text.trim().split('\n').length === 3, plain.text)
    return `protocol ${socket.protocol}, first message ${socket.messages[0].length} bytes, type of the plain log ${plain.headers['content-type']}`
})

for (const protocols of [['v5.channel.k8s.io', 'v4.channel.k8s.io'], ['v4.channel.k8s.io']]) {
    await point(`a terminal works, with ${protocols.join(' or ')}`, async () => {
        administrator.touched = 0
        const socket = await open(administrator, {type: 'kube', path: `${HERE}/pods/web-0/exec?command=sh&stdin=true&stdout=true&tty=true&container=main`}, protocols)
        const type = (text, number = 0) => socket.send(Buffer.concat([Buffer.from([number]), Buffer.from(text)]))
        type('{"Width":123,"Height":45}', 4)
        await sleep(500)
        //What is typed comes back too: the quotes tell it from what the shell says
        type('stty size; echo a""2b 你好\n')
        await until(() => /45 123/.test(channel(socket, 1)) && /a2b 你好/.test(channel(socket, 1)), () => `the size and the echo, got ${JSON.stringify(channel(socket, 1))}`)
        must(administrator.touched > 0, 'typing does not count as use')
        //No pong of the browser may count as typing
        const touched = administrator.touched
        await sleep(12000)
        same(administrator.touched, touched, 'use without typing')
        type('exit 3\n')
        const result = await until(() => channel(socket, 3), 'the result')
        await until(() => socket.closed, 'the end')
        return `${socket.protocol}, result ${result}, close code ${socket.closed}`
    })
}

await point('a command without a terminal tells its exit code, and a viewer gets no ticket', async () => {
    const socket = await open(administrator, {type: 'kube', path: `${HERE}/pods/web-0/exec?command=sh&command=-c&command=${encodeURIComponent('echo out; echo err >&2; exit 4')}&stdout=true&stderr=true`}, ['v5.channel.k8s.io'])
    await until(() => socket.closed && channel(socket, 3), 'the end')
    same([channel(socket, 1), channel(socket, 2), JSON.parse(channel(socket, 3)).details.causes[0].message], ['out\n', 'err\n', '4'], 'the streams')
    const refusal = await open(viewer, {type: 'kube', path: `${HERE}/pods/web-0/exec?command=sh`}, ['v5.channel.k8s.io']).then(() => 'opened', (error) => error.errno)
    same(refusal, 'E_KUBE_DENIED', 'the viewer')
    const missing = await open(administrator, {type: 'kube', path: `${HERE}/pods/none/exec?command=sh`}, ['v5.channel.k8s.io']).then(() => 'opened', (error) => error.message)
    return `a pod that is not there: ${missing}`
})

// -------------------------------------------------------------------------------------------------------- changing

await point('changes are checked as the forms and the editor need it', async () => {
    const url = `${HERE}/pods/web-1`
    const patch = (operations, write = goJson) => ask(administrator, url, {method: 'PATCH', body: write(operations), type: 'application/json-patch+json'})
    const wrong = await patch([{op: 'test', path: '/metadata/labels/app', value: 'other'}, {op: 'replace', path: '/metadata/labels/app', value: 'new'}])
    const right = await patch([{op: 'test', path: '/metadata/labels/app', value: 'try'}, {op: 'add', path: '/metadata/labels/changed', value: 'yes'}])
    same([wrong.status, right.status, right.json().metadata.labels.changed], [422, 200, 'yes'], 'JSON Patch')
    //It compares the bytes with what it wrote itself, in which & < > are escaped
    const run = 'cd /www && httpd > /dev/null'
    const tested = [{op: 'test', path: '/metadata/annotations/run', value: run}]
    same((await patch([{op: 'add', path: '/metadata/annotations', value: {run: run}}])).status, 200, 'an annotation')
    same([(await patch(tested)).status, (await patch(tested, JSON.stringify)).status], [200, 422], 'a test of a text with &&')
    const object = (await ask(administrator, url)).json()
    const stale = await ask(administrator, url, {method: 'PUT', body: {...object, metadata: {...object.metadata, resourceVersion: '1'}}})
    same(stale.status, 409, 'PUT with an old version')
    const conflict = await ask(administrator, `${url}?fieldManager=somebody&fieldValidation=Strict`, {method: 'PATCH', body: {apiVersion: 'v1', kind: 'Pod', metadata: {name: 'web-1', namespace: NAMESPACE, labels: {app: 'mine'}}}, type: 'application/apply-patch+yaml'})
    const unknown = await ask(administrator, `${url}?fieldManager=try&fieldValidation=Strict&dryRun=All`, {method: 'PATCH', body: {apiVersion: 'v1', kind: 'Pod', metadata: {name: 'web-1', namespace: NAMESPACE}, colour: 'red'}, type: 'application/apply-patch+yaml'})
    return `failed test: ${wrong.json().message}; conflict: ${conflict.status} ${JSON.stringify(conflict.json().details?.causes)}; unknown field: ${unknown.status}`
})

await point('evictions are asked for without moving a pod, and a budget refuses them', async () => {
    const client = api.asSupervisor()
    same(await client.evict({namespace: NAMESPACE, name: 'web-0'}, {dryRun: true}), {result: 'accepted'}, 'a pod')
    same(await client.evict({namespace: NAMESPACE, name: 'web-0', uid: '00000000-0000-4000-8000-000000000000'}, {dryRun: true}), {result: 'gone'}, 'another pod by the same name')
    same(await client.evict({namespace: NAMESPACE, name: 'none'}, {dryRun: true}), {result: 'gone'}, 'no pod')
    same(await phase('web-0'), 'Running', 'after the dry run')
    await client.apply(`/apis/policy/v1/namespaces/${NAMESPACE}/poddisruptionbudgets/try`, {apiVersion: 'policy/v1', kind: 'PodDisruptionBudget', metadata: {name: 'try', namespace: NAMESPACE}, spec: {minAvailable: '100%', selector: {matchLabels: {app: 'try'}}}})
    const refused = await until(async () => {
        const found = await client.evict({namespace: NAMESPACE, name: 'web-0'}, {dryRun: true})
        return found.result === 'accepted' ? undefined : found
    }, 'the budget to refuse')
    return JSON.stringify(refused)
})

await point('operators work in a namespace that was given to them, and others do not', async () => {
    const make = async (who, name) => (await ask(who, `${HERE}/pods`, {method: 'POST', body: pod(name, 'sleep 1')})).status
    const other = person('operator', 'other')
    other.identity.namespaces = []
    same(await make(operator, 'closed'), 403, 'before')
    rights.give(NAMESPACE)
    await until(async () => await make(operator, 'given') === 201, 'the rights')
    same(await make(other, 'other'), 403, 'an operator without it')
    rights.give()
    const name = () => `late-${Date.now()}`
    await until(async () => await make(operator, name()) === 403, 'the end of the rights')
})

// -------------------------------------------------------------------------------------------------------------- end

await point('the end of a session closes everything it has open', async () => {
    const guest = person('administrator', 'guest')
    sessions.set('guest', guest)
    const channelOfGuest = await open(guest, {type: 'live'})
    const terminal = await open(guest, {type: 'kube', path: `${HERE}/pods/web-0/exec?command=sh&stdin=true&stdout=true&tty=true`}, ['v5.channel.k8s.io'])
    const begun = Date.now()
    guest.end()
    await until(() => channelOfGuest.closed && terminal.closed, 'the end')
    same([channelOfGuest.closed, terminal.closed], [4401, 1006], 'the codes')
    return `after ${Date.now() - begun} ms at most`
})

await point('everything made is deleted again', async () => {
    const answer = await ask(administrator, `/api/v1/namespaces/${NAMESPACE}`, {method: 'DELETE'})
    must(answer.status === 200, answer.text)
})

console.log(`\n${results.ok} ok, ${results.failed} failed; ${entries.length} entries for the audit log: ${[...new Set(entries.map(({action}) => action))].join(', ')}`)
server.closeAllConnections()
server.close()
await container.destroy()
process.exit(results.failed ? 1 : 0)
