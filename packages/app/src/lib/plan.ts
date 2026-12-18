import {createHash} from 'node:crypto'
import {type Finding, LEFT_OUT, type NodeRole, type Operation, type Plan, type StepCode} from 'shared'
import type {KubeObject} from 'shared/health'
import {budgetsOf, claimsOf, controllerOf, hasScratchData, isReady, livesOn, sortPods, withoutRoom} from './drain.js'
import {bytesOf} from './capacity.js'
import {isLeftOut, isVm, type MachineSize, type NodeRecord} from './nodes.js'
import {hasReached} from './operations.js'
import {sortClaims} from './volumes.js'

/**
 * What installs a node that has a place in the list
 * @param founds whether it makes the cluster: every other node waits for a server to join
 */
export function installationSteps(founds: boolean): StepCode[] {
    return ['prepare', 'start', 'reach', 'copy', ...(founds ? [] : ['waitServer' as const]), 'install', 'waitReady', 'sync']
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
     * Of a server: whether there is no other one that is installed, and whether there are other nodes at all
     */
    lastServer?: boolean
    others?: boolean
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
        /**
         * Where it matters what becomes of them
         */
        claims?: KubeObject[]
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
    const last: Plan | undefined = planLastServer(facts)
    if (last) return last
    if (facts.node.kind === 'external') return planExternalRemoval(facts)
    const {kind, node, kubernetes, busy} = facts
    const findings: Finding[] = busy ? [busy] : []
    const rebuilt: StepCode[] = kind === 'node.rebuild' ? installationSteps(false) : ['forget']
    const end: StepCode[] = ['deleteDisk', ...rebuilt]
    //What counts is what Kubernetes says, not our record: a node that has failed here may have joined later
    const known: KubeObject | undefined = kubernetes?.nodes.find(({metadata}: KubeObject): boolean => metadata.name === node.name)
    if (!facts.cluster || kubernetes && !known) {
        findings.push({code: 'NOT_IN_CLUSTER', level: 'ok', group: 'cluster', params: {node: node.name}})
        return finish(kind, node.name, findings, ['powerOff', ...end])
    }
    if (!kubernetes) {
        findings.push(silent(node))
        return finish(kind, node.name, findings, ['powerOff', 'leaveCluster', ...end])
    }
    if (node.installation === 'pending' && !isLeftOut(node)) findings.push({code: 'JOINED_LATER', level: 'note', group: 'cluster', params: {node: node.name}})
    findings.push(...contentOf(facts, kubernetes), ...claimsLeft(facts, kubernetes))
    if (!facts.alive) findings.push({code: 'NODE_SILENT', level: 'loss', group: 'cluster', allow: 'unreachable', params: {node: node.name}})
    return finish(kind, node.name, findings, [...leaving(facts), 'powerOff', 'leaveCluster', ...end])
}

/**
 * The only server: while there are other nodes it stays, as they are nothing without it. As the last node it goes, and the
 * cluster with it. One that was never finished is made again like any node
 */
function planLastServer({kind, node, busy, lastServer, others}: RemovalFacts): Plan | undefined {
    if (node.role !== 'server' || !lastServer) return undefined
    const findings: Finding[] = busy ? [busy] : []
    const gone: StepCode[] = node.kind === 'vm' ? ['powerOff', 'deleteDisk'] : ['leaveTailnet']
    if (kind === 'node.rebuild' && node.kind === 'vm' && node.installation === 'pending') return finish(kind, node.name, findings, [...gone, ...installationSteps(true)])
    if (kind === 'node.rebuild' || others) {
        findings.push({code: 'ONLY_SERVER', level: 'blocker', group: 'cluster', params: {node: node.name}})
        return finish(kind, node.name, findings, [...gone, 'forget'])
    }
    if (node.installation === 'complete') findings.push({code: 'CLUSTER_LOST', level: 'loss', group: 'cluster', allow: 'cluster', params: {node: node.name}})
    return finish(kind, node.name, findings, [...gone, 'forget'])
}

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
    //Who has the machine has the cluster: the token of the servers, its authorities and all its data
    if (node.role === 'server' && (node.installation === 'complete' || isLeftOut(node))) findings.push({code: 'MACHINE_HOLDS_CLUSTER', level: 'warning', group: 'machine', params: {node: node.name}})
    if (!facts.cluster || kubernetes && !kubernetes.nodes.some(({metadata}: KubeObject): boolean => metadata.name === node.name)) {
        findings.push({code: 'NOT_IN_CLUSTER', level: 'ok', group: 'cluster', params: {node: node.name}})
        return finish(kind, node.name, findings, end)
    }
    if (!kubernetes) {
        findings.push(silent(node))
        return finish(kind, node.name, findings, ['leaveCluster', ...end])
    }
    //Nothing is deleted there: what is on its disk is lost to the cluster only
    findings.push(...contentOf(facts, kubernetes).map((finding: Finding): Finding => finding.code === 'VOLUMES_LOST' ? {...finding, code: 'VOLUMES_LEFT'} : finding))
    if (!facts.alive) findings.push({code: 'NODE_SILENT', level: 'loss', group: 'cluster', allow: 'unreachable', params: {node: node.name}})
    return finish(kind, node.name, findings, [...leaving(facts), 'leaveCluster', ...end])
}

