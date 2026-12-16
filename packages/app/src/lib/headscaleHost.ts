import type {Finding} from 'shared'
import {architectureOf, checkScript, foreignOf, isSupported, listeningOf, type MachineFacts, one, rootPrefix} from './external.js'

/**
 * The version that is installed, which the image brings for both architectures. The calls of lib/headscale.ts were tried with it
 */
export const HEADSCALE_VERSION: string = '0.29.8'

/**
 * Stands on a host from the first file on until the container has joined: what was not finished may be put in place again, or
 * taken away. Anything else of headscale there belongs to somebody
 */
const UNFINISHED: string = '/etc/headscale/k3nest-unfinished'

const OWN: ReadonlySet<string> = new Set(['headscale', '/etc/headscale', '/var/lib/headscale'])

/**
 * What the members reach: the API and the relay, and what tells them their address outside
 */
const PORTS: readonly { protocol: 'tcp' | 'udp', port: number }[] = [{protocol: 'tcp', port: 443}, {protocol: 'udp', port: 3478}]

/**
 * What is read of a host before anything is changed on it
 */
export const hostCheckScript = (): string => checkScript().replace(/echo end=1\n$/, `[ -e ${UNFINISHED} ] && echo "unfinished=yes"\necho end=1\n`)

/**
 * What the facts of a host mean for installing headscale on it
 * @param facts
 * @param nodes the machine-ids of the external nodes there are: a node is none (the user's rule, 2026-12-16)
 */
export function hostFindings(facts: MachineFacts, nodes: ReadonlyMap<string, string>): Finding[] {
    const findings: Finding[] = []
    const add = (code: string, level: Finding['level'], params?: Record<string, string | number>): void => void findings.push({code: code, level: level, group: 'machine', ...params ? {params: params} : {}})
    if (!one(facts, 'end')) {
        add('MACHINE_UNREAD', 'blocker')
        return findings
    }
    const name: string = one(facts, 'os_name') || one(facts, 'os') || '?'
    if (isSupported(facts)) add('MACHINE_OS', 'ok', {os: name})
    else add('MACHINE_OS_UNSUPPORTED', 'blocker', {os: name})
    const architecture = architectureOf(one(facts, 'arch'))
    if (architecture) add('MACHINE_ARCHITECTURE', 'ok', {architecture: architecture})
    else add('MACHINE_ARCHITECTURE_UNKNOWN', 'blocker', {architecture: one(facts, 'arch') || '?'})
    if (one(facts, 'init') !== 'systemd') add('MACHINE_NO_SYSTEMD', 'blocker', {init: one(facts, 'init') || '?'})
    const container: string = one(facts, 'container')
    if (container && container !== 'none') add('MACHINE_CONTAINER', 'blocker', {kind: container})
    const unfinished: boolean = one(facts, 'unfinished') === 'yes'
    const node: string | undefined = nodes.get(one(facts, 'machine_id'))
    const foreign: string[] = foreignOf(facts).filter((item: string): boolean => !unfinished || !OWN.has(item))
    if (node) add('HOST_IS_NODE', 'blocker', {node: node})
    else if (foreign.length) add('HOST_FOREIGN', 'blocker', {items: foreign.join(', ')})
    const taken: string[] = unfinished ? [] : PORTS.filter(({protocol, port}): boolean => listeningOf(facts).some((one): boolean => one.protocol === protocol && one.port === port)).map(({protocol, port}): string => `${port}/${protocol}`)
    if (taken.length) add('HOST_PORTS', 'blocker', {ports: taken.join(', ')})
    const disk: number = Number(one(facts, 'disk')) / 1024 / 1024
    if (disk < 1) add('HOST_DISK', 'blocker', {free: Math.floor(disk * 10) / 10})
    if (one(facts, 'uid') !== '0' && one(facts, 'sudo') === 'none') add('MACHINE_NO_SUDO', 'blocker')
    add('HOST_PUTS', 'note', {version: HEADSCALE_VERSION})
    add('HOST_OPENS', 'warning', {tcp: 443, udp: 3478})
    return findings
}

/**
 * The configuration of headscale: its own relay and none of Tailscale (the user's rule, 2026-12-13), and a certificate of its own for
 * the address of the host
 * @param host a public address, or a name that leads to it
 * @param address the same as an IPv4 address
 */
