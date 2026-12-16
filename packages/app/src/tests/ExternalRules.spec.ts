import {describe, it} from 'node:test'
import assert from 'node:assert'
import path from 'node:path'
import {tmpdir} from 'node:os'
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs'
import {execFileSync} from 'node:child_process'
import {spawnSync} from 'node:child_process'
import type {Finding} from 'shared'
import {podTest, podTestJobs} from '../components/ExternalMachines.js'
import {accountScript, type CheckContext, checkScript, externalConfiguration, factsOf, fingerprintOf, joinCommand, keyAlgorithmOf, machineFindings, overlaps, rootPrefix, tokenIdOf} from '../lib/external.js'
import type {ExternalNode} from '../lib/nodes.js'
import {planRemoval} from '../lib/plan.js'

const CONTEXT: CheckContext = {
    role: 'agent',
    ranges: [{range: '10.89.0.0/24', what: 'bridge'}, {range: '10.42.0.0/16', what: 'pods'}, {range: '10.43.0.0/16', what: 'services'}, {range: '100.64.0.0/10', what: 'tailnet'}],
    now: 1_800_000_000,
    machines: new Map([['aaaa', 'lan-box']])
}

/**
 * What the check prints on an Ubuntu machine that is fit
 */
const FIT: string = [
    'os=ubuntu', 'os_like=debian', 'os_version=24.04', 'os_name=Ubuntu 24.04.5 LTS', 'arch=aarch64', 'init=systemd', 'container=none',
    'cgroup=cgroup2fs', 'memory_controller=yes', 'selinux=none', 'listen=tcp 0.0.0.0:22', 'listen=tcp 127.0.0.53%lo:53', 'address=192.168.1.20/24',
    'route=192.168.1.0/24', 'time=1800000004', 'disk=31457280', 'memory=4026532', 'cpus=2', 'machine_id=bbbb', 'hostname=box', 'uid=1001',
    'sudo=password', 'account=none', 'end=1'
].join('\n')

const codes = (findings: Finding[], level?: Finding['level']): string[] => findings.filter((finding: Finding): boolean => !level || finding.level === level).map(({code}: Finding): string => code)

const LISTS: ReadonlySet<string> = new Set(['listen', 'address', 'route', 'program', 'path', 'unit', 'runtime', 'missing', 'module'])

/**
 * The fit machine with something else: a list gets one more, any other value is replaced
 */
const fit = (changes: string): Finding[] => {
    const facts = factsOf(FIT)
    for (const [key, values] of Object.entries(factsOf(changes))) facts[key] = LISTS.has(key) ? [...facts[key] ?? [], ...values] : values
    return machineFindings(facts, CONTEXT)
}

