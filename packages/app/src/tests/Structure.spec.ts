import {describe, it} from 'node:test'
import assert from 'node:assert'
import {execFileSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import type {Finding, MachineOrder, StructureChange} from 'shared'
import {conflictsOf, type Member, outcomeOf, stagesOf} from 'shared/structure'
import {assessAll, type HostFacts} from '../lib/capacity.js'
import {manifestOf, writeManifest} from '../lib/external.js'
import {forgetJoin, leaveRole} from '../lib/k3s.js'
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
})