export function headscaleConfiguration(host: string, address: string): string {
    return `server_url: https://${host}
listen_addr: 0.0.0.0:443
metrics_listen_addr: 127.0.0.1:9090
grpc_listen_addr: 127.0.0.1:50443
noise:
  private_key_path: /var/lib/headscale/noise_private.key
prefixes:
  v4: 100.64.0.0/10
  v6: fd7a:115c:a1e0::/48
  allocation: sequential
derp:
  server:
    enabled: true
    region_id: 999
    region_code: headscale
    region_name: headscale
    verify_clients: true
    stun_listen_addr: 0.0.0.0:3478
    private_key_path: /var/lib/headscale/derp_server_private.key
    automatically_add_embedded_derp_region: true
    ipv4: ${address}
  urls: []
  paths: []
  auto_update_enabled: false
database:
  type: sqlite
  sqlite:
    path: /var/lib/headscale/db.sqlite
    write_ahead_log: true
tls_cert_path: /etc/headscale/tls.crt
tls_key_path: /etc/headscale/tls.key
dns:
  magic_dns: false
  base_domain: headscale.internal
  override_local_dns: false
  nameservers:
    global: []
unix_socket: /run/headscale/headscale.sock
unix_socket_permission: "0770"
disable_check_updates: true
`
}

const UNIT: string = `[Unit]
Description=headscale, installed by k3nest
After=network-online.target
Wants=network-online.target

[Service]
User=headscale
Group=headscale
ExecStart=/usr/local/bin/headscale serve
Restart=always
RestartSec=5
WorkingDirectory=/var/lib/headscale
StateDirectory=headscale
StateDirectoryMode=0700
RuntimeDirectory=headscale
RuntimeDirectoryMode=0750
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true

[Install]
WantedBy=multi-user.target
`

const putting = (file: string, mode: string, owner: string, content: string): string => `install -m ${mode} -o ${owner} -g ${owner} /dev/null ${file}\ncat > ${file} <<'K3NEST_END'\n${content.trimEnd()}\nK3NEST_END`

export interface HostFiles {
    configuration: string
    /**
     * The certificate with its authority behind it, and its key
     */
    certificate: string
    key: string
}

/**
 * What installs headscale, as root, from a program that was copied before. It ends with a key of its API: only this once is it shown.
 * It holds the private key of the certificate, so it goes through the standard input
 * @param program where the copy is
 * @param checksum of it
 * @param files
 * @param lasts how long the key holds, in hours
 */
export function installScript(program: string, checksum: string, {configuration, certificate, key}: HostFiles, lasts: number): string {
    return [
        'set -eu',
        `echo "${checksum}  ${program}" | sha256sum --check --status || { echo "the program arrived damaged" >&2; exit 1; }`,
        'systemctl stop headscale 2>/dev/null || true',
        'install -d -m 755 /etc/headscale',
        `date > ${UNFINISHED}`,
        'rm -rf /var/lib/headscale',
        'id headscale >/dev/null 2>&1 || useradd --system --user-group --home-dir /var/lib/headscale --shell /usr/sbin/nologin headscale',
        `install -m 755 ${program} /usr/local/bin/headscale`,
        putting('/etc/headscale/config.yaml', '644', 'root', configuration),
        putting('/etc/headscale/tls.crt', '644', 'root', certificate),
        putting('/etc/headscale/tls.key', '600', 'headscale', key),
        putting('/etc/systemd/system/headscale.service', '644', 'root', UNIT),
        'systemctl daemon-reload',
        'systemctl enable --now headscale >/dev/null 2>&1',
        //It answers on its socket a moment after its start
        `for i in $(seq 1 30); do key=$(headscale apikeys create --expiration ${lasts}h 2>/dev/null | grep -oE '[A-Za-z0-9._-]{16,}' | tail -n 1 || true); [ -n "$key" ] && break; sleep 1; done`,
        '[ -n "${key:-}" ] || { journalctl -u headscale -n 5 -o cat --no-pager | cut -c1-300 >&2; exit 1; }',
        'echo "key=$key"'
    ].join('\n') + '\n'
}

/**
 * The host keeps it from now on
 */
export const finishScript = (): string => `rm -f ${UNFINISHED}\n`

/**
 * What takes away an installation that was not finished, and nothing else
 */
export const removeScript = (): string => [
    'set -eu',
    `[ -e ${UNFINISHED} ] || exit 0`,
    'systemctl disable --now headscale >/dev/null 2>&1 || true',
    'rm -f /etc/systemd/system/headscale.service /usr/local/bin/headscale',
    'rm -rf /var/lib/headscale /etc/headscale',
    'systemctl daemon-reload',
    'userdel headscale >/dev/null 2>&1 || true'
].join('\n') + '\n'

/**
 * How a script runs as root, and what goes before it into the standard input
 */
export function asRootOnce(facts: MachineFacts, password: string | undefined): { command: string, before: string } {
    const prefix = rootPrefix(facts)
    return prefix === 'root' ? {command: 'sh -s', before: ''} : prefix === 'sudo' ? {command: 'sudo -n sh -s', before: ''} : {command: "sudo -k -S -p '' sh -s", before: `${password}\n`}
}
