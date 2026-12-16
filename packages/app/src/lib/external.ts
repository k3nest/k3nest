import {createHash} from 'node:crypto'
import type {Architecture, Finding, NodeRole} from 'shared'
import type {ServerHostKeyAlgorithm} from 'ssh2'
import {SERVICES} from './k3s.js'

/**
 * The account of k3nest on an external machine. It has a key made for this machine only, and sudo; its password is locked
 */
export const EXTERNAL_USER: string = 'k3nest'

/**
 * What a machine may show as its host key. Wider than for the virtual machines, which are all made here: older machines
 * have ECDSA or RSA keys. RSA only with SHA-2
 */
export const HOST_KEY_ALGORITHMS: ServerHostKeyAlgorithm[] = ['ssh-ed25519', 'ecdsa-sha2-nistp256', 'ecdsa-sha2-nistp384', 'ecdsa-sha2-nistp521', 'rsa-sha2-512', 'rsa-sha2-256']

/**
 * Where k3nest keeps what it needs on the machine, and the list of what it put there
 */
export const EXTERNAL_DIRECTORY: string = '/var/lib/k3nest'

export interface HostKey {
    /**
     * Such as ssh-ed25519
     */
    algorithm: string
    /**
     * The key as the server sent it, in base64: what is pinned
     */
    key: string
    /**
     * As ssh-keygen -lf shows it: SHA256:…
     */
    fingerprint: string
}

/**
 * The name of the algorithm at the start of a key as SSH sends it
 * @param blob
 */
export function keyAlgorithmOf(blob: Buffer): string {
    if (blob.length < 4) return '?'
    const length: number = blob.readUInt32BE(0)
    return blob.subarray(4, 4 + Math.min(length, 64)).toString('latin1')
}

export function fingerprintOf(blob: Buffer): string {
    return `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/, '')}`
}

/**
 * The ports k3s needs for itself: the kubelet, kube-proxy, the load balancer of k3s and the kubelet and kube-proxy on the
 * loopback, and tailscale. What holds one of them makes the installation fail
 */
const NEEDED_PORTS: { port: number, protocol: 'tcp' | 'udp' }[] = [
    {port: 10250, protocol: 'tcp'}, {port: 10256, protocol: 'tcp'}, {port: 6444, protocol: 'tcp'},
    {port: 10248, protocol: 'tcp'}, {port: 10249, protocol: 'tcp'}, {port: 41641, protocol: 'udp'}
]

/**
 * And those of a server: the API, etcd with its metrics and its own HTTP, the controllers and the scheduler
 */
const SERVER_PORTS: { port: number, protocol: 'tcp' | 'udp' }[] = [6443, 2379, 2380, 2381, 2382, 10257, 10259].map((port: number) => ({port: port, protocol: 'tcp'}))

/**
 * What is there of another Kubernetes or of Tailscale: an agent cannot be put beside it, and there is one tailscaled for
 * a machine
 */
const FOREIGN_PROGRAMS: string[] = ['k3s', 'rke2', 'kubelet', 'microk8s', 'k0s', 'kubeadm', 'tailscale', 'tailscaled', 'headscale']

const FOREIGN_PATHS: string[] = ['/etc/rancher', '/var/lib/rancher', '/var/lib/kubelet', '/etc/kubernetes', '/var/snap/microk8s', '/var/lib/k0s', '/var/lib/tailscale', '/etc/headscale', '/var/lib/headscale', EXTERNAL_DIRECTORY]

const FOREIGN_UNITS: string[] = ['k3s', 'k3s-agent', 'rke2-server', 'rke2-agent', 'kubelet', 'tailscaled', 'headscale', 'snap.microk8s.daemon-kubelite', 'k0scontroller', 'k0sworker']

/**
 * What is read of a machine before anything is changed on it. As the user who signed in, without sudo: it prints key=value
 * lines and changes nothing
 */
