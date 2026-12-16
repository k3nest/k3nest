import type {Architecture, NodeRole} from 'shared'
import type {K3sSource} from 'shared/releases'
import type {ClusterSpec} from '../components/ClusterSpec.js'
import type {VmNode} from './nodes.js'

/**
 * The names of the files of a k3s release, by architecture. The images are the ones k3s itself runs (CoreDNS…) and
 * the one of Traefik: with them a node is installed without the internet. Either archive has them all
 */
export const RELEASE_FILES: Record<Architecture, { binary: string, images: { zst: string, gz: string }, sums: string }> = {
    x86_64: {binary: 'k3s', images: {zst: 'k3s-airgap-images-amd64.tar.zst', gz: 'k3s-airgap-images-amd64.tar.gz'}, sums: 'sha256sum-amd64.txt'},
    aarch64: {binary: 'k3s-arm64', images: {zst: 'k3s-airgap-images-arm64.tar.zst', gz: 'k3s-airgap-images-arm64.tar.gz'}, sums: 'sha256sum-arm64.txt'}
}

export const GITHUB_RELEASES: string = 'https://github.com/k3s-io/k3s/releases/download'

const MIRROR: string = 'https://rancher-mirror.rancher.cn/k3s'

/**
 * Where the files of one release are
 */
export interface ReleasePlace {
    /**
     * The directory of the binary, the archives and the checksums
     */
    url: string
    /**
     * The archive of the images that is there
     */
    archive: 'zst' | 'gz'
    /**
     * Where install.sh may be, in this order: it is none of the files of a release
     */
    installers: string[]
}

/**
 * Where a source has a release. The mirror for China has other names for the directories, the smaller archive is missing there, and
 * its install.sh is the present one (seen, 2026-12-16)
 * @param source
 * @param version
 * @param installer where install.sh is, when it was said
 */
export function releasePlace(source: K3sSource, version: string, installer?: string): ReleasePlace {
    if (source.from === 'mirror') return {url: `${MIRROR}/${version.replace('+', '-')}`, archive: 'gz', installers: [`${MIRROR}/k3s-install.sh`]}
    const tag: string = encodeURIComponent(version)
    const url: string = `${source.from === 'custom' ? source.url.replace(/\/+$/, '') : GITHUB_RELEASES}/${tag}`
    const original: string = `https://raw.githubusercontent.com/k3s-io/k3s/${tag}/install.sh`
    return {url: url, archive: 'zst', installers: installer ? [installer] : source.from === 'custom' ? [`${url}/install.sh`, original] : [original]}
}

/**
 * The label that lets k3s open the ports 80 and 443 on a node, and those of the other services of type LoadBalancer. As soon
 * as one node has it, only those that have it are used: a machine added from outside keeps its own web server
 */
const BALANCER_LABEL: string = 'svccontroller.k3s.cattle.io/enablelb=true'

/**
 * What the nodes join the cluster with. The one of the server opens everything, its certification authorities included, so
 * the agents get another, which is good for joining as an agent only
 */
export interface ClusterTokens {
    server: string
    agent: string
}

/**
 * The k3s configuration of a node, /etc/rancher/k3s/config.yaml. It carries a token
 * @param spec
 * @param node
 * @param join the address of a server that is there; none for the one that makes the cluster
 * @param tokens
 */
export function k3sConfiguration(spec: ClusterSpec, node: VmNode, join: string | undefined, tokens: ClusterTokens): string {
    const lines: string[] = [
        `node-ip: "${spec.nodeAddress(node.vm.slot)}"`,
        'node-label:',
        `  - "${BALANCER_LABEL}"`
    ]
    if (node.role === 'server') lines.push(...serverLines(spec, node.name, join, tokens))
    else lines.push(`token: "${tokens.agent}"`)
    if (join) lines.push(`server: "https://${join}:6443"`)
    return `${lines.join('\n')}\n`
}

/**
 * What every server has, a virtual machine or not
 * @param spec
 * @param name
 * @param join the address of a server that is there; none for the one that makes the cluster
 * @param tokens
 */
export function serverLines(spec: ClusterSpec, name: string, join: string | undefined, tokens: ClusterTokens): string[] {
    return [
        `token: "${tokens.server}"`,
        `agent-token: "${tokens.agent}"`,
        //etcd from the first server on: others can join it, and it can move to another machine (the user's decision, 2026-12-15)
        ...join ? [] : ['cluster-init: true'],
        `cluster-cidr: "${spec.podRange}"`,
        `service-cidr: "${spec.serviceRange}"`,
        'tls-san:',
        `  - "${name}.${spec.netDomain}"`,
        'write-kubeconfig-mode: "0600"',
        //Which ingress controller there is, and whether, is for the people who run the cluster (the user's decision, 2026-12-14). Its chart
        //and its image are still on the nodes: the pages install it from there. The ports are opened by ServiceLB, which stays
        'disable:',
        '  - "traefik"'
    ]
}

