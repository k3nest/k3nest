import {readFileSync} from 'node:fs'
import type {ClusterSpec} from '../components/ClusterSpec.js'
import type {NodeRecord} from './nodes.js'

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
 * What cloud-init configures a node with on its first boot: its name, the key the supervisor enters it with, and a check
 * of its network. Nothing secret: the pods can read it too, at the address of the bridge. The supervisor does the rest
 * itself (Provisioner), as cloud-init applies a seed once for each instance-id and never tries again
 * @param spec
 * @param name the name of the node
 * @param nodes all the nodes, it looks for the others on its first boot
 * @param publicKey
 */
export function renderSeed(spec: ClusterSpec, name: string, nodes: readonly NodeRecord[], publicKey: string): Seed {
    const peers: string = nodes.map((node: NodeRecord): string => node.name).filter((peer: string): boolean => peer !== name).join(' ')
    return {
        'meta-data': `instance-id: k3nest-${name}\nlocal-hostname: ${name}\n`,
        'vendor-data': '#cloud-config\n{}\n',
        'user-data': `#cloud-config
hostname: ${name}
fqdn: ${name}.${spec.netDomain}
ssh_authorized_keys:
  - ${publicKey}
write_files:
  - path: /usr/local/sbin/k3nest-netcheck
    permissions: '0755'
    content: |
${guestScript('netcheck.sh', {GW: spec.gateway, DOMAIN: spec.netDomain, PEERS: peers})}
runcmd:
  - [/usr/local/sbin/k3nest-netcheck]
`
    }
}
