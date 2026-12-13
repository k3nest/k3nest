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
import {ClusterSpec} from '../components/ClusterSpec.js'
import {type K3sRelease, K3sReleases} from '../components/K3sReleases.js'
import {installedVersion, k3sConfiguration, readyNodes} from '../lib/k3s.js'
import type {MachinePlan} from '../lib/machine.js'

const sha256 = (content: string): string => createHash('sha256').update(content).digest('hex')

class FakeNodes extends Component {
    public serverInstalled: boolean = false

    public isIncomplete(): boolean {
        return !this.serverInstalled
    }
}

class FakeHost extends Component {
    public readonly plan: MachinePlan = {architecture: 'aarch64', kvm: false, vhostNet: false}
}

describe('k3s', (): void => {

    it('configures a server and its agents', async (): Promise<void> => {
        const container: Container = new Container()
        const spec: ClusterSpec = await container.build(ClusterSpec, {netPrefix: '10.99.7', netDomain: 'lab.example'})
        assert.strictEqual(k3sConfiguration(spec, 1, 'secret'), 'token: "secret"\nnode-ip: "10.99.7.11"\ntls-san:\n  - "node1.lab.example"\nwrite-kubeconfig-mode: "0600"\n')
        assert.strictEqual(k3sConfiguration(spec, 2, 'secret'), 'token: "secret"\nnode-ip: "10.99.7.12"\nserver: "https://10.99.7.11:6443"\n')
        await container.destroy()
    })

    it('reads the version installed', (): void => {
        assert.strictEqual(installedVersion('k3s version v1.37.3+k3s1 (77c47460)\ngo version go1.25.4\n'), 'v1.37.3+k3s1')
        assert.strictEqual(installedVersion(''), undefined)
    })

    it('counts a node as ready only once it has renewed its lease since the start', (): void => {
        const node = (name: string, ready: string): object => ({kind: 'Node', metadata: {name: name}, status: {conditions: [{type: 'DiskPressure', status: 'False'}, {type: 'Ready', status: ready}]}})
        const lease = (name: string, time: string): object => ({kind: 'Lease', metadata: {name: name}, spec: {renewTime: time}})
        const list: string = JSON.stringify({
            items: [
                node('node3', 'True'), node('node1', 'True'), node('node2', 'True'), node('node4', 'Unknown'), node('node5', 'True'),
                lease('node1', '2026-12-13T10:00:05.000000Z'), lease('node2', '2026-12-13T09:59:00.000000Z'),
                lease('node3', '2026-12-13T10:00:01.000000Z'), lease('node4', '2026-12-13T10:00:05.000000Z')
            ]
        })
        assert.deepStrictEqual(readyNodes(list, new Date('2026-12-13T10:00:00Z')), ['node1', 'node3'])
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
        await container.registerNamed('host', FakeHost)
        await container.registerNamed('nodes', FakeNodes)
        await container.registerNamed('spec', ClusterSpec, {storage: storage, k3sDownloadUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/releases`, k3sInstallerUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/install.sh`})
        releases = await container.set(K3sReleases)
        ;(context as { after(fn: () => unknown): void }).after(async (): Promise<void> => {
            await container.destroy()
            rmSync(storage, {recursive: true})
        })
    })

    it('downloads a release once, however many nodes ask for it, then does without the internet', async (): Promise<void> => {
        const [release]: K3sRelease[] = await Promise.all([1, 2, 3].map((): Promise<K3sRelease> => releases.ensure(VERSION, signal)))
        assert.deepStrictEqual(requests, ['sha256sum-arm64.txt', 'k3s-arm64', 'k3s-airgap-images-arm64.tar.zst'].map((name: string): string => `/releases/v1.37.3%2Bk3s1/${name}`))
        assert.strictEqual(readFileSync(release.binary.file, 'utf8'), 'the binary')
        assert.strictEqual(release.images.checksum, sha256('the images'))
        assert.strictEqual(release.installer.checksum, sha256(INSTALLER))
        online = false
        assert.deepStrictEqual(await releases.ensure(VERSION, signal), release)
    })

    it('refuses a file that does not have the checksum published, and gets it again the next time', async (): Promise<void> => {
        damaged = true
        await assert.rejects(releases.ensure(VERSION, signal), /checksum/)
        assert.ok(!existsSync(`${storage}/k3s/${VERSION}/k3s-arm64`))
        damaged = false
        assert.strictEqual(readFileSync((await releases.ensure(VERSION, signal)).binary.file, 'utf8'), 'the binary')
    })

    it('goes on with a download that was interrupted', async (): Promise<void> => {
        const partial: string = `${storage}/k3s/${VERSION}/k3s-arm64.part`
        writeFileSync(partial, 'the bi')
        assert.strictEqual(readFileSync((await releases.ensure(VERSION, signal)).binary.file, 'utf8'), 'the binary')
        assert.deepStrictEqual(ranges, [6])
        assert.ok(!existsSync(partial))
    })

    it('starts again when what was downloaded belongs to something else', async (): Promise<void> => {
        //Shorter than the file: the result has the wrong checksum. Longer: the server refuses the range
        for (const content of ['wrong', 'wrong and much longer']) {
            rmSync(`${storage}/k3s/${VERSION}/k3s-arm64`, {force: true})
            writeFileSync(`${storage}/k3s/${VERSION}/k3s-arm64.part`, content)
            assert.strictEqual(readFileSync((await releases.ensure(VERSION, signal)).binary.file, 'utf8'), 'the binary')
        }
    })

    it('downloads again the checksums and the installer that a power cut left empty', async (): Promise<void> => {
        const release: K3sRelease = await releases.ensure(VERSION, signal)
        for (const name of ['install.sh', 'sha256sum-arm64.txt']) writeFileSync(`${storage}/k3s/${VERSION}/${name}`, '')
        requests.length = 0
        assert.deepStrictEqual(await releases.ensure(VERSION, signal), release)
        assert.deepStrictEqual(requests.map((url: string): string => path.basename(url)), ['sha256sum-arm64.txt', 'install.sh'])
    })

    it('gives a node added to a cluster the version of the cluster, whatever is asked for', async (): Promise<void> => {
        const nodes: FakeNodes = await container.get<FakeNodes>('nodes')
        mkdirSync(`${storage}/cluster`)
        assert.strictEqual(await releases.version(), VERSION)
        await releases.recordVersion('v1.36.1+k3s1')
        //Until the server is installed, another version may still be asked for
        assert.strictEqual(await releases.version(), VERSION)
        nodes.serverInstalled = true
        assert.strictEqual(await releases.version(), 'v1.36.1+k3s1')
    })

    it('says at once that a release does not exist', async (): Promise<void> => {
        online = false
        await assert.rejects(releases.ensure(VERSION, signal), {errno: 'E_SETUP', message: /sha256sum-arm64\.txt cannot be downloaded: curl: \(22\) .*403$/})
    })

    it('replaces a file that was damaged in the storage', async (): Promise<void> => {
        const {binary} = await releases.ensure(VERSION, signal)
        writeFileSync(binary.file, 'damaged')
        await releases.ensure(VERSION, signal)
        assert.strictEqual(readFileSync(binary.file, 'utf8'), 'the binary')
    })
})