export function checkScript(): string {
    return [
        'set +e',
        //Debian leaves these out for a user who is not root, and useradd, visudo and modprobe are there (seen, 2026-12-16)
        'PATH="$PATH:/usr/local/sbin:/usr/sbin:/sbin"',
        'osr() { ( . /etc/os-release 2>/dev/null; eval "printf %s \\"\\$$1\\"" ); }',
        'echo "os=$(osr ID)"',
        'echo "os_version=$(osr VERSION_ID)"',
        'echo "os_name=$(osr PRETTY_NAME)"',
        'echo "arch=$(uname -m)"',
        'echo "init=$(cat /proc/1/comm 2>/dev/null)"',
        'echo "container=$(systemd-detect-virt -c 2>/dev/null || echo none)"',
        'echo "cgroup=$(stat -fc %T /sys/fs/cgroup 2>/dev/null)"',
        'echo "memory_controller=$(grep -qw memory /sys/fs/cgroup/cgroup.controllers 2>/dev/null && echo yes || echo no)"',
        'echo "selinux=$(getenforce 2>/dev/null || echo none)"',
        `for p in ${FOREIGN_PROGRAMS.join(' ')}; do command -v $p >/dev/null 2>&1 && echo "program=$p"; done`,
        `for d in ${FOREIGN_PATHS.join(' ')}; do [ -e $d ] && echo "path=$d"; done`,
        `for u in ${FOREIGN_UNITS.join(' ')}; do systemctl cat $u.service >/dev/null 2>&1 && echo "unit=$u"; done`,
        'for p in docker podman containerd; do command -v $p >/dev/null 2>&1 && echo "runtime=$p"; done',
        'ss -Hlntu 2>/dev/null | awk \'{print "listen=" $1 " " $5}\'',
        'ip -4 -o addr show 2>/dev/null | awk \'{print "address=" $4}\'',
        'ip -4 route show 2>/dev/null | awk \'$1 != "default" {print "route=" $1}\'',
        'echo "time=$(date +%s)"',
        'echo "disk=$(df -Pk /var/lib 2>/dev/null | awk \'NR==2{print $4}\')"',
        'echo "memory=$(awk \'/MemTotal/{print $2}\' /proc/meminfo)"',
        'echo "cpus=$(nproc 2>/dev/null)"',
        'echo "machine_id=$(cat /etc/machine-id 2>/dev/null)"',
        'echo "hostname=$(hostname 2>/dev/null)"',
        'echo "uid=$(id -u)"',
        'echo "sudo=$(sudo -n true 2>/dev/null && echo free || { command -v sudo >/dev/null 2>&1 && echo password || echo none; })"',
        `echo "account=$(id ${EXTERNAL_USER} >/dev/null 2>&1 && echo there || echo none)"`,
        'for p in systemd-run useradd userdel visudo sha256sum; do command -v $p >/dev/null 2>&1 || echo "missing=$p"; done',
        'for m in br_netfilter overlay nf_conntrack; do [ -d /sys/module/$m ] || modprobe -n $m >/dev/null 2>&1 || echo "module=$m"; done',
        'echo end=1'
    ].join('\n') + '\n'
}

/**
 * What the script found, by key; keys that come more than once are lists
 */
export type MachineFacts = Record<string, string[]>

export function factsOf(output: string): MachineFacts {
    const facts: MachineFacts = {}
    for (const line of output.split('\n')) {
        const at: number = line.indexOf('=')
        if (at < 1) continue
        const key: string = line.slice(0, at)
        if (!/^[a-z_]+$/.test(key)) continue
        //A machine of somebody says it, and it is shown and logged: no control characters
        ;(facts[key] ??= []).push(line.slice(at + 1).replace(/\p{Cc}/gu, '').trim().slice(0, 300))
    }
    return facts
}

export const one = (facts: MachineFacts, key: string): string => facts[key]?.[0] ?? ''

export interface ListeningPort {
    protocol: string
    port: number
}

