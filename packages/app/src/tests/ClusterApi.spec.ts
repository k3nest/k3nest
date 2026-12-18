import {afterEach, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {Component, Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import type {Role} from 'shared'
import type {ApiState} from 'shared/live'
import {ApiAccess} from '../components/ApiAccess.js'
import {ClusterApi} from '../components/ClusterApi.js'
import {ClusterRoles} from '../components/ClusterRoles.js'
import {Rights} from '../components/Rights.js'
import {KubeClient} from '../lib/kube/client.js'
import {personOf} from '../lib/kube/headers.js'
import {readKubeconfig} from '../lib/kube/kubeconfig.js'
import type {KubeNode} from '../lib/kube/nodes.js'
import {FakeKube, type RecordedRequest} from './fixtures/kube/FakeKube.js'
import {type KubeObject, status} from './fixtures/kube/objects.js'
import {fillSmall, sampleNode} from './fixtures/kube/samples.js'

/**
 * Wait until something is so
 */
async function until(condition: () => unknown, what: string, milliseconds: number = 5000): Promise<void> {
    const end: number = Date.now() + milliseconds
    while (!await condition()) {
        if (Date.now() > end) throw new Error(`Not in time: ${what}`)
        await sleep(5)
    }
}

const codeOf = async (call: Promise<unknown>): Promise<number | undefined> => call.then((): undefined => undefined, (error: { code?: number }): number | undefined => error.code)

class FakeShutdown extends Component {
    public stopping: boolean = false
}

describe('ClusterApi', {timeout: 60000}, (): void => {
    let kube: FakeKube
    let directory: string
    let container: Container
    let api: ClusterApi
    let states: ApiState[]

    const kubeconfig = (): string => path.join(directory, 'kubeconfig')

    const as = (role: Role, name: string = 'alice', namespaces: string[] = []): KubeClient => api.as(personOf({id: '6b1c2d3e-0000-4000-8000-000000000001', name: name, displayName: name, role: role, namespaces: namespaces, emergency: false}))

    /**
     * Give an operator namespaces
     */
    const give = async (...namespaces: string[]): Promise<void> => (await container.get<Rights>('rights')).set('olga', {name: 'olga', displayName: 'olga', role: 'operator', namespaces: namespaces})

    const bound = (): string[] => kube.objects.list(kube.objects.type('rbac.authorization.k8s.io', 'v1', 'rolebindings')!).filter(({metadata}: KubeObject): boolean => metadata.name === 'k3nest:operators').map(({metadata}: KubeObject): string => metadata.namespace!).sort()

    const ofPersons = (): RecordedRequest[] => kube.requests.filter(({rawHeaders}: RecordedRequest): boolean => rawHeaders.includes('Authorization'))

    async function start(options: Record<string, unknown> = {}): Promise<void> {
        api = await container.set(ClusterApi, {
            address: '127.0.0.1', port: kube.port, kubeconfig: kubeconfig(), checkInterval: 50, retryInterval: 20, checkTimeout: 200, connectTimeout: 200, answerTimeout: 1000, ...options
        })
        states = []
        api.on('state', (state: ApiState): unknown => states.push(state))
    }

    const ready = (): Promise<void> => api.ready(AbortSignal.timeout(5000))

    beforeEach(async (): Promise<void> => {
        directory = mkdtempSync(path.join(tmpdir(), 'k3n-'))
        kube = await new FakeKube().start()
        fillSmall(kube)
        writeFileSync(kubeconfig(), kube.kubeconfig)
        container = new Container()
        await container.registerNamed('log', Logger, {level: 'silent'})
        await container.registerNamed('rights', Rights, {file: path.join(directory, 'rights.json')})
        await container.registerNamed('clusterRoles', ClusterRoles, {retry: 40})
        await container.registerNamed('shutdown', FakeShutdown)
    })

    afterEach(async (): Promise<void> => {
        await container.destroy()
        await kube.stop()
        rmSync(directory, {recursive: true})
    })

    it('waits for the kubeconfig, then puts the roles into the cluster', async (): Promise<void> => {
        rmSync(kubeconfig())
        await start()
        await until((): unknown => api.state.reason, 'a reason')
        assert.deepStrictEqual([api.state.state, api.state.reason], ['starting', {code: 'E_API_NO_KUBECONFIG'}])
        assert.throws((): unknown => as('viewer'), {errno: 'E_CLUSTER_STARTING', statusCode: 503})
        assert.throws((): unknown => api.asSupervisor(), {errno: 'E_CLUSTER_STARTING'})
        writeFileSync(kubeconfig(), kube.kubeconfig)
        await ready()
        assert.strictEqual(api.state.reason, undefined)
        const names = (resource: string): string[] => kube.objects.list(kube.objects.type('rbac.authorization.k8s.io', 'v1', resource)!).map(({metadata}: KubeObject): string => metadata.name)
        assert.deepStrictEqual(names('clusterroles'), ['k3nest:cluster-reader', 'k3nest:gateway', 'k3nest:operator', 'k3nest:routes', 'k3nest:snapshots'])
        assert.deepStrictEqual(names('clusterrolebindings'), ['k3nest:administrators', 'k3nest:cluster-reader', 'k3nest:gateway', 'k3nest:view'])
    })

    it('sends the requests of a person as that person, never as the administrator', async (): Promise<void> => {
        await start()
        await ready()
        kube.requests.length = 0
        await as('operator', '用户').json({url: '/api/v1/namespaces/shop/pods'})
        const [request] = ofPersons()
        const lines: string[] = request.rawHeaders.flatMap((name: string, index: number, raw: string[]): string[] => index % 2 ? [] : [`${name}: ${Buffer.from(raw[index + 1], 'latin1').toString('utf8')}`])
        assert.deepStrictEqual(lines.filter((line: string): boolean => /^(impersonate|cookie)/i.test(line)), [
            'Impersonate-User: k3nest:用户', 'Impersonate-Group: k3nest:operators', 'Impersonate-Uid: 6b1c2d3e-0000-4000-8000-000000000001'
        ])
        assert.deepStrictEqual(request.user, {name: 'k3nest:用户', uid: '6b1c2d3e-0000-4000-8000-000000000001', groups: ['k3nest:operators', 'system:authenticated']})
        //The connection of the administrator is another one: on it, the certificate would count and not the token
        await api.asSupervisor().json({url: '/api/v1/nodes'})
        await as('viewer').json({url: '/api/v1/nodes'})
        assert.deepStrictEqual(kube.requests.filter(({url}: RecordedRequest): boolean => url === '/api/v1/nodes').map(({user, certificate}: RecordedRequest): unknown => [user?.name, certificate]), [['system:admin', true], ['k3nest:alice', false]])
    })

    it('shows the certificate of the administrator on no connection of a person, also when one is taken up again', async (): Promise<void> => {
        await start()
        await ready()
        for (let count: number = 0; count < 4; count++) {
            //Broken off, so that the next one is a new connection with the former TLS session
            (await as('viewer').send({url: '/api/v1/pods'})).destroy()
            ;(await api.asSupervisor().send({url: '/api/v1/nodes'})).destroy()
            await sleep(20)
        }
        assert.ok(ofPersons().length >= 4)
        assert.ok(ofPersons().every(({certificate, user}: RecordedRequest): boolean => !certificate && user!.name === 'k3nest:alice'))
        kube.revokeTokens()
        const refused = await as('viewer').send({url: '/api/v1/pods'})
        assert.strictEqual(refused.statusCode, 401)
        refused.destroy()
    })

    it('lets no caller say who it is', async (): Promise<void> => {
        await start()
        await ready()
        for (const name of ['Impersonate-User', 'impersonate-group', 'Authorization', 'Cookie', 'X-Remote-User']) {
            await assert.rejects(as('viewer').send({url: '/version', headers: {[name]: 'x'}}), TypeError)
            await assert.rejects(as('viewer').upgrade({url: '/version', headers: {[name]: 'x'}}), TypeError)
        }
    })

    it('can do nothing with the account of the gateway alone, nor take a group that is not its own', async (): Promise<void> => {
        await start()
        await ready()
        await as('viewer').json({url: '/version'})
        const {rawHeaders} = ofPersons()[0]
        const token: string = rawHeaders[rawHeaders.indexOf('Authorization') + 1].slice('Bearer '.length)
        const ask = async (groups: string[]): Promise<number | undefined> => {
            const cluster = KubeClient.connect({host: '127.0.0.1', port: kube.port, connectTimeout: 1000, answerTimeout: 1000}, readKubeconfig(kube.kubeconfig), {unreachable: (): void => undefined, unauthorized: (): void => undefined})
            try {
                return await codeOf(cluster.person(token, {user: 'k3nest:a', groups: groups}).json({url: '/api/v1/pods'}))
            } finally {
                cluster.destroy()
            }
        }
        assert.strictEqual(await ask(['k3nest:viewers', 'k3nest:operators']), undefined)
        //A group that no binding names gives nothing, and takes nothing away
        assert.strictEqual(await ask(['k3nest:viewers', 'k3nest:operators:gone']), undefined)
        //Joined in one line they are one strange group
        assert.strictEqual(await ask(['k3nest:viewers, k3nest:operators']), 403)
    })

    it('gives each role its rights', async (): Promise<void> => {
        kube.objects.put({apiVersion: 'v1', kind: 'Namespace', metadata: {name: 'blog'}})
        await give('blog', 'kube-system')
        await start()
        await ready()
        const read = (role: Role, url: string): Promise<number | undefined> => codeOf(as(role).json({url: url}))
        const make = (role: Role, namespace: string, name: string, namespaces: string[] = ['blog']): Promise<number | undefined> => codeOf(as(role, 'olga', namespaces).json({
            method: 'POST', url: `/api/v1/namespaces/${namespace}/configmaps`, body: {apiVersion: 'v1', kind: 'ConfigMap', metadata: {name: name}}
        }))
        for (const role of ['viewer', 'operator', 'administrator'] as Role[]) {
            for (const url of ['/api/v1/pods', '/apis/apps/v1/deployments', '/api/v1/nodes', '/apis/metrics.k8s.io/v1beta1/pods', '/api/v1/events', '/apis/storage.k8s.io/v1/storageclasses']) assert.strictEqual(await read(role, url), undefined, `${role} ${url}`)
        }
        assert.deepStrictEqual(await Promise.all((['viewer', 'operator', 'administrator'] as Role[]).map((role: Role): unknown => read(role, '/api/v1/namespaces/shop/secrets'))), [403, 403, undefined])
        assert.strictEqual(await make('administrator', 'shop', 'a'), undefined)
        assert.strictEqual(await make('viewer', 'blog', 'b'), 403)
        assert.strictEqual(await make('operator', 'shop', 'c'), 403)
        await until(async (): Promise<boolean> => await make('operator', 'blog', 'd') !== 403, 'the operators in blog')
        assert.strictEqual(await codeOf(as('operator', 'olga', ['blog']).json({url: '/api/v1/namespaces/blog/secrets'})), undefined)
        //Another operator, who was not given it
        assert.strictEqual(await make('operator', 'blog', 'x', []), 403)
        //How it is reached belongs to what runs there. The Gateway with the ports and the certificates does not
        const reach = (role: Role, kind: string, resource: string): Promise<number | undefined> => codeOf(as(role, 'olga', ['blog']).json({
            method: 'POST', url: `/apis/gateway.networking.k8s.io/v1/namespaces/blog/${resource}`, body: {apiVersion: 'gateway.networking.k8s.io/v1', kind: kind, metadata: {name: 'web'}}
        }))
        assert.deepStrictEqual(await Promise.all([reach('operator', 'HTTPRoute', 'httproutes'), reach('operator', 'Gateway', 'gateways'), reach('viewer', 'HTTPRoute', 'httproutes')]), [undefined, 403, 403])
        for (const resource of ['gatewayclasses', 'gateways', 'httproutes']) assert.strictEqual(await read('viewer', `/apis/gateway.networking.k8s.io/v1/${resource}`), undefined, resource)
        //A system namespace stays closed, whatever is written down
        assert.strictEqual(await make('operator', 'kube-system', 'e', ['blog', 'kube-system']), 403)
        assert.deepStrictEqual(bound(), ['blog'])
        assert.strictEqual(await codeOf(as('operator').json({method: 'PATCH', url: '/api/v1/nodes/node1', body: {spec: {unschedulable: true}}, type: 'application/merge-patch+json'})), 403)
        await give()
        await until((): boolean => !bound().length, 'the end of the binding')
    })

    it('goes on until the bindings are as they should be, though some fail', async (): Promise<void> => {
        for (const name of ['blog', 'shop']) kube.objects.put({apiVersion: 'v1', kind: 'Namespace', metadata: {name: name}})
        await give('blog', 'shop')
        await start()
        await until((): boolean => bound().length === 2, 'both')
        kube.interferences.push({verb: 'delete', resource: 'rolebindings', answer: status(500, 'InternalError', 'no')}, {verb: 'list', resource: 'rolebindings', answer: status(500, 'InternalError', 'no')})
        await give('shop')
        //The binding is still there, but lets nobody in who does not come in its group
        assert.strictEqual(await codeOf(as('operator', 'olga', ['shop']).json({method: 'POST', url: '/api/v1/namespaces/blog/configmaps', body: {apiVersion: 'v1', kind: 'ConfigMap', metadata: {name: 'a'}}})), 403)
        await kube.become('refuse')
        await until((): boolean => api.state.state === 'down', 'down')
        kube.interferences.splice(0)
        await kube.become('up')
        await until((): boolean => bound().join() === 'shop', 'the one that was given')
    })

    it('limits the pods of a namespace before operators are let in, unless somebody has decided otherwise', async (): Promise<void> => {
        const level = (name: string): string | undefined => kube.objects.get(kube.objects.type('', 'v1', 'namespaces')!, undefined, name)!.metadata.labels?.['pod-security.kubernetes.io/enforce']
        kube.objects.put({apiVersion: 'v1', kind: 'Namespace', metadata: {name: 'blog', labels: {team: 'a'}}})
        kube.objects.put({apiVersion: 'v1', kind: 'Namespace', metadata: {name: 'free', labels: {'pod-security.kubernetes.io/enforce': 'privileged'}}})
        kube.objects.put({apiVersion: 'v1', kind: 'Namespace', metadata: {name: 'tools'}})
        //The credential of a program that may change what runs in one
        kube.objects.put({apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'RoleBinding', metadata: {name: 'k3nest:credential:a1', namespace: 'tools', labels: {'app.kubernetes.io/managed-by': 'k3nest'}}, roleRef: {kind: 'ClusterRole', name: 'k3nest:operator'}, subjects: []})
        kube.interferences.push({verb: 'patch', resource: 'namespaces', answer: status(500, 'InternalError', 'no')})
        await give('blog', 'free')
        await start()
        await until((): boolean => bound().includes('free'), 'the one that needs no limit')
        assert.deepStrictEqual([bound(), level('blog')], [['free'], undefined], 'nobody is let in as long as it has none')
        kube.interferences.splice(0)
        await until((): boolean => bound().length === 2 && !!level('tools'), 'the others')
        assert.deepStrictEqual(['blog', 'free', 'tools', 'shop'].map(level), ['baseline', 'privileged', 'baseline', undefined])
        assert.strictEqual(kube.objects.get(kube.objects.type('', 'v1', 'namespaces')!, undefined, 'blog')!.metadata.labels!.team, 'a')
        //Taken away by hand: it is back at once, not at the next look
        kube.objects.put({apiVersion: 'v1', kind: 'Namespace', metadata: {name: 'blog', labels: {team: 'a'}}})
        await until((): boolean => level('blog') === 'baseline', 'the limit again')
    })

    it('waits for a namespace that is not there yet', async (): Promise<void> => {
        await give('later')
        await start()
        await ready()
        kube.objects.put({apiVersion: 'v1', kind: 'Namespace', metadata: {name: 'later'}})
        await until((): boolean => bound().join() === 'later', 'the binding')
    })

    it('takes back what was given while it was away', async (): Promise<void> => {
        kube.objects.put({apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'RoleBinding', metadata: {name: 'k3nest:operators', namespace: 'shop', labels: {'app.kubernetes.io/managed-by': 'k3nest'}}, roleRef: {kind: 'ClusterRole', name: 'edit'}, subjects: []})
        kube.objects.put({apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'RoleBinding', metadata: {name: 'someone-else', namespace: 'shop'}, roleRef: {kind: 'ClusterRole', name: 'edit'}, subjects: []})
        await start()
        const left = (): string[] => kube.objects.list(kube.objects.type('rbac.authorization.k8s.io', 'v1', 'rolebindings')!).map(({metadata}: KubeObject): string => metadata.name)
        await until((): boolean => left().length === 1, 'the binding to go')
        assert.deepStrictEqual(left(), ['someone-else'])
    })

    it('brings back a binding whose role was changed by hand', async (): Promise<void> => {
        kube.objects.put({apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'ClusterRoleBinding', metadata: {name: 'k3nest:view'}, roleRef: {apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: 'cluster-admin'}, subjects: [{kind: 'Group', name: 'k3nest:viewers'}]})
        await start()
        await ready()
        assert.strictEqual(kube.objects.get(kube.objects.type('rbac.authorization.k8s.io', 'v1', 'clusterrolebindings')!, undefined, 'k3nest:view')!.roleRef.name, 'view')
        assert.strictEqual(await codeOf(as('viewer').json({url: '/api/v1/namespaces/shop/secrets'})), 403)
    })

    it('says since when and why the API is down, and comes back by itself', async (): Promise<void> => {
        await start()
        await ready()
        const first: string = api.state.since
        let told: number = 0
        api.on('nodes', (nodes: KubeNode[]): unknown => told += nodes.length)
        await until((): boolean => !!api.nodes, 'the nodes')
        told = 0
        await kube.become('refuse')
        await until((): boolean => api.state.state === 'down', 'down')
        assert.strictEqual(api.state.reason!.code, 'E_API_UNREACHABLE')
        assert.match(api.state.reason!.raw!, /ECONNREFUSED/)
        assert.ok(api.state.since > first)
        assert.strictEqual(api.nodes, undefined)
        assert.throws((): unknown => as('viewer'), {errno: 'E_CLUSTER_DOWN', statusCode: 503})
        await kube.become('up')
        await ready()
        //All of them are told again: who sets something for each node has to do it again
        await until((): boolean => told === 2, 'the nodes again')
        assert.deepStrictEqual(states.filter(({state}: ApiState, index: number): boolean => state !== states[index - 1]?.state).map(({state}: ApiState): string => state), ['ready', 'down', 'ready'])
    })

    it('expects the API to go away when the supervisor stops', async (): Promise<void> => {
        await start()
        await ready()
        ;(await container.get<FakeShutdown>('shutdown')).stopping = true
        await kube.become('refuse')
        await until((): boolean => api.state.state === 'down', 'down')
        assert.deepStrictEqual(api.state.reason, {code: 'E_STOPPING'})
    })

    it('tells a server that is up but not ready from one that is gone, and breaks no connection for it', async (): Promise<void> => {
        await start()
        await ready()
        const answer = await as('viewer').send({url: '/api/v1/pods?watch=1&resourceVersion=0&allowWatchBookmarks=true'})
        let closed: boolean = false
        answer.on('close', (): void => void (closed = true)).on('error', (): void => undefined).resume()
        await kube.become('notReady')
        await until((): boolean => api.state.state === 'down', 'down')
        assert.deepStrictEqual(api.state.reason, {code: 'E_API_NOT_READY', params: {status: 500}, raw: 'etcd'})
        await sleep(200)
        assert.ok(!closed)
        await kube.become('up')
        await ready()
        answer.destroy()
    })

    it('breaks the connections of a machine that says nothing any more', async (): Promise<void> => {
        await start()
        await ready()
        const answer = await as('viewer').send({url: '/api/v1/pods?watch=1&resourceVersion=0'})
        let closed: boolean = false
        answer.on('close', (): void => void (closed = true)).on('error', (): void => undefined).resume()
        await kube.become('hang')
        await until((): boolean => api.state.state === 'down', 'down')
        await until((): boolean => closed, 'the end of the watch')
        //Its power is back: what was broken off does not stand in the way
        await kube.become('up')
        await ready()
        assert.strictEqual(await codeOf(as('viewer').json({url: '/api/v1/pods'})), undefined)
        await until((): boolean => api.nodes?.length === 2, 'the nodes')
    })

    it('asks for another token when its own is refused, and before it is too old', async (): Promise<void> => {
        const tokens = (): number => kube.requests.filter(({url}: RecordedRequest): boolean => url.endsWith('/serviceaccounts/k3nest-gateway/token')).length
        await start()
        await ready()
        assert.strictEqual(tokens(), 1)
        kube.revokeTokens()
        const answer = await as('viewer').send({url: '/api/v1/pods'})
        assert.strictEqual(answer.statusCode, 401)
        answer.resume()
        await until((): boolean => tokens() === 2, 'another token')
        await until(async (): Promise<boolean> => {
            try {
                return await codeOf(as('viewer').json({url: '/api/v1/pods'})) === undefined
            } catch {
                return false
            }
        }, 'the new token to work')
        kube.tokenLasts = 1
        kube.revokeTokens()
        ;(await as('viewer').send({url: '/api/v1/pods'})).resume()
        await until((): boolean => tokens() >= 3, 'the short one')
        await sleep(50)
        //For the life of two tokens, nobody notices
        for (const end: number = Date.now() + 2200; Date.now() < end; await sleep(20)) assert.strictEqual(await codeOf(as('viewer').json({url: '/api/v1/pods'})), undefined)
        assert.ok(tokens() >= 5)
        assert.deepStrictEqual(states.map(({state}: ApiState): string => state), ['ready'])
    })

    it('keeps its token when somebody behind Kubernetes refuses', async (): Promise<void> => {
        const asked = (end: string): number => kube.requests.filter(({url}: RecordedRequest): boolean => url.endsWith(end)).length
        await start()
        await ready()
        kube.interferences.push({resource: 'pods', answer: status(401, 'Unauthorized', 'the kubelet wants to know who asks')})
        for (let count: number = 0; count < 20; count++) {
            const answer = await as('viewer').send({url: '/api/v1/pods'})
            assert.strictEqual(answer.statusCode, 401)
            answer.resume()
            assert.strictEqual((await api.refusal()).errno, 'E_CLUSTER_BEHIND')
        }
        await sleep(100)
        assert.deepStrictEqual([asked('/serviceaccounts/k3nest-gateway/token'), asked('/tokenreviews')], [1, 1], 'asked once for all of them')
        kube.interferences.splice(0)
        assert.strictEqual(await codeOf(as('viewer').json({url: '/api/v1/pods'})), undefined)
    })

    it('trusts nobody but the authority of the cluster', async (): Promise<void> => {
        const [authority, certificate] = ['certificate-authority-data', 'client-certificate-data'].map((name: string): string => kube.kubeconfig.match(new RegExp(`${name}: (\\S+)`))![1])
        writeFileSync(kubeconfig(), kube.kubeconfig.replace(authority, certificate))
        await start()
        await until((): unknown => api.state.reason, 'a reason')
        assert.strictEqual(api.state.reason!.code, 'E_API_UNREACHABLE')
        assert.match(api.state.reason!.raw!, /certificate/)
        assert.strictEqual(kube.requests.length, 0)
        //A cluster made anew has another kubeconfig: it is read again
        writeFileSync(kubeconfig(), kube.kubeconfig)
        await ready()
    })

    it('follows the nodes, and tells only what matters of them', async (): Promise<void> => {
        await start()
        const seen: KubeNode[][] = []
        api.on('nodes', (nodes: KubeNode[]): unknown => seen.push(nodes))
        await until((): boolean => seen.length === 1, 'the nodes')
        assert.deepStrictEqual(seen[0].map(({name, ready: isReady, podCIDR}: KubeNode): unknown => [name, isReady, podCIDR]), [['node1', true, '10.42.0.0/24'], ['node2', true, '10.42.1.0/24']])
        //Nothing that anybody asks for
        const node: KubeObject = sampleNode('node2', 2)
        kube.objects.put({...node, status: {...node.status, images: ['a']}})
        kube.objects.put({...node, spec: {...node.spec, unschedulable: true}})
        await until((): boolean => seen.length === 2, 'the change')
        assert.strictEqual(seen[1].find(({name}: KubeNode): boolean => name === 'node2')!.schedulable, false)
        kube.objects.remove(kube.objects.type('', 'v1', 'nodes')!, undefined, 'node2')
        await until((): boolean => seen.length === 3, 'the removal')
        assert.deepStrictEqual(seen[2].map(({name}: KubeNode): string => name), ['node1'])
    })

    it('reads the nodes again when the changes between are gone', async (): Promise<void> => {
        for (const goneAs of ['status', 'event'] as const) {
            kube.goneAs = goneAs
            await start()
            await until((): boolean => !!api.nodes, 'the nodes')
            //The watch breaks, and what happens meanwhile is forgotten before it can ask
            await kube.become('refuse')
            kube.objects.put(sampleNode('node3', 3))
            kube.objects.compact()
            await kube.become('up')
            await until((): boolean => api.nodes?.length === 3, `node3 after ${goneAs}`)
            kube.objects.remove(kube.objects.type('', 'v1', 'nodes')!, undefined, 'node3')
            await container.destroy()
            container = new Container()
            await container.registerNamed('log', Logger, {level: 'silent'})
            await container.registerNamed('rights', Rights, {file: path.join(directory, 'rights.json')})
        await container.registerNamed('clusterRoles', ClusterRoles, {retry: 40})
            await container.registerNamed('shutdown', FakeShutdown)
        }
    })

    it('serves what is done with the nodes', async (): Promise<void> => {
        await start()
        await ready()
        await container.registerNamed('clusterApi', class extends ClusterApi {
        }, {address: '127.0.0.1', port: kube.port, kubeconfig: kubeconfig(), retryInterval: 20})
        const own: ClusterApi = await container.get<ClusterApi>('clusterApi')
        await own.ready(AbortSignal.timeout(5000))
        const access: ApiAccess = await container.set(ApiAccess)
        const signal: AbortSignal = new AbortController().signal
        assert.strictEqual(await access.isReady(), true)
        assert.strictEqual((await access.list('/api/v1/pods?fieldSelector=spec.nodeName=node1', signal)).every((pod): boolean => pod.spec.nodeName === 'node1'), true)
        await access.patch('/api/v1/nodes/node2', {spec: {unschedulable: true}}, signal)
        assert.strictEqual((await access.get('/api/v1/nodes/node2', signal))!.spec.unschedulable, true)
        assert.strictEqual(await access.get('/api/v1/nodes/node9', signal), undefined)
        const [pod] = await access.list('/api/v1/namespaces/shop/pods', signal)
        kube.interferences.push({resource: 'pods/eviction', times: 2, answer: status(429, 'TooManyRequests', 'Cannot evict pod as it would violate the pod\'s disruption budget.', {causes: [{reason: 'DisruptionBudget'}]})})
        assert.deepStrictEqual(await access.evict('shop', pod.metadata.name, signal), {result: 'refused', message: 'Cannot evict pod as it would violate the pod\'s disruption budget.'})
        assert.strictEqual((await access.evict('shop', pod.metadata.name, signal)).result, 'refused')
        assert.deepStrictEqual(await access.evict('shop', pod.metadata.name, signal), {result: 'accepted'})
        assert.deepStrictEqual(await access.evict('shop', pod.metadata.name, signal), {result: 'gone'})
        assert.strictEqual(await access.delete('/api/v1/nodes/node2', signal), true)
        assert.strictEqual(await access.delete('/api/v1/nodes/node2', signal), false)
        //One that starts, stops or has too much to do is asked again later: to an operation it is the same as none
        for (const code of [429, 503, 504]) {
            kube.interferences.push({resource: 'nodes', times: 1, answer: status(code, 'ServiceUnavailable', 'later')})
            await assert.rejects(access.get('/api/v1/nodes/node1', signal), {errno: 'E_CLUSTER_DOWN', message: /later/})
        }
        kube.interferences.push({resource: 'nodes', answer: status(403, 'Forbidden', 'no')})
        await assert.rejects(access.get('/api/v1/nodes/node1', signal), {errno: 'K8S_Forbidden', message: 'no'})
        await kube.become('refuse')
        await assert.rejects(access.get('/api/v1/nodes/node1', signal), {errno: 'E_CLUSTER_DOWN'})
    })

    it('reads long lists page by page, patches with a test, and evicts the pod it was asked for', async (): Promise<void> => {
        await start()
        await ready()
        const client: KubeClient = api.asSupervisor()
        for (let index: number = 0; index < 1100; index++) kube.objects.put({apiVersion: 'v1', kind: 'ConfigMap', metadata: {name: `c${index}`, namespace: 'blog'}})
        kube.requests.length = 0
        assert.strictEqual((await client.list('/api/v1/namespaces/blog/configmaps')).items.length, 1100)
        assert.strictEqual(kube.requests.filter(({url}: RecordedRequest): boolean => url.includes('/configmaps')).length, 3)
        const image: string = '/spec/template/spec/containers/0/image'
        const deployment: string = '/apis/apps/v1/namespaces/shop/deployments/web'
        const [{image: before}] = (await client.json<KubeObject>({url: deployment})).spec.template.spec.containers
        assert.strictEqual(await codeOf(client.patch(deployment, [{op: 'test', path: image, value: 'other'}, {op: 'replace', path: image, value: 'new'}])), 422)
        const changed: KubeObject = await client.patch<KubeObject>(deployment, [{op: 'test', path: image, value: before}, {op: 'replace', path: image, value: 'new'}])
        assert.strictEqual(changed.spec.template.spec.containers[0].image, 'new')
        const pod: KubeObject = (await client.list<KubeObject>('/api/v1/namespaces/shop/pods')).items[0]
        assert.deepStrictEqual(await client.evict({namespace: 'shop', name: pod.metadata.name, uid: 'another'}), {result: 'gone'})
        assert.deepStrictEqual(await client.evict({namespace: 'shop', name: pod.metadata.name, uid: pod.metadata.uid}, {dryRun: true}), {result: 'accepted'})
        assert.ok(kube.objects.get(kube.objects.type('', 'v1', 'pods')!, 'shop', pod.metadata.name))
    })

    it('stops at once, whatever it is doing', async (): Promise<void> => {
        await start({checkTimeout: 60000, answerTimeout: 60000, connectTimeout: 60000})
        await ready()
        await kube.become('hang')
        await sleep(100)
        const begun: number = Date.now()
        await container.destroy()
        assert.ok(Date.now() - begun < 1000)
    })
})
