import {after, before, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {existsSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {setTimeout as sleep} from 'node:timers/promises'
import type {HelmRun} from 'shared/helm'
import type {Audit} from '../components/Audit.js'
import type {ClusterApi} from '../components/ClusterApi.js'
import type {Helm} from '../components/Helm.js'
import type {Answer, Browser} from './fixtures/Browser.js'
import {FakeKube} from './fixtures/kube/FakeKube.js'
import {fillSmall} from './fixtures/kube/samples.js'
import {playedHelm} from './fixtures/playedHelm.js'
import {newStorage, UI} from './fixtures/UI.js'

interface Call {
    args: string[]
    input: string
    env: Record<string, string>
    pid: number
}

describe('Helm behind the door', {timeout: 60000}, (): void => {
    const storage: string = newStorage()
    const {program, calls} = playedHelm(storage)
    let kube: FakeKube
    let ui: UI
    let alice: Browser
    let olga: Browser
    let helm: Helm
    //What helm was asked while the repositories offered were written down, before the first test
    let offering: Call[] = []
    let offeredFirst: boolean = false

    //Without the one that goes on beside the others
    const called = (): Call[] => existsSync(calls) ? readFileSync(calls, 'utf8').trim().split('\n').map((line: string): Call => JSON.parse(line) as Call).filter(({args}: Call): boolean => args[1] !== 'slow') : []
    const post = (browser: Browser, path: string, body: object = {}): Promise<Answer> => browser.send(`/api/helm${path}`, {method: 'POST', body: body})
    const audit = async (): Promise<string> => {
        await (await ui.object<Audit>('audit')).written()
        return readdirSync(`${storage}/audit`).map((file: string): string => readFileSync(`${storage}/audit/${file}`, 'utf8')).join('')
    }

    before(async (): Promise<void> => {
        kube = await new FakeKube().start()
        fillSmall(kube)
        writeFileSync(`${storage}/kubeconfig`, kube.kubeconfig)
        ui = await UI.launch({
            storage: storage, run: `${storage}/run`, helm: program, kube: {address: '127.0.0.1', port: kube.port, kubeconfig: `${storage}/kubeconfig`},
            helmOffers: [{name: 'jetstack', url: 'https://charts.example'}, {name: 'cnpg', url: 'https://cnpg.example'}, {name: 'gone', url: 'https://gone.example'}]
        })
        await (await ui.object<ClusterApi>('clusterApi')).ready(AbortSignal.timeout(5000))
        //Before anybody asks for helm: it begins with the supervisor
        for (let i: number = 0; i < 100 && !existsSync(`${storage}/helm/offered.json`); i++) await sleep(50)
        offeredFirst = existsSync(`${storage}/helm/offered.json`)
        helm = await ui.object<Helm>('helm')
        await helm.offering
        offering = called()
        alice = await ui.administrator()
        olga = await ui.person('olga', 'operator')
    })

    beforeEach((): void => rmSync(calls, {force: true}))

    after(async (): Promise<void> => {
        await ui.stop()
        await kube.stop()
    })

    it('begins with the repositories offered, and reads their indexes without the cluster', async (): Promise<void> => {
        assert.ok(offeredFirst, 'offered at the start, before anybody asked for helm')
        assert.deepStrictEqual(JSON.parse(readFileSync(`${storage}/helm/offered.json`, 'utf8')), ['jetstack', 'cnpg', 'gone'])
        assert.match(readFileSync(`${storage}/helm/config/repositories.yaml`, 'utf8'), /^repositories:\n- name: jetstack\n {2}url: https:\/\/charts\.example\n- name: cnpg\n/m)
        assert.deepStrictEqual(offering.map(({args}: Call): string => args.join(' ')), ['repo list --output json', 'repo update jetstack', 'repo update cnpg', 'repo update gone'])
        assert.ok(offering.every(({env}: Call): boolean => !env.HELM_KUBETOKEN && !env.HELM_KUBEASUSER))
        assert.deepStrictEqual((await alice.send('/api/helm/repositories')).body.data, [
            {name: 'jetstack', url: 'https://charts.example', indexed: true}, {name: 'cnpg', url: 'https://cnpg.example', indexed: true}, {name: 'gone', url: 'https://gone.example', indexed: false}
        ])
    })

    it('offers a repository once: one that was removed stays away, one without an index is read again', async (): Promise<void> => {
        const file: string = `${storage}/helm/config/repositories.yaml`
        const before: string = readFileSync(file, 'utf8')
        try {
            writeFileSync(file, before.replace(/- name: cnpg\n {2}url: \S+\n/, ''))
            //As at the next start
            await (helm as unknown as { offer(): Promise<void> }).offer()
            assert.doesNotMatch(readFileSync(file, 'utf8'), /cnpg/)
            assert.deepStrictEqual(called().map(({args}: Call): string => args.join(' ')), ['repo list --output json', 'repo update gone'])
        } finally {
            writeFileSync(file, before)
        }
    })

    it('lists the releases as the person who asks', async (): Promise<void> => {
        const {status, body} = await alice.send('/api/helm/releases')
        assert.strictEqual(status, 200)
        assert.deepStrictEqual(body.data.map(({name, chart, version, status: state}: Record<string, string>): string[] => [name, chart, version, state]), [['certs', 'cert-manager', 'v1.19.0', 'pending-upgrade'], ['web', 'cert-manager', 'v1.19.0', 'deployed']])
        const [{env, args}] = called()
        assert.deepStrictEqual([env.HELM_KUBEASUSER, env.HELM_KUBEASGROUPS], ['k3nest:alice', 'k3nest:administrators'])
        assert.ok(env.HELM_KUBETOKEN && !args.join(' ').includes(env.HELM_KUBETOKEN))
        assert.match(readFileSync(env.HELM_KUBECAFILE, 'utf8'), /BEGIN CERTIFICATE/)
    })

    it('lets a question wait for its place, and drops it when its page is left', async (): Promise<void> => {
        const all: Answer[] = await Promise.all(Array.from({length: 12}, (): Promise<Answer> => alice.send('/api/helm/releases')))
        assert.deepStrictEqual(all.map(({status}: Answer): number => status), Array(12).fill(200))
        rmSync(calls)

        const page: AbortController = new AbortController()
        const left: Promise<unknown> = Promise.allSettled(Array.from({length: 6}, (): Promise<Answer> => alice.send('/api/helm/releases/shop/held', {signal: page.signal})))
        while (called().length < 8) await sleep(50)
        const next: Promise<Answer> = alice.send('/api/helm/releases')
        await sleep(300)
        const held: Call[] = called()
        assert.deepStrictEqual([held.length, held.some(({args}: Call): boolean => args[0] === 'list')], [8, false], 'four at a time, two programs each')
        page.abort()
        await left
        assert.strictEqual((await next).status, 200)
        assert.strictEqual(called().length, 9, 'those that waited were never asked')
        const runs = ({pid}: Call): boolean => {
            try {
                return process.kill(pid, 0)
            } catch {
                return false
            }
        }
        while (held.some(runs)) await sleep(50)
    })

    it('is for administrators only', async (): Promise<void> => {
        for (const path of ['/releases', '/releases/shop/web', '/releases/shop/web/values', '/runs', '/repositories', '/charts']) assert.strictEqual((await olga.send(`/api/helm${path}`)).status, 403, path)
        assert.strictEqual((await post(olga, '/releases', {release: 'web', namespace: 'shop', chart: 'jetstack/cert-manager'})).status, 403)
        assert.deepStrictEqual(called(), [])
    })

    it('gives the values to helm and to nobody else', async (): Promise<void> => {
        const {status, body} = await post(alice, '/releases', {release: 'web', namespace: 'shop', chart: 'jetstack/cert-manager', version: 'v1.19.0', values: 'password: s3cret-value\n'})
        assert.strictEqual(status, 202)
        assert.strictEqual((await helm.over(body.data.id)).state, 'succeeded')
        const [{args, input, env}] = called()
        assert.strictEqual(input, 'password: s3cret-value\n')
        assert.ok(!JSON.stringify([args, env]).includes('s3cret-value'))
        const written: string = await audit()
        assert.match(written, /"chart":"jetstack\/cert-manager","version":"v1\.19\.0".*"helm\.install","result":"done".*"shop\/web"/)
        assert.ok(!written.includes('s3cret-value'))
        assert.ok(!JSON.stringify((await alice.send('/api/helm/runs')).body).includes('s3cret-value'))
    })

    it('shows what somebody has typed only once it is written down who asks', async (): Promise<void> => {
        const {body} = await alice.send('/api/helm/releases/shop/web/values?revision=2')
        assert.strictEqual(body.data, 'password: a-value\n')
        assert.deepStrictEqual(called()[0].args, ['get', 'values', 'web', '--namespace', 'shop', '--revision', '2', '--output', 'yaml'])
        assert.match(await audit(), /"helm\.values\.read".*"shop\/web"/)
        //Neither the page of a release nor a trial says any of it
        for (const answer of [await alice.send('/api/helm/releases/shop/web'), await post(alice, '/releases/try', {release: 'web', namespace: 'shop', chart: 'jetstack/cert-manager'})]) {
            assert.strictEqual(answer.status, 200, answer.text)
            assert.ok(!answer.text.includes('a-value'))
        }
    })

    it('says why a change failed, and does it when that is accepted', async (): Promise<void> => {
        const order = {chart: 'jetstack/cert-manager', values: ''}
        const {body} = await post(alice, '/releases/shop/conflict/upgrade', order)
        const run: HelmRun = await helm.over(body.data.id)
        assert.deepStrictEqual([run.state, run.code], ['failed', 'E_HELM_CONFLICT'])
        assert.match(run.raw!, /conflict with "k3nest"/)
        assert.match(await audit(), /"helm\.upgrade","result":"failed".*"reason":"E_HELM_CONFLICT"/)
        const again: Answer = await post(alice, '/releases/shop/conflict/upgrade', {...order, force: true})
        assert.strictEqual((await helm.over(again.body.data.id)).state, 'succeeded')
    })

    it('installs a chart of k3s without the internet, and before it what it needs', async (): Promise<void> => {
        assert.deepStrictEqual((await alice.send('/api/helm/charts/versions?chart=k3s/traefik')).body.data, [{name: 'k3s/traefik', version: '42.4.101+up42.4.1'}])
        const {body} = await post(alice, '/releases', {release: 'traefik', namespace: 'traefik', createNamespace: true, chart: 'k3s/traefik', values: 'a: 1\n'})
        assert.strictEqual((await helm.over(body.data.id)).state, 'succeeded')
        const changes: Call[] = called().filter(({args}: Call): boolean => ['install', 'upgrade'].includes(args[0]))
        const file = (chart: string): string => `${storage}/helm/k3s/${chart}.tgz`
        assert.deepStrictEqual(changes.map(({args, input}: Call): unknown[] => [...args.slice(0, 3), input]), [['upgrade', 'traefik-crd', file('traefik-crd-41.6.101+up42.4.1'), ''], ['install', 'traefik', file('traefik-42.4.101+up42.4.1'), 'a: 1\n']])
        assert.match(readFileSync(changes[0].args[2], 'utf8'), /the chart traefik-crd-/)
        assert.match(readFileSync(changes[1].args[changes[1].args.indexOf('--values') + 1], 'utf8'), /tag: "3\.7\.19"/)
        assert.strictEqual((await post(alice, '/repositories', {name: 'k3s', url: 'https://a.example'})).body.errno, 'E_HELM_EXISTS')
    })

    it('does one after the other', async (): Promise<void> => {
        const {body} = await post(alice, '/releases/shop/slow/upgrade', {chart: 'jetstack/cert-manager'})
        const {status, body: refused} = await post(alice, '/releases/shop/web/rollback', {revision: 1})
        assert.deepStrictEqual([status, refused.errno], [409, 'E_HELM_BUSY'])
        assert.strictEqual((await alice.send('/api/helm/runs')).body.data[0].id, body.data.id)
    })

    it('refuses what could be another argument, or a file of the supervisor', async (): Promise<void> => {
        for (const change of [{release: '--kube-token=x'}, {release: 'Web'}, {namespace: '../a'}, {chart: '/storage/cluster/kubeconfig'}, {chart: 'file:///etc/passwd'}, {chart: './x'}, {chart: 'oci://me:pw@ghcr.io/a'}, {version: '-1'}, {timeout: 0}]) {
            const {status} = await post(alice, '/releases', {release: 'web', namespace: 'shop', chart: 'jetstack/cert-manager', ...change})
            assert.strictEqual(status, 400, JSON.stringify(change))
        }
        for (const url of ['file:///etc', 'https://me:pw@a.example', '-x']) assert.strictEqual((await post(alice, '/repositories', {name: 'a', url: url})).status, 400, url)
        assert.deepStrictEqual(called(), [])
    })

    it('keeps the password of a repository out of sight', async (): Promise<void> => {
        assert.strictEqual((await post(alice, '/repositories', {name: 'mine', url: 'https://charts.example/a', user: 'me', password: 'pa55word'})).status, 200)
        const add: Call = called().find(({args}: Call): boolean => args[1] === 'add')!
        assert.deepStrictEqual([add.args, add.input], [['repo', 'add', 'mine', 'https://charts.example/a', '--username=me', '--password-stdin'], 'pa55word'])
        assert.ok(!add.env.HELM_KUBETOKEN)
        assert.ok(!(await audit()).includes('pa55word'))
        const bad: Answer = await post(alice, '/repositories', {name: 'bad', url: 'https://bad.example'})
        assert.deepStrictEqual([bad.status, bad.body.errno], [502, 'E_HELM_REPOSITORY'])
        //What helm said gets to the person who asked
        assert.match(String(bad.body.params.said), /^looks like "https:\/\/bad\.example" is not a valid chart repository/)
        assert.strictEqual((await post(alice, '/repositories', {name: 'jetstack', url: 'https://b.example'})).body.errno, 'E_HELM_EXISTS')
    })

    it('finds charts, their versions and what they come with', async (): Promise<void> => {
        assert.deepStrictEqual((await alice.send('/api/helm/charts')).body.data.map(({name}: { name: string }): string => name), ['k3s/gateway-api-crd', 'k3s/traefik', 'jetstack/cert-manager', 'jetstack/cert-manager-csi'])
        assert.deepStrictEqual((await alice.send('/api/helm/charts/versions?chart=jetstack/cert-manager')).body.data.map(({version}: { version: string }): string => version), ['v1.19.0'])
        assert.deepStrictEqual((await alice.send('/api/helm/charts/details?chart=jetstack/cert-manager&version=v1.19.0')).body.data, {values: '# How many\nreplicas: 1\n', readme: '# cert-manager'})
        assert.strictEqual((await alice.send('/api/helm/releases/shop/gone')).body.errno, 'E_HELM_UNKNOWN')
    })
})
