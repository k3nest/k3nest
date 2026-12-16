import {createHash} from 'node:crypto'
import type {Finding, Plan, StepCode} from 'shared'
import type {KubeObject} from 'shared/health'
import {budgetsOf, controllerOf, hasScratchData, isReady, livesOn, sortPods, withoutRoom} from './drain.js'
import type {NodeRecord} from './nodes.js'

/**
 * What installs a node that has a place in the list
 * @param node
 */
export function installationSteps(node: Pick<NodeRecord, 'role'>): StepCode[] {
    return ['prepare', 'start', 'reach', 'copy', ...(node.role === 'agent' ? ['waitServer' as const] : []), 'install', 'waitReady', 'sync']
}

/**
 * What is known of a node that is to be removed or rebuilt
 */
export interface RemovalFacts {
    kind: 'node.remove' | 'node.rebuild'
    node: NodeRecord
    /**
     * Whether there is a cluster: its server is installed
     */
    cluster: boolean
    /**
     * Whether it is the only agent
     */
    lastAgent: boolean
    /**
     * Why it cannot be done now, such as another operation
     */
    busy?: Finding
    /**
     * What Kubernetes says; undefined when it does not answer
     */
    kubernetes?: {
        nodes: KubeObject[]
        pods: KubeObject[]
        volumes: KubeObject[]
        budgets: KubeObject[]
    }
    /**
     * Whether the kubelet of the node answers: without it, pods never finish ending
     */
    alive: boolean
}

const keyOf = ({metadata: {name, namespace}}: KubeObject): string => `${namespace}/${name}`

const itemOf = ({metadata: {name, namespace}}: KubeObject): { name: string, namespace?: string } => ({name: name, ...(namespace ? {namespace: namespace} : {})})

/**
 * What would happen to a node, and to what runs on it
 * @param facts
 */
export function planRemoval(facts: RemovalFacts): Plan {
    if (facts.node.kind === 'external') return planExternalRemoval(facts)
    const {kind, node, kubernetes, busy} = facts
    const findings: Finding[] = busy ? [busy] : []
    const rebuilt: StepCode[] = kind === 'node.rebuild' ? installationSteps(node) : ['forget']
    const end: StepCode[] = ['deleteDisk', ...rebuilt]
    if (node.role === 'server' && (kind === 'node.remove' || node.installation === 'complete')) {
        findings.push({code: 'ONLY_SERVER', level: 'blocker', group: 'cluster', params: {node: node.name}})
        return finish(kind, node.name, findings, ['powerOff', ...end])
    }
    //What counts is what Kubernetes says, not our record: a node that has failed here may have joined later
    const known: KubeObject | undefined = kubernetes?.nodes.find(({metadata}: KubeObject): boolean => metadata.name === node.name)
    if (!facts.cluster || kubernetes && !known) {
        findings.push({code: 'NOT_IN_CLUSTER', level: 'ok', group: 'cluster', params: {node: node.name}})
        return finish(kind, node.name, findings, ['powerOff', ...end])
    }
    if (facts.lastAgent && kind === 'node.remove') findings.push({code: 'LAST_AGENT', level: 'warning', group: 'cluster', params: {node: node.name}})
    if (!kubernetes) {
        findings.push({code: 'API_DOWN', level: 'loss', group: 'cluster', allow: 'clusterDown', params: {node: node.name}})
        return finish(kind, node.name, findings, ['powerOff', 'leaveCluster', ...end])
    }
    if (node.installation === 'pending') findings.push({code: 'JOINED_LATER', level: 'note', group: 'cluster', params: {node: node.name}})
    findings.push(...contentOf(facts, kubernetes))
    if (!facts.alive) findings.push({code: 'NODE_SILENT', level: 'loss', group: 'cluster', allow: 'unreachable', params: {node: node.name}})
    return finish(kind, node.name, findings, ['cordon', ...(facts.alive ? ['drain' as const] : []), 'powerOff', 'leaveCluster', ...end])
}

/**
 * What runs on a node and what is kept there
 */
/**
 * An external node is removed by unregistering it, in the cluster and in the network. The machine is not ours and is not
 * touched: what k3nest put there stays, and adding it again is refused until somebody has taken that away
 */
function planExternalRemoval(facts: RemovalFacts): Plan {
    const {kind, node, kubernetes, busy} = facts
    const findings: Finding[] = busy ? [busy] : []
    if (kind === 'node.rebuild') {
        findings.push({code: 'EXTERNAL_NO_REBUILD', level: 'blocker', group: 'cluster', params: {node: node.name}})
        return finish(kind, node.name, findings, [])
    }
    const end: StepCode[] = ['leaveTailnet', 'forget']
    findings.push({code: 'MACHINE_KEEPS', level: 'note', group: 'machine', params: {node: node.name}})
    if (!facts.cluster || kubernetes && !kubernetes.nodes.some(({metadata}: KubeObject): boolean => metadata.name === node.name)) {
        findings.push({code: 'NOT_IN_CLUSTER', level: 'ok', group: 'cluster', params: {node: node.name}})
        return finish(kind, node.name, findings, end)
    }
    if (!kubernetes) {
        findings.push({code: 'API_DOWN', level: 'loss', group: 'cluster', allow: 'clusterDown', params: {node: node.name}})
        return finish(kind, node.name, findings, ['leaveCluster', ...end])
    }
    findings.push(...contentOf(facts, kubernetes))
    if (!facts.alive) findings.push({code: 'NODE_SILENT', level: 'loss', group: 'cluster', allow: 'unreachable', params: {node: node.name}})
    return finish(kind, node.name, findings, ['cordon', ...(facts.alive ? ['drain' as const] : []), 'leaveCluster', ...end])
}

