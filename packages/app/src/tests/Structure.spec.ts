import {describe, it} from 'node:test'
import assert from 'node:assert'
import {execFile, execFileSync, spawnSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {createServer} from 'node:http'
import type {AddressInfo} from 'node:net'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {promisify} from 'node:util'
import type {Finding, MachineOrder, StructureChange} from 'shared'
import {conflictsOf, type Member, outcomeOf, stagesOf} from 'shared/structure'
import {assessAll, type HostFacts} from '../lib/capacity.js'
import {manifestOf, writeManifest} from '../lib/external.js'
import {ETCD_STATE, etcdState, forgetJoin, leaveRole, resetEtcd} from '../lib/k3s.js'
import {asRoot} from '../lib/nodes.js'

const NODES: Member[] = [{name: 'a', role: 'server'}, {name: 'b', role: 'agent'}, {name: 'c', role: 'agent'}]

const machine = (name: string, role: 'server' | 'agent'): MachineOrder => ({name: name, role: role, host: '203.0.113.4', port: 22, hostKey: 'AAAA', user: 'root'})

const codes = (changes: StructureChange[], nodes: Member[] = NODES): string[] => conflictsOf(changes, nodes).map(({code}: Finding): string => code)

describe('The structure of a cluster', (): void => {
    it('brings what is new first, and takes a server away last', (): void => {
        const changes: StructureChange[] = [
            {do: 'remove', node: 'a'}, {do: 'remove', node: 'b'}, {do: 'resize', node: 'c', cpus: 2, memory: 2048, disk: '20G'},
            {do: 'add', role: 'agent', count: 2}, {do: 'join', machine: machine('cloud', 'server')}, {do: 'add', role: 'server', count: 1}
        ]
        assert.deepStrictEqual(stagesOf(changes, NODES), [[4, 5], [3], [2], [1], [0]])
        assert.deepStrictEqual(stagesOf([{do: 'role', node: 'a', role: 'agent'}, {do: 'role', node: 'b', role: 'server'}], NODES), [[1], [0]])
    })

    it('knows what is left at the end', (): void => {
        assert.deepStrictEqual(outcomeOf([], NODES), {servers: 1, nodes: 3})
        assert.deepStrictEqual(outcomeOf([{do: 'remove', node: 'a'}, {do: 'role', node: 'b', role: 'server'}, {do: 'add', role: 'agent', count: 3}], NODES), {servers: 1, nodes: 5})
        assert.deepStrictEqual(outcomeOf([{do: 'add', role: 'server', count: 3}, {do: 'join', machine: machine('d', 'agent')}], []), {servers: 3, nodes: 4})
    })

    it('refuses nodes without a server, and two changes of one node', (): void => {
        assert.deepStrictEqual(codes([{do: 'remove', node: 'a'}]), ['NO_SERVER_LEFT'])
        assert.deepStrictEqual(codes([{do: 'add', role: 'agent', count: 1}], []), ['NO_SERVER_LEFT'])
        assert.deepStrictEqual(codes([{do: 'role', node: 'b', role: 'server'}, {do: 'remove', node: 'b'}]), ['NODE_TWICE'])
        assert.deepStrictEqual(codes([{do: 'join', machine: machine('x', 'agent')}, {do: 'join', machine: machine('x', 'agent')}]), ['NAME_TAKEN'])
        //Everything may go, and the server may be replaced
        assert.deepStrictEqual(codes(NODES.map(({name}: Member): StructureChange => ({do: 'remove', node: name}))), [])
        assert.deepStrictEqual(codes([{do: 'remove', node: 'a'}, {do: 'join', machine: machine('x', 'server')}]), [])
    })

    it('counts nodes of several sizes together', (): void => {
        const facts: HostFacts = {cpus: 8, memoryAvailable: 8192, memoryTotal: 16384, memoryPromised: 0, cpusGiven: 0, diskFree: 100 * 1024 ** 3, diskPromised: 0, kvm: true}
        const size = {cpus: 2, memory: 4096, disk: '20G'}
        const short = (sizes: typeof size[]): boolean => assessAll(facts, sizes).some(({code}: Finding): boolean => code === 'MEMORY_SHORT')
        assert.deepStrictEqual([short([size]), short([size, {...size, memory: 3584}])], [false, true])
    })

    it('deletes the database of k3s only where a server becomes an agent', (): void => {
        assert.ok(leaveRole('agent').some((line: string): boolean => line === 'rm -rf /var/lib/rancher/k3s/server /etc/rancher/k3s/k3s.yaml'))
        const up: string = leaveRole('server').join('\n')
        assert.doesNotMatch(up, /\/var\/lib/)
        assert.match(up, /disable --now k3s-agent/)
    })

    it('says in a node what it means, whatever quotes there are: the commands are run here', (): void => {
        const directory: string = mkdtempSync(path.join(tmpdir(), 'k3n-'))
        //As sshd does it: the command is a word of a shell. What is under / in a node is in the directory
        const run = (lines: string[]): string => execFileSync('sh', ['-c', asRoot(lines.map((line: string): string => line.replaceAll('/etc/', `${directory}/etc/`).replaceAll('/var/lib/', `${directory}/var/lib/`).replace('sed -i ', process.platform === 'darwin' ? "sed -i '' " : 'sed -i '))).replace(/^sudo /, '')], {encoding: 'utf8'})
        try {
            execFileSync('mkdir', ['-p', `${directory}/etc/rancher/k3s`, `${directory}/var/lib/k3nest`])
            writeFileSync(`${directory}/etc/rancher/k3s/config.yaml`, 'token: "t"\nserver: "https://10.89.0.11:6443"\ntls-san:\n  - "a"\n')
            run(forgetJoin())
            assert.strictEqual(readFileSync(`${directory}/etc/rancher/k3s/config.yaml`, 'utf8'), 'token: "t"\ntls-san:\n  - "a"\n')
            for (const role of ['server', 'agent'] as const) {
                run([writeManifest(role)])
                assert.deepStrictEqual(JSON.parse(readFileSync(`${directory}/var/lib/k3nest/manifest.json`, 'utf8').replaceAll(`${directory}/`, '/')), manifestOf(role))
            }
            assert.strictEqual(run([`echo "it's"`, "printf '%s' 'a b'"]), "it's\na b")
        } finally {
            rmSync(directory, {recursive: true})
        }
    })

    it('resets etcd with k3s off, forgets what stands in the way, and starts k3s whatever comes of it', (): void => {
        const directory: string = mkdtempSync(path.join(tmpdir(), 'k3n-'))
        const run = (works: boolean): { calls: string[], error?: string } => {
            const log: string = `${directory}/calls`
            writeFileSync(log, '')
            //The programs of the node write down how they were called
            for (const [name, code] of [['systemctl', 0], ['systemd-run', works ? 0 : 1], ['rm', 0], ['sed', 0]] as const) {
                writeFileSync(`${directory}/${name}`, `#!/bin/sh\necho "${name} $*" >> ${log}\nexit ${code}\n`, {mode: 0o755})
            }
            writeFileSync(`${directory}/journalctl`, '#!/bin/sh\necho "the database is damaged"\n', {mode: 0o755})
            const {status, stderr} = spawnSync('sh', ['-c', asRoot(resetEtcd()).replace(/^sudo /, '')], {encoding: 'utf8', env: {PATH: `${directory}:${process.env.PATH}`}})
            return {calls: readFileSync(log, 'utf8').trim().split('\n'), ...status ? {error: stderr.trim()} : {}}
        }
        try {
            const {calls, error} = run(true)
            assert.strictEqual(error, undefined)
            const at = (part: string): number => calls.findIndex((call: string): boolean => call.includes(part))
            const order: number[] = ['stop k3s', "sed -i /^server: /d", 'reset-flag', 'k3s server --cluster-reset', 'start --no-block k3s'].map(at)
            assert.ok(order.every((place: number, index: number): boolean => place >= 0 && (!index || place > order[index - 1])), calls.join('\n'))
            const failed = run(false)
            assert.strictEqual(failed.error, 'the database is damaged')
            assert.ok(failed.calls.at(-1)?.includes('start --no-block k3s'), 'it is there when the others come back after all')
        } finally {
            rmSync(directory, {recursive: true})
        }
    })

    it('reads from etcd itself whether it has a majority', async (): Promise<void> => {
        const metrics: string = '# TYPE etcd_server_has_leader gauge\netcd_server_has_leader 0\netcd_server_id{server_id="ac49"} 1\n# TYPE etcd_server_is_learner gauge\netcd_server_is_learner 1\n'
        const server = createServer((request, response): void => void response.end(request.url === '/metrics' ? metrics : 'no'))
        await new Promise<void>((resolve: () => void): void => void server.listen(0, '127.0.0.1', resolve))
        const {port} = server.address() as AddressInfo
        const ask = async (at: number): Promise<object> => etcdState((await promisify(execFile)('sh', ['-c', asRoot([ETCD_STATE.replace('/2381', `/${at}`)]).replace(/^sudo /, '')])).stdout)
        assert.deepStrictEqual(await ask(port), {leader: false, learner: true})
        await new Promise((resolve): unknown => server.close(resolve))
        assert.deepStrictEqual(await ask(port), {}, 'nothing listens')
        assert.deepStrictEqual(etcdState('etcd_server_has_leader 1\netcd_server_is_learner 0\n'), {leader: true, learner: false})
    })
})
