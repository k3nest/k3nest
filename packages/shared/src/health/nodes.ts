import {because, type Judgement} from './reasons.js'
import {conditionOf, createdOf, MINUTE, timeOf, type Condition} from './kube.js'
import type {NodeDuty} from '../index.js'
import type {KubeObject} from './types.js'

/**
 * How long a new node may take to become ready
 */
const JOINING: number = 5 * MINUTE

const PRESSURES: [string, string][] = [['MemoryPressure', 'memory'], ['DiskPressure', 'disk'], ['PIDPressure', 'processes']]

/**
 * Judge a node by what Kubernetes knows of it. What k3nest knows (its virtual machine, the installation) comes on top
 * @param node
 * @param now
 */
export function judgeNode(node: KubeObject, now: number): Judgement {
    const name: string = node.metadata.name
    const ready: Condition | undefined = conditionOf(node, 'Ready')
    if (ready?.status !== 'True') {
        const created: string | undefined = createdOf(node)
        if (now - timeOf(created) < JOINING) return {mark: 'progress', reason: because('nodeJoining', {node: name}, ready?.message), since: created}
        //Unknown is written by the cluster when the node is silent, False by the node itself
        return {
            mark: 'failed',
            reason: because(ready?.status === 'False' ? 'nodeNotReady' : 'nodeLost', {node: name}, ready?.message),
            since: ready?.lastTransitionTime
        }
    }
    for (const [type, resource] of PRESSURES) {
        const pressure: Condition | undefined = conditionOf(node, type)
        if (pressure?.status !== 'True') continue
        return {mark: 'warning', reason: because('nodePressure', {node: name, resource: resource}, pressure.message), since: pressure.lastTransitionTime}
    }
    if (node.spec?.unschedulable) return {mark: 'idle', reason: because('cordoned', {node: name})}
    return {mark: 'ok'}
}

const ROLE: string = 'node-role.kubernetes.io/'

/**
 * What Kubernetes itself puts on a node that has trouble or is new: that is a state, and goes by
 */
const PASSING: readonly string[] = ['node.kubernetes.io/', 'node.cloudprovider.kubernetes.io/']

/**
 * What a node does in the cluster, by its marks. One that is closed to new pods has no workloads to take
 * @param node
 */
export function dutiesOf({metadata: {labels = {}}, spec}: KubeObject): NodeDuty[] {
    const has = (...names: string[]): boolean => names.some((name: string): boolean => labels[`${ROLE}${name}`] !== undefined)
    const tainted: boolean = ((spec?.taints ?? []) as { key: string, effect: string }[])
        .some(({key, effect}): boolean => effect !== 'PreferNoSchedule' && !PASSING.some((prefix: string): boolean => key.startsWith(prefix)))
    return [
        ...has('control-plane', 'master') ? ['controlPlane' as const] : [],
        ...has('etcd') ? ['etcd' as const] : [],
        ...spec?.unschedulable ? [] : [tainted ? 'tainted' as const : 'workloads' as const]
    ]
}