/**
 * Nobody can say what runs on a node. An agent may go all the same. A server may not: whether it is out of etcd cannot be seen,
 * and the others would be left without a majority
 */
function silent({name, role}: NodeRecord): Finding {
    return role === 'server' ? {code: 'SERVER_API_SILENT', level: 'blocker', group: 'cluster', params: {node: name}}
        : {code: 'API_DOWN', level: 'loss', group: 'cluster', allow: 'clusterDown', params: {node: name}}
}

/**
 * What comes before a node goes off. A server leaves etcd while it still runs: of two, the one that is left has no majority
 * once the other is just off, and the whole cluster stands still (seen, 2026-12-15)
 */
function leaving({node, alive}: RemovalFacts): StepCode[] {
    return ['cordon', ...(alive ? ['drain' as const] : []), ...(node.role === 'server' ? ['leaveEtcd' as const] : [])]
}

/**
 * What is known of a node that is to get another role or another size
 */
export interface ChangeFacts {
    node: NodeRecord
    /**
     * Why it cannot be done now, such as another operation
     */
    busy?: Finding
    /**
     * What Kubernetes says; undefined when it does not answer
     */
    kubernetes?: RemovalFacts['kubernetes']
    /**
     * Whether the node answers
     */
    alive: boolean
    /**
     * How many servers are installed
     */
    servers: number
}

/**
 * What another role would do to a node. It stays in the cluster, and its containers go on: only k3s starts again
 * @param facts
 * @param role
 * @param replaced whether the same set of changes makes another server before
 */
export function planRole({node, busy, kubernetes, alive, servers}: ChangeFacts, role: NodeRole, replaced: boolean): Plan {
    const findings: Finding[] = busy ? [busy] : []
    const params: Finding['params'] = {node: node.name}
    const blocker = (code: string): void => void findings.push({code: code, level: 'blocker', group: 'cluster', params: params})
    if (node.installation !== 'complete') blocker('NODE_NOT_INSTALLED')
    else if (node.role === role) blocker('ROLE_SAME')
    else if (!kubernetes) blocker('API_SILENT')
    else if (!alive) blocker('NODE_NOT_ANSWERING')
    if (node.role === 'server' && role === 'agent' && servers < 2 && !replaced) blocker('ONLY_SERVER')
    findings.push({code: 'ROLE_RESTARTS', level: 'note', group: 'cluster', params: params})
    return finish('node.role', `${node.name} ${role}`, findings, [...(role === 'agent' ? ['leaveEtcd' as const] : []), 'switchRole', 'waitReady'])
}

/**
 * What another size would do to a node: it goes off and starts again. Its pods move to the other nodes before, where there are
 * any; what nothing makes again stays, and goes on when the node is back. Nothing is lost
 * @param facts
 * @param to
 * @param room what the host says about it
 */
