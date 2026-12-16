import {afterEach, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {Component, Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {spawnSync} from 'node:child_process'
import {mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {Readable} from 'node:stream'
import {text} from 'node:stream/consumers'
import type {Finding, Operation} from 'shared'
import type {HeadscaleOrder, TailnetSettings} from 'shared/tailnet'
import {ClusterSpec} from '../components/ClusterSpec.js'
import {HeadscaleHost} from '../components/HeadscaleHost.js'
import {Operations} from '../components/Operations.js'
import {factsOf} from '../lib/external.js'
import {freeNetwork} from '../lib/ranges.js'
import {headscaleConfiguration, hostCheckScript, hostFindings, installScript} from '../lib/headscaleHost.js'

const signal: AbortSignal = new AbortController().signal

const ORDER: HeadscaleOrder = {host: '203.0.113.9', port: 22, hostKey: 'A'.repeat(60), name: 'k3nest', user: 'root', password: 'secret-of-the-host'}

const GOOD: string[] = ['os=debian', 'os_version=12', 'os_name=Debian 12', 'arch=aarch64', 'init=systemd', 'container=none', 'disk=20000000', 'machine_id=mmmm', 'uid=0', 'listen=tcp 0.0.0.0:22', 'end=1']

describe('headscale on a host', {timeout: 30000}, (): void => {
    let directory: string
    const containers: Container[] = []

    const codes = (lines: string[], level: Finding['level'] = 'blocker'): string[] => hostFindings(factsOf(lines.join('\n')), new Map([['nnnn', 'cloud']])).filter((finding: Finding): boolean => finding.level === level).map(({code}: Finding): string => code)

    beforeEach((): void => {
        directory = mkdtempSync(path.join(tmpdir(), 'k3n-'))
        mkdirSync(`${directory}/files/aarch64`, {recursive: true})
        writeFileSync(`${directory}/files/aarch64/headscale`, 'the program')
    })

    afterEach(async (): Promise<void> => {
        for (const container of containers.splice(0)) await container.destroy()
        rmSync(directory, {recursive: true})
    })

    it('goes on a host of its own only: no node, and nothing of somebody else there', (): void => {
        assert.deepStrictEqual(codes(GOOD), [])
        assert.deepStrictEqual(codes([...GOOD, 'machine_id=nnnn'].filter((line: string): boolean => line !== 'machine_id=mmmm')), ['HOST_IS_NODE'])
        assert.deepStrictEqual(codes(['program=k3s', ...GOOD]), ['HOST_FOREIGN'])
        assert.deepStrictEqual(codes(['program=headscale', 'path=/etc/headscale', 'listen=tcp *:443', ...GOOD]), ['HOST_FOREIGN', 'HOST_PORTS'])
        //What was not finished here may be done again
        assert.deepStrictEqual(codes(['unfinished=yes', 'program=headscale', 'unit=headscale', 'path=/etc/headscale', 'listen=tcp *:443', ...GOOD]), [])
        assert.deepStrictEqual(codes(GOOD.filter((line: string): boolean => line !== 'end=1')), ['MACHINE_UNREAD'])
        assert.match(hostCheckScript(), /k3nest-unfinished \] && echo "unfinished=yes"\necho end=1\n$/)
    })

    it('makes a script that a shell reads, with the files as they are', (): void => {
        const configuration: string = headscaleConfiguration('203.0.113.9', '203.0.113.9')
        const script: string = installScript('/tmp/p', 'abc', {configuration: configuration, certificate: 'CERT', key: 'KEY'}, 87600)
        assert.strictEqual(spawnSync('sh', ['-n'], {input: script}).status, 0)
        assert.ok(script.includes(configuration.trimEnd()))
        assert.match(configuration, /urls: \[\]/)
        assert.doesNotMatch(configuration, /tailscale\.com/)
    })

    it('is copied, installed and joined, and the password is written down nowhere', async (): Promise<void> => {
        const scripts: string[] = []
        const settings: TailnetSettings[] = []
        let away: boolean = true
        const container: Container = new Container()
        containers.push(container)
        await container.registerNamed('log', Logger, {level: 'silent'})
        await container.registerNamed('spec', ClusterSpec, {storage: directory, runDirectory: directory})
        await container.registerNamed('secrets', class extends Component {
            public redact = (said: string): string => said
        })
        await container.registerNamed('registry', class extends Component {
            public readonly externals: object[] = []
        })
        await container.registerNamed('nodeAccess', class extends Component {
            public visit = async (): Promise<object> => ({
                run: async (command: string, {input}: { input?: string | Readable } = {}): Promise<string> => {
                    const given: string = typeof input === 'string' ? input : input ? await text(input) : ''
                    scripts.push(`${command}\n${given}`)
                    return given.includes('echo end=1') ? GOOD.join('\n') : given.includes('apikeys create') ? 'key=hskey-api-0123456789abcdef\n' : ''
                },
                close: (): void => undefined
            })
        })
        await container.registerNamed('tailnet', class extends Component {
            public readonly settings: undefined

            public view = (): object => ({routing: true})

            public set = async (given: TailnetSettings): Promise<void> => {
                settings.push(given)
                if (away) throw new Error('no answer in 15 seconds')
            }

            public joined = async (): Promise<void> => undefined
        })
        await container.registerNamed('operations', Operations, {progressInterval: 1})
        const operations: Operations = await container.get('operations')
        await operations.load()
        const host: HeadscaleHost = await container.set(HeadscaleHost, {files: `${directory}/files`}) as HeadscaleHost
        const {hash} = await host.plan(ORDER, signal)
        await assert.rejects(host.order(ORDER, {by: {kind: 'user', name: 'ada'}, plan: 'another'}, signal), {errno: 'E_PLAN_CHANGED'})
        const {id} = await host.order(ORDER, {by: {kind: 'user', name: 'ada'}, plan: hash}, signal)
        //The port is closed on the way: it waits, and goes on once that is put right
        const failed: Operation = await operations.settled(id)
        assert.deepStrictEqual([failed.state, failed.error?.code, failed.choices], ['failed', 'E_HEADSCALE_AWAY', ['retry', 'restore']])
        away = false
        await operations.decide(id, 'retry')
        assert.strictEqual((await operations.settled(id)).state, 'succeeded')
        assert.deepStrictEqual([settings.length, settings[1].url, settings[1].name], [2, 'https://203.0.113.9', 'k3nest'])
        assert.match(settings[1].authority!, /^-----BEGIN CERTIFICATE-----/)
        assert.ok(scripts.some((script: string): boolean => script.includes('the program')))
        assert.ok(scripts.at(-1)!.includes('rm -f /etc/headscale/k3nest-unfinished'))
        for (const name of readdirSync(`${directory}/operations`)) assert.doesNotMatch(readFileSync(`${directory}/operations/${name}`, 'utf8'), /secret-of-the-host|hskey-api|PRIVATE KEY/)
    })

    it('gives a new cluster ranges that nobody in the network has', (): void => {
        const own = {prefix: '10.89.0', pods: '10.42.0.0/16', services: '10.43.0.0/16'}
        assert.deepStrictEqual(freeNetwork(own, []), own)
        const second = {prefix: '10.90.0', pods: '10.44.0.0/16', services: '10.45.0.0/16'}
        //The other one has no node yet: which pods it will have is not seen
        assert.deepStrictEqual(freeNetwork(own, ['10.89.0.0/24']), second)
        assert.deepStrictEqual(freeNetwork(own, ['10.89.0.0/24', '10.42.3.0/24']), second)
        assert.deepStrictEqual(freeNetwork(own, ['10.89.0.0/24', '10.90.0.0/24', '10.42.0.0/24']), {prefix: '10.91.0', pods: '10.46.0.0/16', services: '10.47.0.0/16'})
        const chosen = {prefix: '192.168.77', pods: '10.200.0.0/16', services: '10.201.0.0/16'}
        assert.deepStrictEqual(freeNetwork(chosen, ['10.89.0.0/24']), chosen)
    })
})
