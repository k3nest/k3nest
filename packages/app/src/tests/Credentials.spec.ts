import {after, before, describe, it} from 'node:test'
import assert from 'node:assert'
import {mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import {parse} from 'yaml'
import type {CredentialsView, NewCredential} from 'shared/credentials'
import type {ClusterApi} from '../components/ClusterApi.js'
import type {Answer, Browser} from './fixtures/Browser.js'
import {FakeKube} from './fixtures/kube/FakeKube.js'
import {fillSmall} from './fixtures/kube/samples.js'
import {UI} from './fixtures/UI.js'

/**
 * What lets other programs into the cluster, from the page to Kubernetes
 */
describe('The credentials', {timeout: 60000}, (): void => {
    let kube: FakeKube
    let directory: string
    let ui: UI
    let alice: Browser

    const order = (changes: object = {}): { method: string, body: object } => ({method: 'POST', body: {purpose: '构建服务器', right: 'namespaceEditor', namespace: 'shop', days: 30, address: 'k3nest.example.org', ...changes}})

    const all = async (): Promise<CredentialsView> => (await alice.send('/api/credentials')).body.data as CredentialsView

    before(async (): Promise<void> => {
        directory = mkdtempSync(path.join(tmpdir(), 'k3n-'))
        kube = await new FakeKube().start()
        fillSmall(kube)
        writeFileSync(`${directory}/kubeconfig`, kube.kubeconfig)
        ui = await UI.launch({kube: {address: '127.0.0.1', port: kube.port, kubeconfig: `${directory}/kubeconfig`}})
        alice = await ui.administrator()
        await (await ui.object<ClusterApi>('clusterApi')).ready(AbortSignal.timeout(5000))
    })

    after(async (): Promise<void> => {
        await ui.stop()
        await kube.stop()
        rmSync(directory, {recursive: true})
    })

    it('are accounts of their own, given out once and taken back one by one', async (): Promise<void> => {
        const answer: Answer = await alice.send('/api/credentials', order())
        assert.strictEqual(answer.status, 200, answer.text)
        const {credential, kubeconfig} = answer.body.data as NewCredential
        const file = parse(kubeconfig)
        assert.deepStrictEqual([file.clusters[0].cluster.server, file.clusters[0].cluster['tls-server-name'], file.contexts[0].context.namespace], ['https://k3nest.example.org:6443', 'kubernetes', 'shop'])
        assert.match(Buffer.from(file.clusters[0].cluster['certificate-authority-data'], 'base64').toString(), /BEGIN CERTIFICATE/)
        //Whoever has it must not get the whole cluster with a pod
        assert.strictEqual(kube.objects.get(kube.objects.type('', 'v1', 'namespaces')!, undefined, 'shop')!.metadata.labels?.['pod-security.kubernetes.io/enforce'], 'baseline')
        const {token} = file.users[0].user
        assert.ok(token)
        const {port, credentials} = await all()
        assert.deepStrictEqual([port, credentials], [6443, [credential]])
        assert.deepStrictEqual([credential.purpose, credential.by, credential.namespace], ['构建服务器', 'alice', 'shop'])
        //Nothing that was given out is kept, nor written down
        assert.ok(!(await alice.send('/api/credentials')).text.includes(token))
        for (const name of readdirSync(`${ui.storage}/audit`)) assert.ok(!readFileSync(`${ui.storage}/audit/${name}`, 'utf8').includes(token))
        await alice.send('/api/credentials', order({purpose: 'other', right: 'viewer', namespace: undefined, address: '192.0.2.4:16443'}))
        assert.strictEqual((await alice.send(`/api/credentials/${credential.id}`, {method: 'DELETE'})).status, 200)
        assert.deepStrictEqual((await all()).credentials.map(({purpose, right}) => [purpose, right]), [['other', 'viewer']])
    })

    it('can hold until they are revoked', async (): Promise<void> => {
        const making: Promise<Answer> = alice.send('/api/credentials', order({days: 0}))
        //What Kubernetes does: it puts a token into the Secret
        const path = '/api/v1/namespaces/kube-system/secrets'
        const api: ClusterApi = await ui.object<ClusterApi>('clusterApi')
        let name: string | undefined
        for (const end: number = Date.now() + 5000; !name && Date.now() < end; await sleep(20)) name = (await api.asSupervisor().list<{ metadata: { name: string } }>(path)).items.find(({metadata}): boolean => metadata.name.startsWith('k3nest-credential-'))?.metadata.name
        assert.ok(name)
        await api.asSupervisor().patch(`${path}/${name}`, [{op: 'add', path: '/data', value: {token: Buffer.from('lasting').toString('base64')}}])
        const {credential, kubeconfig} = (await making).body.data as NewCredential
        assert.deepStrictEqual([credential.expiresAt, parse(kubeconfig).users[0].user.token], [undefined, 'lasting'])
        assert.strictEqual((await all()).credentials.find(({id}): boolean => id === credential.id)?.expiresAt, undefined)
        assert.strictEqual((await alice.send(`/api/credentials/${credential.id}`, {method: 'DELETE'})).status, 200)
        assert.ok(!(await api.asSupervisor().list<{ metadata: { name: string } }>(path)).items.some(({metadata}): boolean => metadata.name === name))
    })

    it('take what makes sense, from administrators only', async (): Promise<void> => {
        const wrong: object[] = [{namespace: undefined}, {right: 'administrator'}, {right: 'root'}, {days: 3650}, {purpose: ' '}, {address: 'https://x'}, {address: 'x:99999'}, {address: 'a\nb'}, {namespace: 'kube-system'}]
        for (const changes of wrong) assert.strictEqual((await alice.send('/api/credentials', order(changes))).status, 400, JSON.stringify(changes))
        const olga: Browser = await ui.person('olga', 'operator')
        for (const request of [{}, order()]) assert.strictEqual((await olga.send('/api/credentials', request)).status, 403)
    })

    it('leave nothing behind when one cannot be made as a whole', async (): Promise<void> => {
        const {credentials: before} = await all()
        kube.interferences.push({verb: 'create', resource: 'serviceaccounts/token', answer: {kind: 'Status', apiVersion: 'v1', status: 'Failure', code: 500, message: 'no'}, times: 1})
        assert.ok((await alice.send('/api/credentials', order())).status >= 400)
        assert.deepStrictEqual((await all()).credentials, before)
    })
})
