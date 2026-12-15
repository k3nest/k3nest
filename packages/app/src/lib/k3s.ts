import type {Architecture} from 'shared'
import type {ClusterSpec} from '../components/ClusterSpec.js'
import type {NodeRecord} from './nodes.js'

/**
 * The names of the files of a k3s release, by architecture. The images are the ones k3s itself runs (CoreDNS…) and
 * the one of Traefik: with them a node is installed without the internet
 */
export const RELEASE_FILES: Record<Architecture, { binary: string, images: string, sums: string }> = {
    x86_64: {binary: 'k3s', images: 'k3s-airgap-images-amd64.tar.zst', sums: 'sha256sum-amd64.txt'},
    aarch64: {binary: 'k3s-arm64', images: 'k3s-airgap-images-arm64.tar.zst', sums: 'sha256sum-arm64.txt'}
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
 * @param server the node the agents join
 * @param tokens
 */
export function k3sConfiguration(spec: ClusterSpec, node: NodeRecord, server: NodeRecord, tokens: ClusterTokens): string {
    const lines: string[] = [
        `node-ip: "${spec.nodeAddress(node.vm.slot)}"`,
        'node-label:',
        `  - "${BALANCER_LABEL}"`
    ]
    if (node.role === 'server') lines.push(
        `token: "${tokens.server}"`,
        `agent-token: "${tokens.agent}"`,
        `cluster-cidr: "${spec.podRange}"`,
        `service-cidr: "${spec.serviceRange}"`,
        'tls-san:',
        `  - "${node.name}.${spec.netDomain}"`,
        'write-kubeconfig-mode: "0600"',
        //Which ingress controller there is, and whether, is for the people who run the cluster (the user's decision, 2026-12-14). Its chart
        //and its image are still on the nodes: the pages install it from there. The ports are opened by ServiceLB, which stays
        'disable:',
        '  - "traefik"'
    )
    else lines.push(`token: "${tokens.agent}"`, `server: "https://${spec.nodeAddress(server.vm.slot)}:6443"`)
    return `${lines.join('\n')}\n`
}

/**
 * The version in what "k3s --version" prints, undefined when there is none
 * @param output
 */
export function installedVersion(output: string): string | undefined {
    return output.match(/^k3s version (v\S+)/m)?.[1]
}
