import type {KubeObject} from '../health/index.js'
import {addressOf, DAY, iso, mark, MINUTE, SECOND, uidOf} from './objects.js'

export type NodeState = 'ready' | 'lost' | 'notReady' | 'pressure' | 'joining' | 'cordoned'

/**
 * Make a node as k3s in a virtual machine of k3nest is one. The first is the server
 * @param name
 * @param state
 * @param now
 * @param size how many pods it takes, and its memory in GiB
 * @param lost when it was given up, if it was
 */
export function nodeOf(name: string, state: NodeState, now: number, size: { pods: number, memory: number }, lost: number = now - 4 * MINUTE): KubeObject {
    const first: boolean = name === 'node1'
    const created: number = state === 'joining' ? now - 50 * SECOND : now - 412 * DAY
    const resources: object = {cpu: String(size.memory / 2), 'ephemeral-storage': '40470732Ki', memory: `${size.memory * 2 ** 20 - 260752}Ki`, pods: String(size.pods)}
    const node: KubeObject = {
        metadata: {
            name: name, uid: uidOf(`Node/${name}`), creationTimestamp: iso(created),
            labels: {
                'kubernetes.io/arch': 'arm64', 'kubernetes.io/hostname': name, 'kubernetes.io/os': 'linux', 'node.kubernetes.io/instance-type': 'k3s',
                ...(first ? {'node-role.kubernetes.io/control-plane': 'true', 'node-role.kubernetes.io/etcd': 'true'} : {})
            },
            annotations: {'k3s.io/hostname': name, 'k3s.io/internal-ip': addressOf(name)}
        },
        spec: {podCIDR: `10.42.${Number(name.replace(/\D/g, '')) - 1}.0/24`, providerID: `k3s://${name}`},
        status: {
            addresses: [{type: 'InternalIP', address: addressOf(name)}, {type: 'Hostname', address: name}],
            allocatable: resources,
            capacity: resources,
            conditions: [
                ['MemoryPressure', 'False', 'KubeletHasSufficientMemory', 'kubelet has sufficient memory available'],
                ['DiskPressure', 'False', 'KubeletHasNoDiskPressure', 'kubelet has no disk pressure'],
                ['PIDPressure', 'False', 'KubeletHasSufficientPID', 'kubelet has sufficient PID available'],
                ['Ready', 'True', 'KubeletReady', 'kubelet is posting ready status']
            ].map(([type, status, reason, message]: string[]): object => ({
                type: type, status: status, reason: reason, message: message, lastHeartbeatTime: iso(now - 20 * SECOND), lastTransitionTime: iso(created + 20 * SECOND)
            })),
            nodeInfo: {
                architecture: 'arm64', containerRuntimeVersion: 'containerd://2.2.1-k3s1', kernelVersion: '6.8.0-90-generic', kubeletVersion: 'v1.37.3+k3s1',
                operatingSystem: 'linux', osImage: 'Ubuntu 24.04.3 LTS'
            }
        }
    }
    if (state === 'lost') {
        for (const type of ['MemoryPressure', 'DiskPressure', 'PIDPressure', 'Ready']) mark(node, type, 'Unknown', lost, {reason: 'NodeStatusUnknown', message: 'Kubelet stopped posting node status.'})
        node.spec.taints = ['NoSchedule', 'NoExecute'].map((effect: string): object => ({key: 'node.kubernetes.io/unreachable', effect: effect, timeAdded: iso(lost)}))
    }
    if (state === 'notReady') mark(node, 'Ready', 'False', now - 3 * MINUTE, {reason: 'KubeletNotReady', message: 'container runtime is down'})
    if (state === 'joining') mark(node, 'Ready', 'False', created, {reason: 'KubeletNotReady', message: 'container runtime network not ready: NetworkReady=false reason:NetworkPluginNotReady message:Network plugin returns error: cni plugin not initialized'})
    if (state === 'pressure') mark(node, 'DiskPressure', 'True', now - 48 * MINUTE, {reason: 'KubeletHasDiskPressure', message: 'kubelet has disk pressure'})
    if (state === 'cordoned') {
        node.spec.unschedulable = true
        node.spec.taints = [{key: 'node.kubernetes.io/unschedulable', effect: 'NoSchedule', timeAdded: iso(now - 20 * MINUTE)}]
    }
    return node
}
