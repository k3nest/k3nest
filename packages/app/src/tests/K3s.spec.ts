import {after, before, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {Component, Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {createHash} from 'node:crypto'
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {createServer, type Server} from 'node:http'
import type {AddressInfo} from 'node:net'
import {tmpdir} from 'node:os'
import path from 'node:path'
import type {KubeObject} from 'shared/health'
import {ClusterSpec} from '../components/ClusterSpec.js'
import {type K3sRelease, K3sReleases} from '../components/K3sReleases.js'
import {sizeFromHeaders} from '../lib/download.js'
import {installedVersion, k3sConfiguration, releasePlace} from '../lib/k3s.js'
import {type K3sSource, SOURCE_URL} from 'shared/releases'
import {isReadySince} from '../lib/kubernetes.js'
import type {NodeRecord, VmNode} from '../lib/nodes.js'

const sha256 = (content: string): string => createHash('sha256').update(content).digest('hex')

class FakeRegistry extends Component {
    public readonly exists: boolean = true

    public readonly server: { installation: NodeRecord['installation'] } = {installation: 'pending'}
}

const node = (name: string, slot: number): VmNode => ({
    name: name,
    kind: 'vm',
    role: slot === 1 ? 'server' : 'agent',
    architecture: 'aarch64',
    installation: 'pending',
    vm: {index: slot, slot: slot, cpus: 2, memory: 2048, disk: '20G'},
    added: {at: '2026-12-14T00:00:00Z', by: {kind: 'supervisor'}}
})

describe('k3s', (): void => {

    it('configures a server and its agents', async (): Promise<void> => {
        const container: Container = new Container()
        const spec: ClusterSpec = await container.build(ClusterSpec, {netPrefix: '10.99.7', netDomain: 'lab.example', podRange: '10.50.0.0/16'})
        const tokens = {server: 'the server token', agent: 'the agent token'}
        const label: string = 'node-label:\n  - "svccontroller.k3s.cattle.io/enablelb=true"\n'
        assert.strictEqual(k3sConfiguration(spec, node('node1', 1), undefined, tokens), `node-ip: "10.99.7.11"
${label}token: "the server token"
agent-token: "the agent token"
cluster-init: true
cluster-cidr: "10.50.0.0/16"
service-cidr: "10.43.0.0/16"
tls-san:
  - "node1.lab.example"
write-kubeconfig-mode: "0600"
disable:
  - "traefik"
`)
        //The token of the server opens everything: no agent gets it
        assert.strictEqual(k3sConfiguration(spec, node('node7', 5), '10.99.7.11', tokens), `node-ip: "10.99.7.15"
${label}token: "the agent token"
server: "https://10.99.7.11:6443"
`)
        //Another server joins the etcd of the first, wherever that is, and makes none of its own
        const second: string = k3sConfiguration(spec, {...node('node7', 5), role: 'server'}, '100.64.0.9', tokens)
        assert.match(second, /^server: "https:\/\/100\.64\.0\.9:6443"$/m)
        assert.match(second, /^token: "the server token"$/m)
        assert.doesNotMatch(second, /cluster-init/)
        await container.destroy()
    })

    it('reads the version installed', (): void => {
        assert.strictEqual(installedVersion('k3s version v1.37.3+k3s1 (77c47460)\ngo version go1.25.4\n'), 'v1.37.3+k3s1')
        assert.strictEqual(installedVersion(''), undefined)
    })

    it('counts a node as ready only once it has renewed its lease since the start', (): void => {
        const since: Date = new Date('2026-12-13T10:00:00Z')
        const ready = (status: string): KubeObject => ({kind: 'Node', metadata: {name: 'node1'}, status: {conditions: [{type: 'DiskPressure', status: 'False'}, {type: 'Ready', status: status}]}})
        const lease = (time: string): KubeObject[] => [{kind: 'Lease', metadata: {name: 'node1'}, spec: {renewTime: time}}]
        assert.strictEqual(isReadySince(ready('True'), lease('2026-12-13T10:00:05.000000Z'), since), true)
        //What the database says from before the start
        assert.strictEqual(isReadySince(ready('True'), lease('2026-12-13T09:59:00.000000Z'), since), false)
        assert.strictEqual(isReadySince(ready('True'), [], since), false)
        assert.strictEqual(isReadySince(ready('Unknown'), lease('2026-12-13T10:00:05.000000Z'), since), false)
        //One that has just registered has no lease yet
        const registered = (time: string): KubeObject => ({...ready('True'), metadata: {name: 'node1', creationTimestamp: time}})
        assert.strictEqual(isReadySince(registered('2026-12-13T10:01:00Z'), [], since), true)
        assert.strictEqual(isReadySince(registered('2026-12-12T10:01:00Z'), lease('2026-12-13T09:59:00.000000Z'), since), false)
        //A machine that is not ours
        assert.strictEqual(isReadySince(ready('True'), [], undefined), true)
    })

    it('reads the size of a download from the last answer of the server', (): void => {
        assert.strictEqual(sizeFromHeaders('HTTP/2 302\r\ncontent-length: 0\r\nlocation: https://x\r\n\r\nHTTP/2 200\r\nContent-Length: 1234\r\n\r\n'), 1234)
        //A download that goes on: the size of the rest, and of the whole
        assert.strictEqual(sizeFromHeaders('HTTP/1.1 206 Partial Content\r\nContent-Length: 34\r\nContent-Range: bytes 1200-1233/1234\r\n\r\n'), 1234)
        assert.strictEqual(sizeFromHeaders('HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n'), undefined)
        assert.strictEqual(sizeFromHeaders(''), undefined)
    })
})

describe('K3sReleases', (): void => {
    const VERSION: string = 'v1.37.3+k3s1'
    const INSTALLER: string = '#!/bin/sh\n# INSTALL_K3S_SKIP_DOWNLOAD\n'
    const files: Record<string, string> = {'k3s-arm64': 'the binary', 'k3s-airgap-images-arm64.tar.zst': 'the images'}
    const requests: string[] = []
    const ranges: number[] = []
    let online: boolean = true
    let damaged: boolean = false
    const server: Server = createServer((request, response): void => {
        const name: string = path.basename(request.url!)
        requests.push(request.url!)
        if (!online) return void response.writeHead(403).end()
        if (name === 'sha256sum-arm64.txt') return void response.end(Object.entries(files).map(([file, content]): string => `${sha256(content)}  ${file}\n`).join(''))
        if (name === 'install.sh') return void response.end(INSTALLER)
        if (files[name]) {
            const content: string = damaged ? 'damaged' : files[name]
            const from: number = Number(request.headers.range?.match(/^bytes=(\d+)-$/)?.[1] ?? 0)
            if (!from) return void response.end(content)
            ranges.push(from)
            if (from >= content.length) return void response.writeHead(416).end()
            return void response.writeHead(206, {'Content-Range': `bytes ${from}-${content.length - 1}/${content.length}`}).end(content.slice(from))
        }
        response.writeHead(404).end()
    })
    let storage: string
    let container: Container
    let releases: K3sReleases
    const signal: AbortSignal = new AbortController().signal

    before((): Promise<void> => new Promise((resolve: () => void): unknown => server.listen(0, '127.0.0.1', resolve)))

    after((): unknown => server.close())

    beforeEach(async (context): Promise<void> => {
        storage = mkdtempSync(path.join(tmpdir(), 'k3n-'))
        //The installer comes from another place: it is there already
        mkdirSync(`${storage}/k3s/${VERSION}`, {recursive: true})
        writeFileSync(`${storage}/k3s/${VERSION}/install.sh`, INSTALLER)
        requests.length = 0
        ranges.length = 0
        online = true
        damaged = false
        container = new Container()
        await container.registerNamed('log', Logger, {level: 'silent'})
        await container.registerNamed('registry', FakeRegistry)
        await container.registerNamed('spec', ClusterSpec, {storage: storage, k3sDownloadUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/releases`, k3sInstallerUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/install.sh`})
        releases = await container.set(K3sReleases)
        ;(context as { after(fn: () => unknown): void }).after(async (): Promise<void> => {
            await container.destroy()
            rmSync(storage, {recursive: true})
        })
    })

    it('downloads a release once, however many nodes ask for it, then does without the internet', async (): Promise<void> => {
        const [release]: K3sRelease[] = await Promise.all([1, 2, 3].map((): Promise<K3sRelease> => releases.ensure(VERSION, 'aarch64', signal)))
        assert.deepStrictEqual(requests, ['sha256sum-arm64.txt', 'k3s-arm64', 'k3s-airgap-images-arm64.tar.zst'].map((name: string): string => `/releases/v1.37.3%2Bk3s1/${name}`))
        assert.strictEqual(readFileSync(release.binary.file, 'utf8'), 'the binary')
        assert.strictEqual(release.images.checksum, sha256('the images'))
        assert.strictEqual(release.installer.checksum, sha256(INSTALLER))
        online = false
        assert.deepStrictEqual(await releases.ensure(VERSION, 'aarch64', signal), release)
    })

    it('refuses a file that does not have the checksum published, and gets it again the next time', async (): Promise<void> => {
        damaged = true
        await assert.rejects(releases.ensure(VERSION, 'aarch64', signal), /checksum/)
        assert.ok(!existsSync(`${storage}/k3s/${VERSION}/k3s-arm64`))
        damaged = false
        assert.strictEqual(readFileSync((await releases.ensure(VERSION, 'aarch64', signal)).binary.file, 'utf8'), 'the binary')
    })

    it('goes on with a download that was interrupted', async (): Promise<void> => {
        const partial: string = `${storage}/k3s/${VERSION}/k3s-arm64.part`
        writeFileSync(partial, 'the bi')
        assert.strictEqual(readFileSync((await releases.ensure(VERSION, 'aarch64', signal)).binary.file, 'utf8'), 'the binary')
        assert.deepStrictEqual(ranges, [6])
        assert.ok(!existsSync(partial))
    })

    it('starts again when what was downloaded belongs to something else', async (): Promise<void> => {
        //Shorter than the file: the result has the wrong checksum. Longer: the server refuses the range
        for (const content of ['wrong', 'wrong and much longer']) {
            rmSync(`${storage}/k3s/${VERSION}/k3s-arm64`, {force: true})
            writeFileSync(`${storage}/k3s/${VERSION}/k3s-arm64.part`, content)
            assert.strictEqual(readFileSync((await releases.ensure(VERSION, 'aarch64', signal)).binary.file, 'utf8'), 'the binary')
        }
    })

    it('downloads again the checksums and the installer that a power cut left empty', async (): Promise<void> => {
        const release: K3sRelease = await releases.ensure(VERSION, 'aarch64', signal)
        for (const name of ['install.sh', 'sha256sum-arm64.txt']) writeFileSync(`${storage}/k3s/${VERSION}/${name}`, '')
        requests.length = 0
        assert.deepStrictEqual(await releases.ensure(VERSION, 'aarch64', signal), release)
        assert.deepStrictEqual(requests.map((url: string): string => path.basename(url)), ['sha256sum-arm64.txt', 'install.sh'])
    })

    it('gives a node added to a cluster the version of the cluster, whatever is asked for', async (): Promise<void> => {
        const {server: first} = await container.get<FakeRegistry>('registry')
        mkdirSync(`${storage}/cluster`)
        assert.strictEqual(await releases.version(), VERSION)
        await releases.recordVersion('v1.36.1+k3s1')
        //Until the server is installed, another version may still be asked for
        assert.strictEqual(await releases.version(), VERSION)
        first.installation = 'complete'
        assert.strictEqual(await releases.version(), 'v1.36.1+k3s1')
    })

    it('goes on for the others when one who waits for a release gives up', async (): Promise<void> => {
        const abort: AbortController = new AbortController()
        const given: Promise<K3sRelease> = releases.ensure(VERSION, 'aarch64', abort.signal)
        const waited: Promise<K3sRelease> = releases.ensure(VERSION, 'aarch64', signal)
        abort.abort()
        await assert.rejects(given, {name: 'AbortError'})
        assert.strictEqual((await waited).version, VERSION)
        assert.deepStrictEqual([releases.has(VERSION, 'aarch64'), releases.has(VERSION, 'x86_64'), releases.has('v1.0.0+k3s1', 'aarch64')], [true, false, false])
    })

    it('knows where each source has a release, and what is missing at the mirror for China', (): void => {
        assert.deepStrictEqual(releasePlace({from: 'mirror'}, VERSION), {url: 'https://rancher-mirror.rancher.cn/k3s/v1.37.3-k3s1', archive: 'gz', installers: ['https://rancher-mirror.rancher.cn/k3s/k3s-install.sh']})
        const original: string = 'https://raw.githubusercontent.com/k3s-io/k3s/v1.37.3%2Bk3s1/install.sh'
        assert.deepStrictEqual(releasePlace({from: 'github'}, VERSION), {url: 'https://github.com/k3s-io/k3s/releases/download/v1.37.3%2Bk3s1', archive: 'zst', installers: [original]})
        assert.deepStrictEqual(releasePlace({from: 'custom', url: 'http://nas.lan/k3s/'}, VERSION), {url: 'http://nas.lan/k3s/v1.37.3%2Bk3s1', archive: 'zst', installers: ['http://nas.lan/k3s/v1.37.3%2Bk3s1/install.sh', original]})
    })

    it('takes no address that is more than one', (): void => {
        assert.deepStrictEqual(['https://mirror.example.org/https://github.com/k3s-io/k3s/releases/download', 'http://10.0.0.5:8081/k3s', '-o/etc/passwd', 'file:///etc', 'https://me:secret@host/k3s', 'https://host/{a,b}', 'https://host/k3s x'].map((url: string): boolean => SOURCE_URL.test(url)), [true, true, false, false, false, false, false])
    })

    it('downloads from the source that was chosen, and does without it for what is there', async (): Promise<void> => {
        const environment: K3sSource = await releases.source()
        assert.deepStrictEqual(environment, {from: 'custom', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/releases`})
        const own: K3sSource = {from: 'custom', url: environment.from === 'custom' ? environment.url.replace('/releases', '/own') : ''}
        await releases.setSource(own)
        assert.deepStrictEqual(await releases.source(), own)
        const release: K3sRelease = await releases.ensure(VERSION, 'aarch64', signal)
        assert.ok(requests.length === 3 && requests.every((url: string): boolean => url.startsWith('/own/v1.37.3%2Bk3s1/')), requests.join(' '))
        //The mirror is not asked: the other archive is as good as its own
        requests.length = 0
        await releases.setSource({from: 'mirror'})
        writeFileSync(`${storage}/k3s/${VERSION}/sha256sum-arm64.txt`, `${readFileSync(`${storage}/k3s/${VERSION}/sha256sum-arm64.txt`, 'utf8')}${sha256('the same in gz')}  k3s-airgap-images-arm64.tar.gz\n`)
        assert.deepStrictEqual(await releases.ensure(VERSION, 'aarch64', signal), release)
        assert.ok(releases.has(VERSION, 'aarch64'))
        //And the other way round
        rmSync(release.images.file)
        writeFileSync(`${storage}/k3s/${VERSION}/k3s-airgap-images-arm64.tar.gz`, 'the same in gz')
        await releases.setSource(own)
        assert.ok((await releases.ensure(VERSION, 'aarch64', signal)).images.file.endsWith('.tar.gz'))
        assert.deepStrictEqual([requests, releases.has(VERSION, 'aarch64')], [[], true])
        writeFileSync(`${storage}/k3s/source.json`, '{"from":"custom","url":"-o/etc/passwd"}')
        assert.deepStrictEqual(await releases.source(), environment)
    })

    it('says at once that a release does not exist', async (): Promise<void> => {
        online = false
        await assert.rejects(releases.ensure(VERSION, 'aarch64', signal), {errno: 'E_SETUP', message: /sha256sum-arm64\.txt cannot be downloaded: curl: \(22\) .*403$/})
    })

    it('replaces a file that was damaged in the storage', async (): Promise<void> => {
        const {binary} = await releases.ensure(VERSION, 'aarch64', signal)
        writeFileSync(binary.file, 'damaged')
        await releases.ensure(VERSION, 'aarch64', signal)
        assert.strictEqual(readFileSync(binary.file, 'utf8'), 'the binary')
    })
})