/**
 * Whether k3nest installs anything on this system: every provider has these, and nothing is adapted to others (the user's decision,
 * 2026-12-16)
 */
export function isSupported(facts: MachineFacts): boolean {
    const version: number = Number.parseFloat(one(facts, 'os_version'))
    return one(facts, 'os') === 'ubuntu' ? version >= 22.04 : one(facts, 'os') === 'debian' && version >= 12
}

/**
 * The ports something listens on
 */
export const listeningOf = (facts: MachineFacts): ListeningPort[] => (facts.listen ?? []).map((line: string): ListeningPort => {
    const [protocol = '', address = ''] = line.split(' ')
    return {protocol: protocol, port: Number(address.slice(address.lastIndexOf(':') + 1))}
})

/**
 * What is there of another Kubernetes, of Tailscale or of headscale
 */
export const foreignOf = (facts: MachineFacts): string[] => [...new Set([...facts.program ?? [], ...facts.unit ?? [], ...facts.path ?? []])]

/**
 * The architecture of a machine, as k3nest names it
 * @param machine as uname -m says it
 */
export function architectureOf(machine: string): Architecture | undefined {
    if (machine === 'x86_64' || machine === 'amd64') return 'x86_64'
    if (machine === 'aarch64' || machine === 'arm64') return 'aarch64'
    return undefined
}

/**
 * An IPv4 range as two numbers: its first address and its size
 */
function rangeOf(cidr: string): [number, number] | undefined {
    const [address, bits = '32'] = cidr.split('/')
    const parts: number[] = (address ?? '').split('.').map(Number)
    const length: number = Number(bits)
    if (parts.length !== 4 || parts.some((part: number): boolean => !Number.isInteger(part) || part < 0 || part > 255) || !Number.isInteger(length) || length < 0 || length > 32) return undefined
    const value: number = parts.reduce((sum: number, part: number): number => sum * 256 + part, 0)
    const size: number = 2 ** (32 - length)
    return [value - value % size, size]
}

/**
 * Whether two IPv4 ranges share an address
 */
export function overlaps(one: string, other: string): boolean {
    const [a, b] = [rangeOf(one), rangeOf(other)]
    if (!a || !b) return false
    return a[0] < b[0] + b[1] && b[0] < a[0] + a[1]
}

export interface CheckContext {
    /**
     * The ranges the cluster uses: they must not be those of the machine. With what they are, for the words
     */
    /**
     * What it is to become
     */
    role: NodeRole
    ranges: { range: string, what: 'bridge' | 'pods' | 'services' | 'tailnet' }[]
    /**
     * The time of the container when the script ran, in seconds
     */
    now: number
    /**
     * The machine-ids of the external nodes there are
     */
    machines: ReadonlyMap<string, string>
}

/**
 * The memory a node needs at least, and from which on nothing is said, in MiB as a provider names it. An agent of k3s needs little; a
 * server has the API and etcd beside it
 */
const MEMORY: Readonly<Record<NodeRole, { least: number, good: number }>> = {agent: {least: 512, good: 1024}, server: {least: 1024, good: 2048}}

/**
 * The part of that which Linux shows: a machine of 1 GB has 961 MiB at Tencent Cloud (seen, 2026-12-16)
 */
const SEEN: number = 0.85

/**
 * What the facts of a machine mean for adding it. A blocker stops it; a warning is shown and may be accepted
 * @param facts
 * @param context
 */
