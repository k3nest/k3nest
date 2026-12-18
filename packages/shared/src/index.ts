/**
 * What the supervisor, the UI and the k3nest command agree on. No code here may need Node.js or a browser
 */

/**
 * Why something is as it is: an error, a finding, an action that cannot be done. The words are made where they are shown,
 * from the code and its parameters, in the language of the person; raw is the original text, shown folded
 */
export interface Reason {
    code: string
    params?: Record<string, string | number>
    raw?: string
}

/**
 * What a person may do: look; also work in the namespaces opened to operators; everything
 */
export type Role = 'viewer' | 'operator' | 'administrator'

// ------------------------------------------------------------------------------------------------------------ nodes

export type NodeKind = 'vm' | 'external'

/**
 * What a node does in the cluster. One with a taint takes only the workloads that tolerate it
 */
export type NodeDuty = 'controlPlane' | 'etcd' | 'workloads' | 'tainted'

export type NodeRole = 'server' | 'agent'

export type Architecture = 'x86_64' | 'aarch64'

/**
 * Why a server is not one of the cluster any more: the cluster was recovered without it
 */
export const LEFT_OUT: string = 'E_LEFT_OUT'

/**
 * How far k3s is on a node. failed: it will not be installed until someone decides to rebuild the node
 */
export type InstallState = 'waiting' | 'copying' | 'waitingForServer' | 'installing' | 'installed' | 'failed'

export interface Permitted {
    allowed: boolean
    reason?: Reason
}

/**
 * A node, as k3nest and Kubernetes know it together
 */
export interface NodeView {
    name: string
    kind: NodeKind
    role: NodeRole
    architecture: Architecture
    address: string
    installation: InstallState
    failure?: Reason
    /**
     * null for a machine that k3nest does not own
     */
    machine: { state: 'running' | 'stopped', cpus: number, memory: number, disk: string } | null
    /**
     * A machine of somebody that joined from outside: where it was reached, its system, and its address in the network of
     * the external nodes
     */
    external?: { host: string, port: number, os: string, tailnet?: string }
    /**
     * The address a virtual machine has in the local network, for what runs on it. Not active while the container is in no network
     * that has this address
     */
    lan?: { address: string, active: boolean }
    /**
     * null while the Kubernetes API does not answer
     */
    kubernetes: {
        ready: boolean
        schedulable: boolean
        version: string
        /**
         * What the kubelet found on its machine, the memory in MiB. Of a machine that is not ours nothing else says it
         */
        capacity?: { cpus: number, memory: number }
        /**
         * As Kubernetes marks it: a server is a member of etcd only some time after it has joined
         */
        duties?: NodeDuty[]
    } | null
    /**
     * The operation running on it
     */
    operation: string | null
    can: Record<'console' | 'power' | 'rebuild' | 'remove' | 'role' | 'resize' | 'drain' | 'recover', Permitted>
}

// ------------------------------------------------------------------------------------------------------- operations

export type OperationKind = 'node.add' | 'node.join' | 'node.remove' | 'node.rebuild' | 'node.role' | 'node.resize' | 'node.start' | 'node.drain' | 'cluster.recover' | 'headscale.install' | 'volume.move'

export type OperationState = 'queued' | 'running' | 'waiting' | 'interrupted' | 'cancelling' | 'succeeded' | 'failed' | 'cancelled'

export type StepState = 'pending' | 'running' | 'done' | 'failed' | 'skipped'

/**
 * The steps of the operations, in no order. The words for them are in the UI
 */
export type StepCode =
    | 'k3sFiles' | 'prepare' | 'start' | 'reach' | 'copy' | 'waitServer' | 'install' | 'waitReady' | 'sync'
    | 'cordon' | 'drain' | 'powerOff' | 'leaveCluster' | 'deleteDisk' | 'forget'
    | 'access' | 'tailnet' | 'podTest' | 'leaveTailnet'
    | 'leaveEtcd' | 'switchRole' | 'resize'
    | 'stopServers' | 'resetEtcd'
    | 'hostCopy' | 'hostInstall' | 'hostJoin'
    | 'holdVolume' | 'stopWorkloads' | 'newVolume' | 'copyVolume' | 'compareVolume' | 'bindVolume' | 'startWorkloads' | 'releaseVolume'

export interface OperationStep {
    code: StepCode
    state: StepState
    startedAt?: string
    endedAt?: string
    progress?: { done: number, total?: number, unit: 'bytes' | 'pods' }
    /**
     * From this step on there is no way back
     */
    limit?: true
}