export function planResize({node, busy, kubernetes, alive, servers}: ChangeFacts, to: MachineSize, room: Finding[]): Plan {
    const findings: Finding[] = busy ? [busy] : []
    const blocker = (code: string, params: Finding['params'] = {node: node.name}): void => void findings.push({code: code, level: 'blocker', group: 'machine', params: params})
    const subject: string = `${node.name} ${JSON.stringify(to)}`
    if (!isVm(node)) {
        blocker('EXTERNAL_NO_RESIZE')
        return finish('node.resize', subject, findings, [])
    }
    const {cpus, memory, disk} = node.vm
    if (node.installation !== 'complete') blocker('NODE_NOT_INSTALLED')
    if (bytesOf(to.disk) < bytesOf(disk)) blocker('DISK_SHRINKS', {node: node.name, from: disk, to: to.disk})
    else if (to.cpus === cpus && to.memory === memory && bytesOf(to.disk) === bytesOf(disk)) blocker('SIZE_SAME')
    findings.push(...room)
    const others: boolean = !!kubernetes?.nodes.some((other: KubeObject): boolean => other.metadata.name !== node.name && isReady(other) && !other.spec?.unschedulable)
    const drained: boolean = alive && others
    findings.push({code: 'NODE_RESTARTS', level: 'note', group: 'cluster', params: {node: node.name}})
    //etcd needs more than half of the servers
    if (alive && node.role === 'server' && servers < 3) findings.push({code: 'API_PAUSES', level: 'warning', group: 'cluster', params: {node: node.name}})
    if (kubernetes && drained) findings.push(...contentOf({node: node} as RemovalFacts, kubernetes).filter(({code}: Finding): boolean => ['PODS_MOVE', 'PODS_SCRATCH', 'PODS_WITHOUT_ROOM', 'BUDGET_BLOCKS', 'BUDGETS_OVERLAP'].includes(code)))
    return finish('node.resize', subject, findings, [...(drained ? ['cordon' as const, 'drain' as const] : []), 'powerOff', 'resize', 'start', 'reach', 'waitReady'])
}

/**
 * What draining a node would do: its pods go to the other nodes, and no new ones come until somebody lets them. The node stays as it is,
 * and so does what is kept on its disk: a pod that needs it waits for the node
 * @param facts with the volumes
 */
export function planDrain({node, busy, kubernetes, alive}: ChangeFacts): Plan {
    const findings: Finding[] = busy ? [busy] : []
    const blocker = (code: string): void => void findings.push({code: code, level: 'blocker', group: 'cluster', params: {node: node.name}})
    if (node.installation !== 'complete') blocker('NODE_NOT_INSTALLED')
    else if (!kubernetes) blocker('API_SILENT')
    else if (!alive) blocker('NODE_NOT_ANSWERING')
    if (kubernetes) findings.push(...contentOf({node: node} as RemovalFacts, kubernetes).map(({allow, ...finding}: Finding): Finding =>
        finding.code === 'VOLUMES_LOST' ? {...finding, code: 'VOLUMES_WAIT', level: 'warning'}
            //Those of DaemonSets and the static ones go on there
            : finding.code === 'PODS_STAY' ? {...finding, code: 'PODS_GO_ON'}
                : {...finding, ...(allow ? {allow: allow} : {})}))
    return finish('node.drain', node.name, findings, ['cordon', 'drain'])
}

/**
 * Whether etcd may count a node among its members: it is a server, or becomes one at this moment. One that has only a place in
 * the list, or has left, is none
 * @param node
 * @param operation what is being done to it
 */
export function mayBeMember({role, installation, failure}: NodeRecord, operation: Operation | undefined): boolean {
    //One that is built again leaves first, and joins as a new one later
    if (operation?.steps.some(({code, state}): boolean => code === 'leaveEtcd' && state === 'done') && !hasReached(operation, 'install')) return false
    if (role === 'agent') return operation?.kind === 'node.role' && hasReached(operation, 'switchRole')
    if (installation === 'complete') return true
    return failure?.code !== LEFT_OUT && !operation?.steps.some(({code, state}): boolean => code === 'install' && state === 'pending')
}

/**
 * What is known when the cluster is to go on with one of its servers
 */
export interface RecoveryFacts {
    node: NodeRecord
    /**
     * Whether it is an installed server that has not left etcd
     */
    member: boolean
    /**
     * The other ones etcd may count, and whether the machine of each runs; undefined of one that is not ours
     */
    others: { node: NodeRecord, running?: boolean }[]
    /**
     * What is being done to all of them, and would be given up
     */
    operations: Operation[]
    /**
     * A recovery that is not over, on any server: nothing is recovered beside it
     */
    recovering?: Operation
    /**
     * Whether the API answers at any server
     */
    answers: boolean
    /**
     * Whether it has been silent for long enough: a cluster that starts is silent too. In minutes
     */
    patience: number
    silent: boolean
    /**
     * What etcd says of itself on the server, undefined when the server cannot be entered
     */
    etcd?: { leader?: boolean, learner?: boolean }
}

/**
 * What it would do to go on with one server alone: etcd has lost more than half of its members, and does nothing until they are
 * back. If they never are, it is told to forget them. They are no part of the cluster any more then, whatever they still have
 * @param facts
 */
