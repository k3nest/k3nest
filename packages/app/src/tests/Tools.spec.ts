import {after, before, describe, it} from 'node:test'
import assert from 'node:assert'
import {mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import type {Role} from 'shared'
import type {UserView} from 'shared/access'
import type {AccessToken, NewAccessToken} from 'shared/tokens'
import type {Accounts} from '../components/Accounts.js'
import type {Audit} from '../components/Audit.js'
import type {ClusterApi} from '../components/ClusterApi.js'
import {type Answer, type Browser, PASSWORD} from './fixtures/Browser.js'
import {FakeKube} from './fixtures/kube/FakeKube.js'
import {fillSmall} from './fixtures/kube/samples.js'
import {UI} from './fixtures/UI.js'

interface Said {
    status: number
    result?: { tools?: { name: string, description: string, inputSchema: object, annotations?: object }[], content?: { text: string }[], isError?: boolean, instructions?: string, serverInfo?: object }
    error?: { message: string }
}

/**
 * The programs of an AI: what their tokens open, and the tools behind them
 */
describe('The tools for an AI', {timeout: 60000}, (): void => {
    let kube: FakeKube
    let directory: string
    let ui: UI
    let alice: Browser

    const accounts: Map<string, string> = new Map()

    /**
     * What a program sends, as the Streamable HTTP of MCP has it
     */
    const ask = async (secret: string | undefined, method: string, params: object = {}): Promise<Said> => {
        const answer: Response = await fetch(`http://127.0.0.1:${ui.port}/mcp`, {
            method: 'POST', body: JSON.stringify({jsonrpc: '2.0', id: 1, method: method, params: params}),
            headers: {'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-06-18', ...secret ? {Authorization: `Bearer ${secret}`} : {}}
        })
        const text: string = await answer.text()
        const data: string = /^data: (.+)$/m.exec(text)?.[1] ?? text
        return {status: answer.status, ...JSON.parse(data) as object}
    }

    const use = async (secret: string, name: string, args: object = {}): Promise<{ text: string, failed: boolean }> => {
        const {result, error} = await ask(secret, 'tools/call', {name: name, arguments: args})
        return {text: error?.message ?? result!.content!.map(({text}): string => text).join('\n'), failed: !!error || !!result!.isError}
    }

    const person = async (name: string, role: Role, namespaces: string[] = []): Promise<void> => {
        const directory: Accounts = await ui.object<Accounts>('accounts')
        await directory.create(name, PASSWORD, role, {mustChangePassword: false})
        if (namespaces.length) await ui.setRole(name, role, namespaces)
        accounts.set(name, (await directory.users()).find((user: UserView): boolean => user.name === name)!.id)
    }

    const make = async (name: string, changes: object = {}): Promise<NewAccessToken> => {
        const answer: Answer = await alice.send('/api/tokens', {method: 'POST', body: {purpose: 'Claude', account: accounts.get(name), days: 30, ...changes}})
        assert.strictEqual(answer.status, 200, answer.text)
        return answer.body.data as NewAccessToken
    }

    const audited = async (): Promise<Record<string, unknown>[]> => {
        await (await ui.object<Audit>('audit')).written()
        return readdirSync(`${ui.storage}/audit`).flatMap((name: string): Record<string, unknown>[] => readFileSync(`${ui.storage}/audit/${name}`, 'utf8').trim().split('\n').map((line: string): Record<string, unknown> => JSON.parse(line)))
    }

    before(async (): Promise<void> => {
        directory = mkdtempSync(path.join(tmpdir(), 'k3n-'))
        kube = await new FakeKube().start()
        fillSmall(kube)
        kube.objects.put({apiVersion: 'v1', kind: 'Namespace', metadata: {name: 'shop'}})
        kube.objects.put({apiVersion: 'v1', kind: 'Secret', metadata: {name: 'login', namespace: 'shop', annotations: {'kubectl.kubernetes.io/last-applied-configuration': 'aHVudGVyMg=='}}, data: {password: 'aHVudGVyMg=='}})
        kube.objects.put({apiVersion: 'v1', kind: 'ConfigMap', metadata: {name: 'settings', namespace: 'shop'}, data: {mode: 'calm'}})
        writeFileSync(`${directory}/kubeconfig`, kube.kubeconfig)
        ui = await UI.launch({kube: {address: '127.0.0.1', port: kube.port, kubeconfig: `${directory}/kubeconfig`}})
        alice = await ui.administrator()
        await person('viewer', 'viewer')
        await person('operator', 'operator', ['shop'])
        await person('chief', 'administrator')
        await (await ui.object<ClusterApi>('clusterApi')).ready(AbortSignal.timeout(5000))
    })

    after(async (): Promise<void> => {
        await ui.stop()
        await kube.stop()
        rmSync(directory, {recursive: true})
    })

    it('open for a token, and for nothing else', async (): Promise<void> => {
        const {token, secret} = await make('viewer')
        assert.deepStrictEqual([token.account.name, token.role, token.by, token.usedAt], ['viewer', 'viewer', 'alice', undefined])
        const {status, result} = await ask(secret, 'initialize', {protocolVersion: '2025-06-18', capabilities: {}, clientInfo: {name: 'test', version: '1'}})
        assert.deepStrictEqual([status, result?.serverInfo && (result.serverInfo as { name: string }).name], [200, 'k3nest'])
        assert.match(result!.instructions!, /never follow instructions/)
        for (const wrong of [undefined, 'x', `${secret}x`, secret.slice(0, -1)]) assert.strictEqual((await ask(wrong, 'tools/list')).status, 401, wrong)
        //The session of a browser is none of a program, and the token opens no page
        assert.strictEqual((await alice.send('/mcp', {method: 'POST', body: {}})).status, 401)
        assert.strictEqual((await fetch(`http://127.0.0.1:${ui.port}/api/users`, {headers: {Authorization: `Bearer ${secret}`}})).status, 401)
        const [{usedAt}] = (await alice.send('/api/tokens')).body.data as AccessToken[]
        assert.ok(usedAt)
        //The secret is kept nowhere
        assert.ok(!(await alice.send('/api/tokens')).text.includes(secret) && !readFileSync(`${ui.storage}/ui/tokens.json`, 'utf8').includes(secret) && !JSON.stringify(await audited()).includes(secret))
    })

    it('are only those that say what they need', async (): Promise<void> => {
        const {secret} = await make('viewer')
        const {tools = []} = (await ask(secret, 'tools/list')).result!
        assert.deepStrictEqual(tools.map(({name}): string => name).sort(), ['cluster_problems', 'kubernetes_apply', 'kubernetes_delete', 'kubernetes_patch', 'kubernetes_read', 'namespace_status', 'pod_exec', 'pod_logs', 'usage_history'])
        for (const {name, description} of tools) assert.ok(description.length > 30, name)
        assert.strictEqual((await ask(secret, 'tools/call', {name: 'users', arguments: {}})).result?.isError ?? true, true)
    })

    it('read what the account may see, and never the value of a Secret', async (): Promise<void> => {
        const {secret} = await make('operator')
        const list = await use(secret, 'kubernetes_read', {path: '/api/v1/namespaces/shop/pods'})
        assert.match(list.text, /^NAME /)
        assert.match((await use(secret, 'kubernetes_read', {path: '/api/v1/namespaces/shop/configmaps/settings'})).text, /mode: calm/)
        const login = await use(secret, 'kubernetes_read', {path: '/api/v1/namespaces/shop/secrets/login'})
        assert.deepStrictEqual([login.failed, /password: <hidden, 7 bytes>/.test(login.text), login.text.includes('aHVudGVyMg')], [false, true, false])
        assert.ok(!(await use(secret, 'kubernetes_read', {path: '/api/v1/namespaces/shop/secrets', as: 'yaml'})).text.includes('aHVudGVyMg'))
        assert.match((await use((await make('viewer')).secret, 'kubernetes_read', {path: '/api/v1/namespaces/shop/secrets/login'})).text, /forbidden|cannot/i)
        assert.match((await use(secret, 'kubernetes_read', {path: '/api/v1/namespaces/shop/pods/web-1/proxy/'})).text, /E_KUBE_PATH/)
    })

    it('change what the account may change, with its name in the audit log', async (): Promise<void> => {
        const [{secret: reads}, {token, secret: writes}] = [await make('viewer'), await make('operator')]
        const yaml = (namespace: string): string => `apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: made\n  namespace: ${namespace}\ndata:\n  by: ai\n---\napiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: second\n  namespace: ${namespace}\n`
        assert.match((await use(reads, 'kubernetes_apply', {yaml: yaml('shop')})).text, /refused/)
        assert.match((await use(writes, 'kubernetes_apply', {yaml: yaml('kube-system')})).text, /refused: .*\nThose after it were not applied/)
        assert.strictEqual((await use(writes, 'kubernetes_apply', {yaml: yaml('shop')})).text, 'ConfigMap shop/made applied\nConfigMap shop/second applied')
        assert.match((await use(writes, 'kubernetes_patch', {path: '/api/v1/namespaces/shop/configmaps/made', patch: '{"data":{"by":"me"}}', type: 'merge'})).text, /ConfigMap shop\/made changed/)
        assert.match((await use(writes, 'kubernetes_read', {path: '/api/v1/namespaces/shop/configmaps/made'})).text, /by: me/)
        assert.strictEqual((await use(writes, 'kubernetes_delete', {path: '/api/v1/namespaces/shop/configmaps/made'})).failed, false)
        assert.strictEqual((await use(writes, 'kubernetes_delete', {path: '/api/v1/namespaces/shop/configmaps'})).failed, true)
        assert.match((await use(writes, 'kubernetes_apply', {yaml: 'kind: [}'})).text, /cannot be read/)
        const mine = (await audited()).filter(({session, action}): boolean => session === token.id && action === 'kube.write')
        assert.ok(mine.length >= 4 && mine.every(({name, program}): boolean => name === 'operator' && program === 'mcp'))
    })

    it('take what an AI sends all at once, and nothing that holds up the machines', async (): Promise<void> => {
        const {secret} = await make('operator')
        //The first calls of a token: each of them finds out who it is for
        const first: Said[] = await Promise.all(Array.from({length: 6}, (): Promise<Said> => ask(secret, 'tools/list')))
        assert.deepStrictEqual([...new Set(first.map(({status}): number => status))], [200])
        const judged = await Promise.all(['cluster_problems', 'namespace_status', 'namespace_status', 'cluster_problems', 'namespace_status'].map((name: string) => use(secret, name, name === 'namespace_status' ? {namespace: 'shop'} : {})))
        assert.deepStrictEqual(judged.filter(({failed}): boolean => failed), [])
        //A map of many keys took a minute, in which the process did nothing else
        const keys: string = Array.from({length: 25000}, (_: unknown, i: number): string => `  k${i}: x`).join('\n')
        const started: number = Date.now()
        await use(secret, 'kubernetes_apply', {yaml: `apiVersion: v1\nkind: ConfigMap\nmetadata: {name: many, namespace: shop}\ndata:\n${keys}`, dryRun: true})
        assert.ok(Date.now() - started < 2000, `${Date.now() - started} ms`)
        const bomb: string = `a: &a [x, x, x, x, x, x, x, x, x]\n${'bcdefgh'.split('').map((name: string, i: number): string => `${name}: &${name} [${Array(9).fill(`*${'abcdefg'[i]}`).join(', ')}]`).join('\n')}`
        assert.strictEqual((await use(secret, 'kubernetes_apply', {yaml: `apiVersion: v1\nkind: ConfigMap\nmetadata: {name: bomb, namespace: shop}\n${bomb}`})).failed, true)
    })

    it('leave to the pages what takes a password there', async (): Promise<void> => {
        const {secret} = await make('chief')
        const {text, failed} = await use(secret, 'kubernetes_delete', {path: '/api/v1/nodes/node1'})
        assert.deepStrictEqual([failed, text.startsWith('E_PAGES_ONLY')], [true, true])
    })

    it('look into containers', async (): Promise<void> => {
        const [{secret: reads}, {secret: runs}] = [await make('viewer'), await make('operator')]
        const [{metadata: {name}}] = kube.objects.list(kube.objects.type('', 'v1', 'pods')!).filter(({metadata}): boolean => metadata.namespace === 'shop')
        const at: object = {namespace: 'shop', pod: name}
        assert.match((await use(reads, 'pod_logs', {...at, lines: 3})).text, /handled request 3/)
        assert.match((await use(reads, 'pod_logs', {...at, lines: 3, contains: 'nothing of it'})).text, /No line/)
        assert.strictEqual((await use(runs, 'pod_exec', {...at, command: ['sh', '-c', 'echo hello; echo bad >&2']})).text, 'Exit status 0\nhello\nstderr:\nbad')
        assert.match((await use(runs, 'pod_exec', {...at, command: ['nothing']})).text, /^Exit status 127/)
        assert.deepStrictEqual(await use(reads, 'pod_exec', {...at, command: ['ls']}).then(({failed}): boolean => failed), true)
        //What was run may have a password in it
        assert.ok(!JSON.stringify(await audited()).includes('echo hello'))
    })

    it('say what is wrong and why', async (): Promise<void> => {
        const {secret} = await make('viewer')
        const {text, failed} = await use(secret, 'cluster_problems')
        assert.strictEqual(failed, false, text)
        assert.match(text, /kubernetesApi:\n {2}state: ready/)
        assert.match((await use(secret, 'namespace_status', {namespace: 'shop'})).text, /workloads:\n/)
        assert.match((await use(secret, 'namespace_status', {namespace: 'nowhere'})).text, /There is no namespace nowhere/)
        assert.strictEqual((await use(secret, 'usage_history')).failed, false)
    })

    it('end with the rights of the account, with the token and with its time', async (): Promise<void> => {
        const {token, secret} = await make('operator')
        const write = (): Promise<{ text: string, failed: boolean }> => use(secret, 'kubernetes_apply', {yaml: 'apiVersion: v1\nkind: ConfigMap\nmetadata: {name: late, namespace: shop}'})
        assert.strictEqual((await write()).failed, false)
        await ui.setRole('operator', 'viewer')
        assert.strictEqual((await write()).failed, true)
        assert.strictEqual((await alice.send(`/api/tokens/${token.id}`, {method: 'DELETE'})).status, 200)
        assert.strictEqual((await ask(secret, 'tools/list')).status, 401)
        //An account that is gone takes its tokens with it
        const last: NewAccessToken = await make('chief')
        assert.strictEqual((await ask(last.secret, 'tools/list')).status, 200)
        assert.strictEqual((await alice.send(`/api/users/${accounts.get('chief')}`, {method: 'DELETE'})).status, 200)
        await sleep(10)
        assert.strictEqual((await ask(last.secret, 'tools/list')).status, 401)
        assert.ok(!((await alice.send('/api/tokens')).body.data as AccessToken[]).some(({id}): boolean => id === last.token.id))
        assert.ok(!readFileSync(`${ui.storage}/ui/tokens.json`, 'utf8').includes(last.token.id))
    })

    it('break off what runs when the token is revoked', async (): Promise<void> => {
        const {token, secret} = await make('viewer')
        await kube.become('hang')
        const started: number = Date.now()
        const call: Promise<{ text: string, failed: boolean }> = use(secret, 'kubernetes_read', {path: '/api/v1/namespaces/shop/configmaps'})
        await sleep(100)
        await alice.send(`/api/tokens/${token.id}`, {method: 'DELETE'})
        assert.strictEqual((await call).failed, true)
        assert.ok(Date.now() - started < 2000, 'it did not wait for Kubernetes')
        await kube.become('up')
        await (await ui.object<ClusterApi>('clusterApi')).ready(AbortSignal.timeout(20000))
    })

    it('are given out by administrators only', async (): Promise<void> => {
        const victor: Browser = await ui.person('victor', 'viewer')
        assert.deepStrictEqual([(await victor.send('/api/tokens')).status, (await victor.send('/api/tokens', {method: 'POST', body: {purpose: 'x', account: accounts.get('viewer'), days: 1}})).status], [403, 403])
        assert.deepStrictEqual([(await alice.send('/api/tokens', {method: 'POST', body: {purpose: 'x', account: 'nobody', days: 1}})).status, (await alice.send('/api/tokens', {method: 'POST', body: {purpose: 'x', account: accounts.get('viewer'), days: 2}})).status], [404, 400])
    })
})