export function machineFindings(facts: MachineFacts, context: CheckContext): Finding[] {
    const findings: Finding[] = []
    const add = (code: string, level: Finding['level'], params?: Record<string, string | number>): void => void findings.push({code: code, level: level, group: 'machine', ...params ? {params: params} : {}})
    if (!one(facts, 'end')) {
        add('MACHINE_UNREAD', 'blocker')
        return findings
    }
    const os: string = one(facts, 'os')
    const name: string = one(facts, 'os_name') || os || '?'
    if (isSupported(facts)) add('MACHINE_OS', 'ok', {os: name})
    else add('MACHINE_OS_UNSUPPORTED', 'blocker', {os: name})
    const architecture: Architecture | undefined = architectureOf(one(facts, 'arch'))
    if (architecture) add('MACHINE_ARCHITECTURE', 'ok', {architecture: architecture})
    else add('MACHINE_ARCHITECTURE_UNKNOWN', 'blocker', {architecture: one(facts, 'arch') || '?'})
    if (one(facts, 'init') !== 'systemd') add('MACHINE_NO_SYSTEMD', 'blocker', {init: one(facts, 'init') || '?'})
    const container: string = one(facts, 'container')
    if (container && container !== 'none') add('MACHINE_CONTAINER', 'blocker', {kind: container})
    if (one(facts, 'cgroup') !== 'cgroup2fs' || one(facts, 'memory_controller') !== 'yes') add('MACHINE_CGROUP', 'blocker')
    if (one(facts, 'selinux') === 'Enforcing') add('MACHINE_SELINUX', 'blocker')
    const foreign: string[] = foreignOf(facts)
    if (foreign.length) add('MACHINE_FOREIGN', 'blocker', {items: foreign.join(', ')})
    const runtimes: string[] = facts.runtime ?? []
    if (runtimes.length) add('MACHINE_RUNTIME', 'warning', {programs: runtimes.join(', ')})
    const listening: ListeningPort[] = listeningOf(facts)
    const taken: string[] = [...NEEDED_PORTS, ...context.role === 'server' ? SERVER_PORTS : []].filter(({port, protocol}): boolean => listening.some((one): boolean => one.protocol === protocol && one.port === port)).map(({port, protocol}): string => `${port}/${protocol}`)
    if (taken.length) add('MACHINE_PORTS', 'blocker', {ports: taken.join(', ')})
    const web: number[] = [80, 443].filter((port: number): boolean => listening.some((one): boolean => one.protocol === 'tcp' && one.port === port))
    if (web.length) add('MACHINE_WEB_PORTS', 'note', {ports: web.join(', ')})
    const own: string[] = [...facts.address ?? [], ...facts.route ?? []].filter((range: string): boolean => !range.startsWith('127.'))
    for (const {range, what} of context.ranges) {
        const clash: string | undefined = own.find((mine: string): boolean => overlaps(mine, range))
        if (clash) add('MACHINE_RANGE', 'blocker', {range: range, what: what, own: clash})
    }
    const time: number = Number(one(facts, 'time'))
    const skew: number = Number.isFinite(time) && time > 0 ? Math.abs(time - context.now) : 0
    if (skew > 300) add('MACHINE_TIME', 'blocker', {seconds: skew})
    else if (skew > 30) add('MACHINE_TIME', 'warning', {seconds: skew})
    const disk: number = Number(one(facts, 'disk')) / 1024 / 1024
    if (disk < 5) add('MACHINE_DISK', 'blocker', {free: Math.floor(disk * 10) / 10})
    else if (disk < 20) add('MACHINE_DISK', 'warning', {free: Math.floor(disk)})
    const memory: number = Number(one(facts, 'memory')) / 1024
    const {least, good} = MEMORY[context.role]
    if (memory < least * SEEN) add('MACHINE_MEMORY', 'blocker', {memory: Math.round(memory), role: context.role, least: least})
    else if (memory < good * SEEN) add('MACHINE_MEMORY_TIGHT', 'warning', {memory: Math.round(memory)})
    else add('MACHINE_SIZE', 'ok', {cpus: Number(one(facts, 'cpus')) || 1, memory: Math.round(memory)})
    const known: string | undefined = context.machines.get(one(facts, 'machine_id'))
    if (known) add('MACHINE_KNOWN', 'blocker', {node: known})
    if (one(facts, 'account') === 'there') add('MACHINE_ACCOUNT', 'blocker', {user: EXTERNAL_USER})
    if (one(facts, 'uid') !== '0' && one(facts, 'sudo') === 'none') add('MACHINE_NO_SUDO', 'blocker')
    const missing: string[] = facts.missing ?? []
    if (missing.length) add('MACHINE_PROGRAMS', 'blocker', {programs: missing.join(', ')})
    const modules: string[] = facts.module ?? []
    if (modules.length) add('MACHINE_MODULES', 'warning', {modules: modules.join(', ')})
    return findings
}

