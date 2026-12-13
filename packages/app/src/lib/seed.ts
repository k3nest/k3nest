import {readFileSync} from 'node:fs'
import type {ClusterSpec} from '../components/ClusterSpec.js'

export interface SeedSecrets {
    token: string
    publicKey: string
}

/**
 * The NoCloud files of a node, by name
 */
export type Seed = Record<'meta-data' | 'user-data' | 'vendor-data', string>

/**
 * Read a script of the guests, fill its placeholders and indent it for a YAML block
 */
function guestScript(name: string, values: Record<string, string>): string {
    const script: string = readFileSync(new URL(`../../resources/guest/${name}`, import.meta.url), 'utf8')
    return script
        .replace(/__([A-Z][A-Z0-9_]*?)__/g, (placeholder: string, key: string): string => values[key] ?? placeholder)
        .trimEnd()
        .split('\n')
        .map((line: string): string => `      ${line}`)
        .join('\n')
}

/**
 * What cloud-init configures a node with on its first boot: its name, the k3s configuration with the cluster token, and the
 * scripts that check the network and install k3s. cloud-init applies it once for each instance-id: changing it does
 * nothing to the nodes installed already
 * @param spec
 * @param index the number of the node: 1 is the k3s server, the others are agents
 * @param secrets
 */
export function renderSeed(spec: ClusterSpec, index: number, secrets: SeedSecrets): Seed {
    const name: string = spec.nodeName(index)
    const server: boolean = index === 1
    const values: Record<string, string> = {
        ROLE: server ? 'server' : 'agent',
        K3S_VERSION: spec.k3sVersion,
        NODES: String(spec.nodes),
        GW: spec.gateway,
        DOMAIN: spec.netDomain,
        PEERS: spec.indices.filter((peer: number): boolean => peer !== index).map((peer: number): string => `${spec.nodeName(peer)} `).join('')
    }
    const roleConfiguration: string = server
        ? `      tls-san:
        - "${name}.${spec.netDomain}"
      write-kubeconfig-mode: "0600"`
        : `      server: "https://${spec.nodeAddress(1)}:6443"`
    return {
        'meta-data': `instance-id: k3nest-${name}\nlocal-hostname: ${name}\n`,
        'vendor-data': '#cloud-config\n{}\n',
        'user-data': `#cloud-config
hostname: ${name}
fqdn: ${name}.${spec.netDomain}
ssh_authorized_keys:
  - ${secrets.publicKey}
write_files:
  - path: /etc/rancher/k3s/config.yaml
    permissions: '0600'
    content: |
      token: "${secrets.token}"
      node-ip: "${spec.nodeAddress(index)}"
${roleConfiguration}
  - path: /usr/local/sbin/k3nest-netcheck
    permissions: '0755'
    content: |
${guestScript('netcheck.sh', values)}
  - path: /usr/local/sbin/k3nest-k3s
    permissions: '0755'
    content: |
${guestScript('k3s.sh', values)}
runcmd:
  - [/usr/local/sbin/k3nest-netcheck]
  - [systemd-run, --unit=k3nest-k3s, --description=k3nest k3s install, /usr/local/sbin/k3nest-k3s]
`
    }
}