function contentOf({node: {name}}: RemovalFacts, {nodes, pods, volumes, budgets}: NonNullable<RemovalFacts['kubernetes']>): Finding[] {
    const findings: Finding[] = []
    const {move, unmanaged, stay} = sortPods(pods.filter((pod: KubeObject): boolean => pod.spec?.nodeName === name))
    const add = (code: string, level: Finding['level'], group: Finding['group'], items: NonNullable<Finding['items']>, allow?: string): void => {
        if (items.length) findings.push({code: code, level: level, group: group, params: {node: name, count: items.length}, items: items, ...(allow ? {allow: allow} : {})})
    }
    add('PODS_MOVE', 'note', 'pods', move.map(itemOf))
    add('PODS_STAY', 'note', 'pods', stay.map(itemOf))
    add('PODS_UNMANAGED', 'loss', 'pods', unmanaged.map(itemOf), 'unmanaged')
    const lost: KubeObject[] = volumes.filter((volume: KubeObject): boolean => livesOn(volume, name))
    const usersOf = ({spec}: KubeObject): string[] => [...new Set(pods
        .filter((pod: KubeObject): boolean => pod.metadata.namespace === spec?.claimRef?.namespace
            && !!(pod.spec?.volumes as { persistentVolumeClaim?: { claimName: string } }[] | undefined)?.some((volume): boolean => volume.persistentVolumeClaim?.claimName === spec?.claimRef?.name))
        .map((pod: KubeObject): string => controllerOf(pod)?.name ?? pod.metadata.name))]
    add('VOLUMES_LOST', 'loss', 'volumes', lost.map((volume: KubeObject): NonNullable<Finding['items']>[number] => ({
        name: volume.spec?.claimRef?.name ?? volume.metadata.name,
        ...(volume.spec?.claimRef ? {namespace: volume.spec.claimRef.namespace as string} : {}),
        detail: {code: 'VOLUME', params: {volume: volume.metadata.name, size: String(volume.spec?.capacity?.storage ?? '?'), usedBy: usersOf(volume).join(', ')}}
    })), 'localVolumes')
    add('PODS_SCRATCH', 'warning', 'pods', move.filter(hasScratchData).map(itemOf))
    const claims: Set<string> = new Set(lost.map(({spec}: KubeObject): string => `${spec?.claimRef?.namespace}/${spec?.claimRef?.name}`))
    const tied = (pod: KubeObject): boolean => !!(pod.spec?.volumes as { persistentVolumeClaim?: { claimName: string } }[] | undefined)
        ?.some((volume): boolean => claims.has(`${pod.metadata.namespace}/${volume.persistentVolumeClaim?.claimName}`))
    const others: KubeObject[] = nodes.filter((other: KubeObject): boolean => other.metadata.name !== name && isReady(other) && !other.spec?.unschedulable)
    add('PODS_WITHOUT_ROOM', 'warning', 'pods', withoutRoom(move.filter((pod: KubeObject): boolean => !tied(pod)), others, pods).map(itemOf))
    const leaving: KubeObject[] = [...move, ...unmanaged]
    add('BUDGET_BLOCKS', 'warning', 'pods', budgets
        .filter((budget: KubeObject): boolean => budget.status?.disruptionsAllowed === 0 && leaving.some((pod: KubeObject): boolean => budgetsOf(pod, budgets).includes(budget)))
        .map((budget: KubeObject): NonNullable<Finding['items']>[number] => ({
            ...itemOf(budget),
            detail: {code: 'BUDGET', params: {ready: Number(budget.status?.currentHealthy ?? 0), needed: Number(budget.status?.desiredHealthy ?? 0)}}
        })))
    add('BUDGETS_OVERLAP', 'warning', 'pods', leaving.filter((pod: KubeObject): boolean => budgetsOf(pod, budgets).length > 1).map(itemOf))
    return findings
}

/**
 * What would be lost with the pods of a node that nothing makes again, by name
 * @param pods of the node
 */
export function unmanagedPods(pods: KubeObject[]): string[] {
    return sortPods(pods).unmanaged.map(keyOf)
}

/**
 * Make a plan of what was found
 * @param kind
 * @param subject what it is about: the node, or the size of the new ones
 * @param findings
 * @param steps
 */
export function finish(kind: Plan['kind'], subject: string, findings: Finding[], steps: StepCode[]): Plan {
    //What decides, not the numbers that change each second
    const deciding: unknown[] = findings
        .filter(({level}: Finding): boolean => ['loss', 'blocker', 'warning'].includes(level))
        .map(({code, level, allow, items}: Finding): unknown[] => [
            code,
            allow ?? '',
            level === 'loss' ? (items ?? []).map(({name, namespace}): string => `${namespace ?? ''}/${name}`).sort() : []
        ])
    return {
        kind: kind,
        hash: createHash('sha256').update(JSON.stringify([kind, subject, steps, deciding])).digest('hex').slice(0, 16),
        findings: findings,
        steps: steps,
        startable: !findings.some(({level}: Finding): boolean => level === 'blocker'),
        confirm: findings.some(({level}: Finding): boolean => level === 'loss') ? 'typed' : 'simple'
    }
}