/**
 * How a command runs as root with what the person gave: directly as root, with sudo that asks nothing, or with sudo and the
 * password as the first line of the input. -k: a sudo that remembers a former sign-in would not read the line, and the
 * password would go to the command
 * @param facts
 */
export function rootPrefix(facts: MachineFacts): 'root' | 'sudo' | 'sudo with password' {
    if (one(facts, 'uid') === '0') return 'root'
    return one(facts, 'sudo') === 'free' ? 'sudo' : 'sudo with password'
}

/**
 * The account of k3nest on the machine: a locked password, the key made for this machine, which may open a terminal but
 * forward nothing, and sudo. The rule of sudo is checked before it is put in place: a broken file would lock everybody out
 * of sudo
 * @param publicKey in the form of authorized_keys
 */
export function accountScript(publicKey: string, role: NodeRole): string {
    return [
        'set -eu',
        `if id ${EXTERNAL_USER} >/dev/null 2>&1; then echo "the account ${EXTERNAL_USER} exists already" >&2; exit 1; fi`,
        `useradd --create-home --shell /bin/sh --comment k3nest ${EXTERNAL_USER}`,
        `passwd -l ${EXTERNAL_USER} >/dev/null`,
        `home=$(getent passwd ${EXTERNAL_USER} | cut -d: -f6)`,
        `install -d -m 700 -o ${EXTERNAL_USER} -g ${EXTERNAL_USER} "$home/.ssh"`,
        `printf '%s\\n' 'restrict,pty ${publicKey.trim()}' > "$home/.ssh/authorized_keys"`,
        `chown ${EXTERNAL_USER}:${EXTERNAL_USER} "$home/.ssh/authorized_keys"`,
        'chmod 600 "$home/.ssh/authorized_keys"',
        `printf '%s\\n' '${EXTERNAL_USER} ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/${EXTERNAL_USER}.part`,
        `visudo -cf /etc/sudoers.d/${EXTERNAL_USER}.part >/dev/null`,
        `chmod 440 /etc/sudoers.d/${EXTERNAL_USER}.part`,
        `mv /etc/sudoers.d/${EXTERNAL_USER}.part /etc/sudoers.d/${EXTERNAL_USER}`,
        `install -d -m 700 ${EXTERNAL_DIRECTORY}`,
        writeManifest(role),
        'echo account-made'
    ].join('\n') + '\n'
}

/**
 * What k3nest puts on a machine, written down there for whoever runs it: it stays when the node is removed, and the checks
 * refuse a machine that has any of it
 * @param role
 */
export function manifestOf(role: NodeRole): object {
    const service: string = SERVICES[role]
    return {
        account: EXTERNAL_USER,
        files: [
            '/usr/local/bin/k3s', '/usr/local/bin/tailscale', '/usr/local/sbin/tailscaled',
            '/etc/systemd/system/tailscaled.service', '/etc/systemd/system/tailscale-wait-online.service', '/etc/systemd/system/tailscale-online.target',
            '/etc/default/tailscaled', `/etc/systemd/system/${service}.service.d/k3nest.conf`, `/etc/sudoers.d/${EXTERNAL_USER}`
        ],
        directories: ['/etc/rancher', '/var/lib/rancher', '/var/lib/kubelet', '/var/lib/tailscale', EXTERNAL_DIRECTORY],
        units: [service, 'tailscaled', 'tailscale-wait-online'],
        note: `Put here by k3nest. It stays when the node is removed in k3nest: k3s goes with ${service}-uninstall.sh`
    }
}