describe('A machine of somebody', (): void => {
    it('runs scripts that sh reads', (): void => {
        for (const script of [checkScript(), accountScript('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB k3nest box', 'agent')]) {
            const checked = spawnSync('sh', ['-n'], {input: script, encoding: 'utf8'})
            assert.strictEqual(checked.status, 0, checked.stderr)
        }
        assert.doesNotMatch(checkScript(), /(?<![\w-])sudo (?!-n|>)|\brm |useradd -|userdel -|systemctl (start|stop|enable)|> \//, 'the check changes nothing')
    })

    it('takes a machine that is fit, and says what it is', (): void => {
        const findings: Finding[] = fit('')
        assert.deepStrictEqual(codes(findings, 'blocker'), [])
        assert.deepStrictEqual(codes(findings, 'ok'), ['MACHINE_OS', 'MACHINE_ARCHITECTURE', 'MACHINE_SIZE'])
        assert.strictEqual(rootPrefix(factsOf(FIT)), 'sudo with password')
    })

    it('refuses what would break it or the cluster', (): void => {
        const blocked = (changes: string, code: string): void => assert.ok(codes(fit(changes), 'blocker').includes(code), `${changes} → ${code}: ${codes(fit(changes)).join(', ')}`)
        blocked('program=k3s\npath=/var/lib/rancher', 'MACHINE_FOREIGN')
        blocked('program=tailscale', 'MACHINE_FOREIGN')
        blocked('container=docker', 'MACHINE_CONTAINER')
        blocked('cgroup=tmpfs', 'MACHINE_CGROUP')
        blocked('selinux=Enforcing', 'MACHINE_SELINUX')
        blocked('arch=riscv64', 'MACHINE_ARCHITECTURE_UNKNOWN')
        blocked('init=init', 'MACHINE_NO_SYSTEMD')
        blocked('listen=tcp *:10250', 'MACHINE_PORTS')
        blocked('listen=udp 0.0.0.0:41641', 'MACHINE_PORTS')
        blocked('address=10.42.7.3/24', 'MACHINE_RANGE')
        blocked('route=100.64.0.0/10', 'MACHINE_RANGE')
        blocked('time=1800000900', 'MACHINE_TIME')
        blocked('disk=2097152', 'MACHINE_DISK')
        blocked('memory=400000', 'MACHINE_MEMORY')
        blocked('machine_id=aaaa', 'MACHINE_KNOWN')
        blocked('account=there', 'MACHINE_ACCOUNT')
        blocked('missing=visudo', 'MACHINE_PROGRAMS')
        blocked('sudo=none', 'MACHINE_NO_SUDO')
        assert.deepStrictEqual(codes(machineFindings(factsOf('os=ubuntu'), CONTEXT)), ['MACHINE_UNREAD'], 'a check that did not end')
    })

    it('warns of what it takes over, and of what it leaves alone', (): void => {
        assert.ok(codes(fit('runtime=docker'), 'warning').includes('MACHINE_RUNTIME'))
        assert.ok(codes(fit('listen=tcp 0.0.0.0:443'), 'warning').includes('MACHINE_WEB_PORTS'))
        for (const other of ['os=rocky\nos_version=9.4', 'os=alinux\nos_version=3', 'os=ubuntu\nos_version=20.04', 'os=debian\nos_version=11']) assert.deepStrictEqual(codes(fit(other), 'blocker'), ['MACHINE_OS_UNSUPPORTED'], other)
        assert.ok(codes(fit('time=1800000060'), 'warning').includes('MACHINE_TIME'))
        assert.deepStrictEqual(codes(fit('address=192.168.89.5/24'), 'blocker'), [], 'another range is no clash')
    })

    it('compares ranges', (): void => {
        assert.ok(overlaps('10.42.0.0/16', '10.42.7.0/24'))
        assert.ok(overlaps('10.0.0.0/8', '10.89.0.5/32'))
        assert.ok(!overlaps('10.89.1.0/24', '10.89.0.0/24'))
        assert.ok(!overlaps('nonsense', '10.0.0.0/8'))
    })

    it('makes the account with a key that may open a terminal but forward nothing, and checks sudo before it counts', (): void => {
        const script: string = accountScript('ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB k3nest box', 'agent')
        assert.match(script, /'restrict,pty ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB k3nest box'/)
        assert.match(script, /passwd -l k3nest/)
        assert.ok(script.indexOf('visudo -cf') < script.indexOf('mv /etc/sudoers.d/k3nest.part'), 'checked before it is in place')
    })

    it('joins with a token of its own, through the network', (): void => {
        const text: string = externalConfiguration({join: '10.89.0.11', lines: ['token: "K10abc::xyz123.0123456789abcdef"'], name: 'lan-box', address: '100.64.0.3', url: 'https://hs.example'})
        assert.match(text, /^server: "https:\/\/10\.89\.0\.11:6443"$/m)
        assert.match(text, /^vpn-auth: "name=tailscale,joinKey=managed-by-k3nest,controlServerURL=https:\/\/hs\.example"$/m)
        assert.match(text, /^node-ip: "100\.64\.0\.3"$/m, 'etcd would take an address nobody else reaches')
        assert.doesNotMatch(externalConfiguration({join: undefined, lines: [], name: 'a', address: '100.64.0.3', url: 'https://hs.example'}), /^server:/m, 'the first one joins nobody')
        //As soon as one node has the label of ServiceLB, all others are left out: no node gets it
        assert.doesNotMatch(text, /enablelb|agent-token/)
        assert.strictEqual(tokenIdOf('K10abc::xyz123.0123456789abcdef'), 'xyz123')
        assert.strictEqual(tokenIdOf('xyz123.0123456789abcdef'), 'xyz123')
        assert.strictEqual(tokenIdOf('nonsense'), undefined)
    })

    it('names the host key as ssh-keygen does', (): void => {
        const blob: Buffer = Buffer.concat([Buffer.from([0, 0, 0, 11]), Buffer.from('ssh-ed25519'), Buffer.from([0, 0, 0, 32]), Buffer.alloc(32, 7)])
        assert.strictEqual(keyAlgorithmOf(blob), 'ssh-ed25519')
        assert.match(fingerprintOf(blob), /^SHA256:[A-Za-z0-9+/]{43}$/)
    })

    it('tests the pods both ways through their Services, with an image that is there', (): void => {
        const pods: string = podTest('k3nest-check-box', 'docker.io/rancher/mirrored-library-busybox:1.38.0', {there: 'box', here: 'node1'})
        assert.match(pods, /name: web-there[\s\S]*nodeName: box/)
        assert.match(pods, /name: web-here[\s\S]*nodeName: node1/)
        assert.match(pods, /imagePullPolicy: IfNotPresent/)
        const jobs: string = podTestJobs('k3nest-check-box', 'busybox', {there: 'box', here: 'node1'})
        assert.match(jobs, /name: from-here[\s\S]*nodeName: node1[\s\S]*http:\/\/web-there:8080\/big/)
        assert.match(jobs, /name: from-there[\s\S]*nodeName: box[\s\S]*http:\/\/web-here:8080\/big/)
    })

    it('is removed without powering anything off, and never rebuilt', (): void => {
        const node: ExternalNode = {
            name: 'lan-box', kind: 'external', role: 'agent', architecture: 'aarch64', installation: 'complete',
            external: {host: '192.168.1.20', port: 22, machineId: 'bbbb', os: 'Ubuntu', tailnet: {address: '100.64.0.3', nodeKey: 'nodekey:x'}},
            added: {at: '2026-12-15T00:00:00Z', by: {kind: 'supervisor'}}
        }
        const kubernetes = {nodes: [{metadata: {name: 'lan-box'}, status: {conditions: [{type: 'Ready', status: 'True'}]}}], pods: [], volumes: [], budgets: []}
        const removal = planRemoval({kind: 'node.remove', node, cluster: true, kubernetes, alive: true})
        assert.deepStrictEqual(removal.steps, ['cordon', 'drain', 'leaveCluster', 'leaveTailnet', 'forget'])
        assert.ok(removal.startable)
        assert.ok(removal.findings.some(({code, level}: Finding): boolean => code === 'MACHINE_KEEPS' && level === 'note'), 'it says that the machine is left as it is')
        const volume = {metadata: {name: 'pvc-1'}, spec: {claimRef: {namespace: 'shop', name: 'data'}, nodeAffinity: {required: {nodeSelectorTerms: [{matchExpressions: [{key: 'kubernetes.io/hostname', operator: 'In', values: ['lan-box']}]}]}}}}
        assert.deepStrictEqual(codes(planRemoval({kind: 'node.remove', node, cluster: true, kubernetes: {...kubernetes, volumes: [volume]}, alive: true}).findings, 'loss'), ['VOLUMES_LEFT'], 'the data stays on the machine: it is lost to the cluster only')
        const silent = planRemoval({kind: 'node.remove', node, cluster: true, kubernetes, alive: false})
        assert.deepStrictEqual(silent.steps, ['cordon', 'leaveCluster', 'leaveTailnet', 'forget'])
        const never = planRemoval({kind: 'node.remove', node: {...node, installation: 'pending'}, cluster: true, kubernetes: {...kubernetes, nodes: []}, alive: false})
        assert.deepStrictEqual(never.steps, ['leaveTailnet', 'forget'])
        const rebuilt = planRemoval({kind: 'node.rebuild', node, cluster: true, kubernetes, alive: true})
        assert.ok(!rebuilt.startable)
        assert.deepStrictEqual(codes(rebuilt.findings, 'blocker'), ['EXTERNAL_NO_REBUILD'])
    })

    it('takes a machine of 1 GB, of which Linux shows less, and asks more of a server than of an agent', (): void => {
        const said = (memory: number, role: 'server' | 'agent'): string | undefined => {
            const facts = factsOf(FIT)
            facts.memory = [String(memory * 1024)]
            return machineFindings(facts, {...CONTEXT, role: role}).map(({code, level}: Finding): string => `${code} ${level}`).find((one: string): boolean => /^MACHINE_(MEMORY|SIZE)/.test(one))
        }
        //A machine of 1 GB at Tencent Cloud, as the user had it refused
        assert.deepStrictEqual([said(961, 'agent'), said(961, 'server')], ['MACHINE_SIZE ok', 'MACHINE_MEMORY_TIGHT warning'])
        assert.deepStrictEqual([said(470, 'agent'), said(470, 'server')], ['MACHINE_MEMORY_TIGHT warning', 'MACHINE_MEMORY blocker'])
        assert.deepStrictEqual([said(400, 'agent'), said(1950, 'server')], ['MACHINE_MEMORY blocker', 'MACHINE_SIZE ok'])
    })

    it('leaves the rules of Tailscale out only where its range has the name servers of the machine, as at Alibaba Cloud', (): void => {
        const directory: string = mkdtempSync(path.join(tmpdir(), 'k3n-'))
        writeFileSync(`${directory}/tailscale`, '#!/bin/sh\necho "$@"\n', {mode: 0o755})
        const rulesWith = (servers: string): string | undefined => {
            writeFileSync(`${directory}/resolv.conf`, servers)
            const script: string = joinCommand('https://203.0.113.9', '/none', 'box').join('; ').replaceAll('/etc/resolv.conf', `${directory}/resolv.conf`)
            return execFileSync('sh', ['-euc', script], {encoding: 'utf8', env: {PATH: `${directory}:${process.env.PATH}`}}).match(/--netfilter-mode=(\w+)/)?.[1]
        }
        try {
            assert.deepStrictEqual(['nameserver 100.100.2.136\nnameserver 100.100.2.138\n', 'nameserver 183.60.83.19\n', 'nameserver 100.1.2.3\n', '# nameserver 100.100.2.136\n', 'nameserver 127.0.0.53\n'].map(rulesWith), ['off', 'on', 'on', 'on', 'on'])
        } finally {
            rmSync(directory, {recursive: true})
        }
    })
})
