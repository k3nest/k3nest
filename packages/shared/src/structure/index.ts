import type {Finding, NodeRole, StepCode, StructureChange} from '../index.js'

/**
 * A node, as far as the structure of the cluster goes
 */
export interface Member {
    name: string
    role: NodeRole
}

/**
 * What the cluster would be after a set of changes
 */
export interface Outcome {
    servers: number
    nodes: number
}

/**
 * When a change is carried out. What is new comes first, then what moves the servers, and what takes something away comes last:
 * at no time is there no server, and the pods that have to move find the new nodes
 * @param change
 * @param roleOf the role a node has now
 */
export function stageOf(change: StructureChange, roleOf: (name: string) => NodeRole | undefined): number {
    switch (change.do) {
        case 'add':
            return change.role === 'server' ? 0 : 1
        case 'join':
            return change.machine.role === 'server' ? 0 : 1
        case 'role':
            return change.role === 'server' ? 2 : 3
        case 'resize':
            return 4
        case 'remove':
            return roleOf(change.node) === 'server' ? 6 : 5
    }
}

/**
 * The changes in the order in which they are carried out: their places in the list that was sent, by stage
 * @param changes
 * @param nodes
 */
export function stagesOf(changes: readonly StructureChange[], nodes: readonly Member[]): number[][] {
    const roleOf = (name: string): NodeRole | undefined => nodes.find((node: Member): boolean => node.name === name)?.role
    const stages: number[][] = []
    changes.forEach((change: StructureChange, index: number): void => void (stages[stageOf(change, roleOf)] ??= []).push(index))
    return stages.filter((stage: number[] | undefined): boolean => !!stage)
}

/**
 * Whether a change brings a server that is not there yet
 * @param change
 */
export function bringsServer(change: StructureChange): boolean {
    return change.do === 'join' ? change.machine.role === 'server' : (change.do === 'add' || change.do === 'role') && change.role === 'server'
}

/**
 * Whether a change is a new agent. They are installed side by side; everything else is done one after the other
 * @param change
 */
export function isAgent(change: StructureChange): boolean {
    return (change.do === 'add' || change.do === 'join') && !bringsServer(change)
}

/**
 * What is left once everything is done
 * @param changes
 * @param nodes
 */
export function outcomeOf(changes: readonly StructureChange[], nodes: readonly Member[]): Outcome {
    const roles: Map<string, NodeRole> = new Map(nodes.map(({name, role}: Member): [string, NodeRole] => [name, role]))
    let added: number = 0
    let servers: number = 0
    for (const change of changes) {
        if (change.do === 'remove') roles.delete(change.node)
        else if (change.do === 'role' && roles.has(change.node)) roles.set(change.node, change.role)
        else if (change.do === 'add' || change.do === 'join') {
            const count: number = change.do === 'add' ? change.count : 1
            added += count
            if (bringsServer(change)) servers += count
        }
    }
    return {servers: servers + [...roles.values()].filter((role: NodeRole): boolean => role === 'server').length, nodes: added + roles.size}
}

/**
 * What keeps a set of changes from being carried out, whatever its parts say
 * @param changes
 * @param nodes
 */
export function conflictsOf(changes: readonly StructureChange[], nodes: readonly Member[]): Finding[] {
    const findings: Finding[] = []
    const twice = (names: string[]): string[] => [...new Set(names.filter((name: string, index: number): boolean => names.indexOf(name) !== index))]
    for (const node of twice(changes.flatMap((change: StructureChange): string[] => 'node' in change ? [change.node] : []))) findings.push({code: 'NODE_TWICE', level: 'blocker', group: 'cluster', params: {node: node}})
    for (const name of twice(changes.flatMap((change: StructureChange): string[] => change.do === 'join' ? [change.machine.name] : []))) findings.push({code: 'NAME_TAKEN', level: 'blocker', group: 'name', params: {name: name}})
    const {servers, nodes: left} = outcomeOf(changes, nodes)
    if (left && !servers) findings.push({code: 'NO_SERVER_LEFT', level: 'blocker', group: 'cluster'})
    return findings
}

/**
 * An IPv4 range, of a length between two
 */
function range(from: number, to: number): RegExp {
    const lengths: string = Array.from({length: to - from + 1}, (_: unknown, position: number): number => from + position).join('|')
    return new RegExp(`^(25[0-5]|2[0-4]\\d|1?\\d?\\d)(\\.(25[0-5]|2[0-4]\\d|1?\\d?\\d)){3}/(${lengths})$`)
}

/**
 * The addresses of the pods, of which each node takes a /24, and those of the services
 */
export const POD_RANGE: RegExp = range(8, 22)

export const SERVICE_RANGE: RegExp = range(12, 24)

/**
 * The steps after which there is no way back: a server has left etcd, a disk is deleted, a node is unregistered where there is
 * no disk to delete, a role is changed, a server has forgotten the others, a claim has another volume
 */
const LIMITS: readonly StepCode[] = ['leaveEtcd', 'deleteDisk', 'leaveCluster', 'switchRole', 'resetEtcd', 'bindVolume']

/**
 * From which of its steps on an operation cannot be taken back; undefined when it always can
 * @param steps all of them
 */
export function limitOf(steps: readonly StepCode[]): StepCode | undefined {
    return LIMITS.find((limit: StepCode): boolean => steps.includes(limit))
}