/**
 * Writes that down
 * @param role
 */
export const writeManifest = (role: NodeRole): string => `printf '%s\\n' '${JSON.stringify(manifestOf(role))}' > ${EXTERNAL_DIRECTORY}/manifest.json`

/**
 * The unit of tailscaled as Tailscale ships it, with the programs where k3nest puts them
 * @param shipped
 */
export function tailscaledUnit(shipped: string): string {
    return shipped.replaceAll('/usr/sbin/tailscaled', '/usr/local/sbin/tailscaled')
}

export function waitOnlineUnit(shipped: string): string {
    return shipped.replaceAll('/usr/bin/tailscale', '/usr/local/bin/tailscale')
}

/**
 * The settings of tailscaled on the machine: its port, and nothing to the log servers of Tailscale
 */
export const TAILSCALED_DEFAULTS: string = 'PORT="41641"\nFLAGS=""\nTS_NO_LOGS_NO_SUPPORT=true\n'

/**
 * The certificate of the authority of the control server on the machine, where it is not one that every system knows. tailscaled
 * trusts this one alone then, for the control server and its relay
 */
export const CONTROL_AUTHORITY: string = `${EXTERNAL_DIRECTORY}/control.crt`

/**
 * How a machine joins the network. Tailscale refuses what comes from 100.64.0.0/10 by another way than its own, and Alibaba Cloud has
 * its name servers there: without this a machine of theirs finds no name any more (tried with such an address, 2026-12-16). Only
 * there its rules are left out, as elsewhere they let the network through a firewall that is there. k3s keeps the setting
 * @param url of the control server
 * @param keyFile
 * @param name
 */
export const joinCommand = (url: string, keyFile: string, name: string): string[] => [
    `rules=on; grep -qsE '^nameserver[[:space:]]+100\\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\\.' /etc/resolv.conf /run/systemd/resolve/resolv.conf && rules=off`,
    `tailscale up --login-server=${url} --auth-key=file:${keyFile} --hostname=${name} --accept-routes --accept-dns=false --netfilter-mode=$rules --timeout=60s || { rm -f ${keyFile}; exit 1; }`
]

/**
 * k3s after the network: at a start the agent needs the way to the server
 */
export const K3S_AFTER_TAILSCALE: string = '[Unit]\nAfter=tailscaled.service tailscale-online.target\nWants=tailscaled.service tailscale-online.target\n'

/**
 * The k3s configuration of an external machine. The vpn-auth makes k3s use the tailscale that runs, with its address as
 * the address of the node, and offer the range of its pods; the joinKey is never used for that reason. No label that lets
 * ServiceLB take its ports 80 and 443
 * @param input
 */
export function externalConfiguration({join, lines, name, address, url}: { join: string | undefined, lines: string[], name: string, address: string, url: string }): string {
    return [
        ...join ? [`server: "https://${join}:6443"`] : [],
        ...lines,
        `node-name: "${name}"`,
        //Given beside vpn-auth too: etcd takes it, and would use the address of the machine in its own network otherwise (k3s v1.37,
        //pkg/cli/server/server.go: PrivateIP)
        `node-ip: "${address}"`,
        `vpn-auth: "name=tailscale,joinKey=managed-by-k3nest,controlServerURL=${url}"`,
        'node-label:',
        '  - "k3nest.dev/external=true"'
    ].join('\n') + '\n'
}

/**
 * The id of a bootstrap token of k3s, in its long form K10<hash>::<id>.<secret> or its short one <id>.<secret>
 * @param token
 */
export function tokenIdOf(token: string): string | undefined {
    return token.split('::').at(-1)?.match(/^([a-z0-9]{6})\.[a-z0-9]{16}$/)?.[1]
}
