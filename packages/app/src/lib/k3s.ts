import type {ClusterSpec} from '../components/ClusterSpec.js'
import type {Architecture} from './machine.js'

/**
 * The names of the files of a k3s release, by architecture. The images are the ones k3s itself runs (CoreDNS, Traefik…):
 * with them a node is installed without the internet
 */
export const RELEASE_FILES: Record<Architecture, { binary: string, images: string, sums: string }> = {
    x86_64: {binary: 'k3s', images: 'k3s-airgap-images-amd64.tar.zst', sums: 'sha256sum-amd64.txt'},
    aarch64: {binary: 'k3s-arm64', images: 'k3s-airgap-images-arm64.tar.zst', sums: 'sha256sum-arm64.txt'}
}

/**
 * The k3s configuration of a node, /etc/rancher/k3s/config.yaml. It carries the cluster token
 * @param spec
 * @param index the number of the node: 1 is the server, the others are agents
 * @param token
 */
export function k3sConfiguration(spec: ClusterSpec, index: number, token: string): string {
    const common: string = `token: "${token}"\nnode-ip: "${spec.nodeAddress(index)}"\n`
    return index === 1
        ? `${common}tls-san:\n  - "${spec.nodeName(index)}.${spec.netDomain}"\nwrite-kubeconfig-mode: "0600"\n`
        : `${common}server: "https://${spec.nodeAddress(1)}:6443"\n`
}

/**
 * The version in what "k3s --version" prints, undefined when there is none
 * @param output
 */
export function installedVersion(output: string): string | undefined {
    return output.match(/^k3s version (v\S+)/m)?.[1]
}

interface Resource {
    kind: string
    metadata: { name: string }
    status?: { conditions?: { type: string, status: string }[] }
    spec?: { renewTime?: string }
}

/**
 * The nodes that are ready, by name
 * @param list what "kubectl get nodes,leases -n kube-node-lease -o json" prints
 * @param since when the virtual machines were started. After a restart the database still says Ready from before: a node
 * counts once it has renewed its lease since then
 */
export function readyNodes(list: string, since: Date): string[] {
    const {items} = JSON.parse(list) as { items: Resource[] }
    const alive: Set<string> = new Set(items
        .filter((item: Resource): boolean => item.kind === 'Lease' && new Date(item.spec?.renewTime ?? 0) >= since)
        .map((item: Resource): string => item.metadata.name))
    return items
        .filter((item: Resource): boolean => item.kind === 'Node' && alive.has(item.metadata.name)
            && !!item.status?.conditions?.some((condition): boolean => condition.type === 'Ready' && condition.status === 'True'))
        .map((item: Resource): string => item.metadata.name)
        .sort()
}