export function planRecovery({node, member, others, operations, recovering, answers, patience, silent, etcd}: RecoveryFacts): Plan {
    const findings: Finding[] = []
    const params: NonNullable<Finding['params']> = {node: node.name}
    const add = (code: string, level: Finding['level'], more: Partial<Finding> = {}): void => void findings.push({code: code, level: level, group: 'cluster', params: params, ...more})
    if (recovering) add('NODE_BUSY', 'blocker', {params: {node: recovering.node ?? '', operation: recovering.id, kind: recovering.kind}})
    else if (!member) add('RECOVER_NOT_SERVER', 'blocker')
    //etcd has a leader only with more than half of its members: whatever is wrong then, this does not help
    else if (answers || etcd?.leader) add('RECOVER_NOT_NEEDED', 'blocker')
    else if (!silent) add('RECOVER_TOO_EARLY', 'blocker', {params: {minutes: patience}})
    else if (!etcd) add('NODE_NOT_ANSWERING', 'blocker')
    else if (etcd.learner) add('RECOVER_INCOMPLETE', 'blocker')
    const off: string[] = others.filter(({node: {kind, installation}, running}): boolean => kind === 'vm' && installation === 'complete' && !running).map(({node: {name}}): string => name)
    if (off.length) add('RECOVER_START_INSTEAD', 'warning', {params: {nodes: off.join(', ')}})
    if (others.length) add('SERVERS_LEFT_OUT', 'loss', {
        allow: 'servers',
        params: {...params, count: others.length},
        items: others.map(({node: {name, kind}, running}): NonNullable<Finding['items']>[number] => ({name: name, detail: {code: kind === 'external' ? 'SERVER_OUTSIDE' : running ? 'SERVER_ON' : 'SERVER_OFF'}}))
    })
    //Of two servers each has all that was ever confirmed. Of more, others may have had the last of it
    if (others.length > 1) add('RECOVER_LAST_WRITES', 'loss', {allow: 'writes'})
    //Machines elsewhere that have the majority may go on without us: that they do not answer here says nothing
    const outside: string[] = others.filter(({node: {kind}}): boolean => kind === 'external').map(({node: {name}}): string => name)
    if (outside.length > (others.length + 1) / 2) add('RECOVER_SPLITS', 'loss', {allow: 'split', params: {nodes: outside.join(', ')}})
    for (const {node: name, kind} of operations) add('OPERATION_GIVEN_UP', 'note', {params: {node: name ?? '', kind: kind}})
    add('ROLE_RESTARTS', 'note')
    return finish('cluster.recover', node.name, findings, [...(others.some(({node: other}): boolean => isVm(other)) ? ['stopServers' as const] : []), 'resetEtcd', 'waitReady'])
}

/**
 * What runs on a node and what is kept there
 */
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
        .filter((pod: KubeObject): boolean => claimsOf(pod).includes(`${spec?.claimRef?.namespace}/${spec?.claimRef?.name}`))
        .map((pod: KubeObject): string => controllerOf(pod)?.name ?? pod.metadata.name))]
    add('VOLUMES_LOST', 'loss', 'volumes', lost.map((volume: KubeObject): NonNullable<Finding['items']>[number] => ({
        name: volume.spec?.claimRef?.name ?? volume.metadata.name,
        ...(volume.spec?.claimRef ? {namespace: volume.spec.claimRef.namespace as string} : {}),
        detail: {code: 'VOLUME', params: {volume: volume.metadata.name, size: String(volume.spec?.capacity?.storage ?? '?'), usedBy: usersOf(volume).join(', ')}}
    })), 'localVolumes')
    add('PODS_SCRATCH', 'warning', 'pods', move.filter(hasScratchData).map(itemOf))
    const claims: Set<string> = new Set(lost.map(({spec}: KubeObject): string => `${spec?.claimRef?.namespace}/${spec?.claimRef?.name}`))
    const tied = (pod: KubeObject): boolean => claimsOf(pod).some((claim: string): boolean => claims.has(claim))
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
 * What becomes of the claims for volumes that go with the disk
 */
function claimsLeft({node: {name}}: RemovalFacts, {volumes, claims = []}: NonNullable<RemovalFacts['kubernetes']>): Finding[] {
    const {renewed, kept} = sortClaims(claims, volumes.filter((volume: KubeObject): boolean => livesOn(volume, name)))
    const told = (code: string, level: Finding['level'], all: KubeObject[]): Finding[] => all.length ? [{code: code, level: level, group: 'volumes', params: {node: name, count: all.length}, items: all.map(itemOf)}] : []
    return [...told('CLAIMS_RENEWED', 'note', renewed), ...told('CLAIMS_STAY', 'warning', kept)]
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
