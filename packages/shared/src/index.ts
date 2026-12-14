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

export type NodeRole = 'server' | 'agent'

export type Architecture = 'x86_64' | 'aarch64'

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
     * null while the Kubernetes API does not answer
     */
    kubernetes: { ready: boolean, schedulable: boolean, version: string } | null
    /**
     * The operation running on it
     */
    operation: string | null
    can: Record<'console' | 'power' | 'rebuild' | 'remove' | 'drain', Permitted>
}

// ------------------------------------------------------------------------------------------------------- operations

export type OperationKind = 'node.add' | 'node.remove' | 'node.rebuild' | 'node.drain' | 'node.start' | 'cluster.create'

export type OperationState = 'queued' | 'running' | 'waiting' | 'interrupted' | 'cancelling' | 'succeeded' | 'failed' | 'cancelled'

export type StepState = 'pending' | 'running' | 'done' | 'failed' | 'skipped'

/**
 * The steps of the operations, in no order. The words for them are in the UI
 */
export type StepCode =
    | 'baseImage' | 'k3sFiles' | 'network'
    | 'prepare' | 'start' | 'reach' | 'copy' | 'waitServer' | 'install' | 'waitReady' | 'sync'
    | 'cordon' | 'drain' | 'powerOff' | 'leaveCluster' | 'deleteDisk' | 'forget'

export interface OperationStep {
    code: StepCode
    state: StepState
    startedAt?: string
    endedAt?: string
    progress?: { done: number, total?: number, unit: 'bytes' | 'pods' }
    /**
     * How long it took the last time, in milliseconds
     */
    usualMs?: number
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