/**
 * The service of k3s in each role
 */
export const SERVICES: Readonly<Record<NodeRole, string>> = {server: 'k3s', agent: 'k3s-agent'}

/**
 * Where the configuration of k3s is in a node
 */
export const CONFIGURATION: string = '/etc/rancher/k3s/config.yaml'

/**
 * What a server does once it is a member of etcd: it forgets whom it joined. k3s needs that only to join, and with it a server
 * that was taken out of etcd would join again as soon as k3s is started there; without it k3s refuses to start (tried,
 * 2026-12-16)
 */
export const forgetJoin = (): string[] => [`sed -i '/^server: /d' ${CONFIGURATION}`]

/**
 * The unit in which k3s forgets the other servers: it goes on when the SSH connection breaks, and can be found again then
 */
const RESET_UNIT: string = 'k3nest-etcd-reset'

/**
 * What makes a server the only member of etcd, with all the data it has: the others are forgotten. k3s does that itself
 * ("--cluster-reset") and ends; its containers go on. Tried with two servers, 2026-12-16: 11 seconds, nothing lost, and the one
 * that was forgotten is told so when it comes back, and cannot be started any more
 */
export function resetEtcd(): string[] {
    return [
        //One of before, whose connection broke
        `systemctl stop ${RESET_UNIT} 2>/dev/null || true`,
        `systemctl stop ${SERVICES.server}`,
        ...forgetJoin(),
        //k3s puts it there as it begins, not when it is done, and refuses to begin again with it: what was cut off is done anew
        'rm -f /var/lib/rancher/k3s/server/db/reset-flag',
        `systemctl reset-failed ${RESET_UNIT} 2>/dev/null || true`,
        //k3s runs again whatever comes of it: should the others come back after all, this one is needed
        `systemd-run --quiet --wait --collect --unit=${RESET_UNIT} /usr/local/bin/k3s server --cluster-reset || { journalctl -u ${RESET_UNIT} -n 5 -o cat --no-pager | cut -c1-300 >&2; systemctl start --no-block ${SERVICES.server}; exit 1; }`,
        `systemctl start --no-block ${SERVICES.server}`
    ]
}

/**
 * What etcd says of itself on a server, without k3s being asked: it answers also when the API does not
 */
export const ETCD_STATE: string = `bash -c 'exec 3<>/dev/tcp/127.0.0.1/2381 && printf "GET /metrics HTTP/1.0\\r\\n\\r\\n" >&3 && cat <&3' 2>/dev/null | grep -E '^etcd_server_(has_leader|is_learner) ' || true`

/**
 * Whether etcd has a leader there, which it has only with more than half of its members, and whether the server still copies
 * the data. Nothing when etcd does not run
 * @param output of ETCD_STATE
 */
export function etcdState(output: string): { leader?: boolean, learner?: boolean } {
    const of = (name: string): boolean | undefined => {
        const value: string | undefined = output.match(new RegExp(`^etcd_server_${name} (\\d)`, 'm'))?.[1]
        return value === undefined ? undefined : value === '1'
    }
    const [leader, learner]: (boolean | undefined)[] = [of('has_leader'), of('is_learner')]
    return {...leader === undefined ? {} : {leader: leader}, ...learner === undefined ? {} : {learner: learner}}
}

/**
 * What takes a node out of its role before it gets the other one. Its containers go on, as do its images, its volumes and the
 * password it has with the servers: the Node stays the same one. The database of a server goes, once it has left etcd: k3s would
 * join again with it
 * @param to the new role
 */
export function leaveRole(to: NodeRole): string[] {
    const former: string = SERVICES[to === 'server' ? 'agent' : 'server']
    return [
        `systemctl disable --now ${former} >/dev/null 2>&1 || true`,
        `rm -rf /etc/systemd/system/${former}.service /etc/systemd/system/${former}.service.env /etc/systemd/system/${former}.service.d`,
        //It would take off k3s as a whole
        `rm -f /usr/local/bin/${former}-uninstall.sh`,
        //With the database go the keys of the whole cluster
        ...to === 'agent' ? ['rm -rf /var/lib/rancher/k3s/server /etc/rancher/k3s/k3s.yaml'] : [],
        'systemctl daemon-reload'
    ]
}

/**
 * The version in what "k3s --version" prints, undefined when there is none
 * @param output
 */
export function installedVersion(output: string): string | undefined {
    return output.match(/^k3s version (v\S+)/m)?.[1]
}