/**
 * Something that takes a while, and may wait for a person. All its steps are there from the start
 */
export interface Operation {
    id: string
    kind: OperationKind
    node?: string
    /**
     * The claim it is about, and the node its data goes to. The node above is the one that has it
     */
    claim?: { namespace: string, name: string, to: string }
    by: { kind: 'user', name: string } | { kind: 'command' } | { kind: 'supervisor' }
    state: OperationState
    steps: OperationStep[]
    /**
     * Why it is queued or waiting
     */
    waitingFor?: Reason
    choices?: ('continue' | 'cancel' | 'force' | 'retry' | 'restore')[]
    error?: Reason
    cancellable: boolean
    createdAt: string
    endedAt?: string
}

/**
 * Something found while an operation is prepared
 */
export interface Finding extends Reason {
    level: 'ok' | 'note' | 'warning' | 'loss' | 'blocker'
    group: 'host' | 'cluster' | 'pods' | 'volumes' | 'machine' | 'name' | 'network'
    items?: { name: string, namespace?: string, detail?: Reason }[]
    /**
     * The key of a loss, which must be accepted
     */
    allow?: string
}

/**
 * What an operation would do, shown before it starts
 */
export interface Plan {
    kind: OperationKind
    /**
     * Sent back with the order: when the situation has changed meanwhile, there is a new plan instead
     */
    hash: string
    findings: Finding[]
    steps: StepCode[]
    startable: boolean
    confirm: 'simple' | 'typed'
}

// ------------------------------------------------------------------------------------------------ external machines

/**
 * A machine as its SSH server shows itself, before anything is sent to it
 */
export interface MachineIntroduction {
    host: string
    port: number
    /**
     * Such as ssh-ed25519
     */
    algorithm: string
    /**
     * As ssh-keygen -lf shows it: SHA256:…
     */
    fingerprint: string
    /**
     * The key itself, in base64: sent back with the order, so that nothing else is trusted
     */
    key: string
}

/**
 * What the person gives to enter a machine once. It is used for the account of k3nest and then forgotten: it is in no file,
 * no log and no operation
 */
export interface MachineCredentials {
    user: string
    password?: string
    privateKey?: string
    passphrase?: string
}

/**
 * The order to add a machine
 */
export interface MachineOrder extends MachineCredentials {
    host: string
    port: number
    hostKey: string
    name: string
    role: NodeRole
}

// --------------------------------------------------------------------------------------------- the structure of the cluster

/**
 * The addresses of the cluster. They are fixed once it has a node
 */
export interface ClusterRanges {
    pods: string
    services: string
    /**
     * Of the virtual machines: an option of the container
     */
    machines: string
}

/**
 * One change of the structure of the cluster, as a person puts it together on the page
 */
export type StructureChange =
    //lan: its address in the local network, of one machine only
    | { do: 'add', role: NodeRole, count: number, cpus?: number, memory?: number, disk?: string, lan?: string }
    | { do: 'join', machine: MachineOrder }
    | { do: 'role', node: string, role: NodeRole }
    | { do: 'resize', node: string, cpus: number, memory: number, disk: string }
    | { do: 'remove', node: string }

/**
 * What a set of changes would do, in the order in which they are carried out
 */
export interface StructurePlan {
    hash: string
    /**
     * What is about the set as a whole
     */
    findings: Finding[]
    parts: {
        /**
         * Which of the changes that were sent
         */
        change: number
        nodes: string[]
        plan: Plan
    }[]
    startable: boolean
    /**
     * What has to be typed when something is lost: the name of the node it is lost with, or the number of the nodes
     */
    confirm?: string
}

/**
 * The key of a loss in a set of changes
 */
export const lossKey = (node: string, allow: string): string => `${node}/${allow}`

/**
 * The names of external nodes: as Kubernetes takes them, short, and never one of a virtual machine
 */
export const MACHINE_NAME: RegExp = /^(?!node\d+$)[a-z0-9]([-a-z0-9]{0,40}[a-z0-9])?$/

/**
 * An address to reach a machine at: a name or an IPv4 address
 */
export const MACHINE_HOST: RegExp = /^(?=.{1,253}$)([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/

// -------------------------------------------------------------------------------------------------------- connection

/**
 * A piece of data in the UI, and how much it can be trusted
 */
export interface Fresh<T> {
    value: T | undefined
    freshness: 'live' | 'stale' | 'loading' | 'denied'
    /**
     * When it was last known to be right
     */
    since?: string
    reason?: Reason
}
