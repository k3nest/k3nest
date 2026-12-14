import {after, before, describe, it} from 'node:test'
import assert from 'node:assert'
import {once} from 'node:events'
import {readdirSync, readFileSync, writeFileSync} from 'node:fs'
import {setTimeout as sleep} from 'node:timers/promises'
import {CLOSE_SESSION_ENDED} from 'shared/access'
import {WebSocket} from 'ws'
import type {ClusterApi} from '../components/ClusterApi.js'
import type {Answer, Browser} from './fixtures/Browser.js'
import {FakeKube} from './fixtures/kube/FakeKube.js'
import type {KubeObject} from './fixtures/kube/objects.js'
import {fillSmall} from './fixtures/kube/samples.js'
import {newStorage, UI} from './fixtures/UI.js'

const SHOP: string = '/api/v1/namespaces/shop'

interface Channel {
    socket: WebSocket
    got: Buffer[]
    code?: number
}

/**
 * The gateway behind the real door: it needs the tracks access and gateway together, and belongs into packages/app/src/tests
 * once they are
 */
describe('The gateway behind the door', {timeout: 60000}, (): void => {
    const storage: string = newStorage()
    let kube: FakeKube
    let ui: UI
    let alice: Browser
    let bob: Browser
    let pod: string

    before(async (): Promise<void> => {
        kube = await new FakeKube().start()
        kube.logInterval = 20
        fillSmall(kube)
        writeFileSync(`${storage}/kubeconfig`, kube.kubeconfig)
        ui = await UI.launch({storage: storage, run: `${storage}/run`, kube: {address: '127.0.0.1', port: kube.port, kubeconfig: `${storage}/kubeconfig`}})
        await (await ui.object<ClusterApi>('clusterApi')).ready(AbortSignal.timeout(5000))
        alice = await ui.administrator()
        bob = await ui.person('bob', 'viewer')
        pod = kube.objects.list(kube.objects.type('', 'v1', 'pods')!, 'shop')[0].metadata.name
    })

    after((): Promise<void> => kube.stop())

    const ticket = (browser: Browser, path: string | undefined, kind: string = 'channel'): Promise<Answer> => browser.send('/api/tickets', {
        method: 'POST', body: {kind: kind, target: path ? {type: 'kube', path: path} : {type: 'live'}}
    })

    async function open(browser: Browser, path?: string, protocols: string[] = []): Promise<Channel> {
        const {status, text, body} = await ticket(browser, path)
        assert.strictEqual(status, 200, text)
        const socket: WebSocket = new WebSocket(`ws://127.0.0.1:${ui.port}/api/channel/${body.data.ticket}`, protocols, {
            origin: browser.origin, headers: {Cookie: browser.cookie, Host: `localhost:${ui.port}`}
        })
        const channel: Channel = {socket: socket, got: []}
        socket.on('message', (data: Buffer): unknown => channel.got.push(data)).on('close', (code: number): void => void (channel.code = code))
        await once(socket, 'open')
        return channel
    }

    it('passes on what a person may ask, with the headers for what is no page', async (): Promise<void> => {
        const {status, headers} = await alice.send(`/api/k8s${SHOP}/pods`)
        assert.strictEqual(status, 200)
        assert.deepStrictEqual([headers['content-security-policy'], headers['cache-control'], headers['x-content-type-options'], headers['x-k3nest']], ['sandbox', 'no-store, no-transform', 'nosniff', '1'])
        assert.strictEqual((await alice.send(`/api/k8s${SHOP}/pods`, {headers: {'X-K3nest-Key': undefined}})).status, 401)
        assert.strictEqual((await bob.send(`/api/k8s${SHOP}/secrets`)).status, 403)
        assert.doesNotMatch((await alice.send(`/api/k8s${SHOP}/secrets`)).text, /sample-value/)
        const patch = (type: string, origin?: string): Promise<Answer> => alice.send(`/api/k8s${SHOP}/configmaps/web-config`, {method: 'PATCH', body: '{"data":{"a":"b"}}', headers: {'Content-Type': type}, ...(origin ? {origin: origin} : {})})
        assert.deepStrictEqual([(await patch('application/merge-patch+json')).status, (await patch('application/merge-patch+json', 'https://elsewhere.example')).status, (await patch('text/plain')).status], [200, 403, 415])
    })

    it('opens terminals, logs and the live channel with tickets, until the person signs out', async (): Promise<void> => {
        const refused: Answer = await ticket(bob, `${SHOP}/pods/${pod}/exec?command=sh`)
        assert.deepStrictEqual([refused.status, refused.body.errno, refused.body.params], [403, 'E_KUBE_DENIED', {verb: 'create', resource: 'pods/exec', namespace: 'shop'}])
        const terminal: Channel = await open(alice, `${SHOP}/pods/${pod}/exec?command=sh&stdin=true&stdout=true&tty=true`, ['v5.channel.k8s.io', 'v4.channel.k8s.io'])
        const log: Channel = await open(bob, `${SHOP}/pods/${pod}/log?follow=true`, ['binary.k8s.io'])
        const live: Channel = await open(alice)
        terminal.socket.send(Buffer.from('\0echo a""b\r'))
        live.socket.send(JSON.stringify({op: 'watch', id: 1, path: `${SHOP}/pods`, from: kube.objects.version}))
        await sleep(200)
        kube.objects.put({apiVersion: 'v1', kind: 'Pod', metadata: {name: 'late', namespace: 'shop'}, status: {phase: 'Running'}} as KubeObject)
        await sleep(100)
        assert.match(Buffer.concat(terminal.got).toString(), /ab\r\n/)
        assert.ok(log.got.length > 5)
        assert.match(String(live.got[0]), /^{"id":1,"event":{"type":"ADDED",.*"late"/)
        const file: Answer = await ticket(bob, `${SHOP}/pods/${pod}/log?tailLines=2`, 'download')
        const {status, headers} = await bob.send(`/api/download/${file.body.data.ticket}`, {headers: {'X-K3nest-Key': undefined}})
        assert.deepStrictEqual([status, headers['content-disposition']], [200, `attachment; filename="${pod}.log"`])
        await alice.send('/api/session', {method: 'DELETE'})
        await sleep(200)
        assert.deepStrictEqual([live.code, terminal.code, log.code], [CLOSE_SESSION_ENDED, 1006, undefined])
    })

    it('remembers what was done, and stops at once with a log open', async (): Promise<void> => {
        const begun: number = Date.now()
        await ui.app.dispose()
        assert.ok(Date.now() - begun < 2000)
        const entries = readdirSync(`${storage}/audit`).flatMap((name: string): { action: string, name: string }[] => readFileSync(`${storage}/audit/${name}`, 'utf8').trim().split('\n').map((line: string) => JSON.parse(line)))
        assert.deepStrictEqual(entries.filter(({action}): boolean => action.startsWith('kube.')).map(({action, name}): string => `${name} ${action}`), ['alice kube.write', 'alice kube.exec.open', 'alice kube.exec.close'])
        await ui.stop().catch((): void => undefined)
    })
})
