import {LEFT_OUT, type NodeView, type Operation, type OperationKind, type OperationStep, type Reason, type StepCode, type StepState} from 'shared'
import type {Attention, Mark} from 'shared/health'
import type {Words} from '../i18n'

export type NodeWord = 'ready' | 'cordoned' | 'notReady' | 'silent' | 'off' | 'working' | 'leaving' | 'draining' | 'failed' | 'failedButReady' | 'unfinished' | 'apiGone' | 'unsure' | 'external' | 'pressed' | 'asking' | 'unknown' | 'starting' | 'returning' | 'changing' | 'rebuilding' | 'recovering' | 'leftOut'

export interface NodeState {
    mark: Mark
    word: NodeWord
    /**
     * What the cluster says of it, when that needs a person
     */
    reason?: Reason
    since?: string
}

const WORDS: Partial<Record<OperationKind, NodeWord>> = {'node.remove': 'leaving', 'node.start': 'starting', 'node.role': 'changing', 'node.resize': 'changing', 'node.rebuild': 'rebuilding', 'node.drain': 'draining', 'cluster.recover': 'recovering'}

/**
 * What a node is, from what the supervisor and Kubernetes say together. Where the two disagree, the words say so
 * @param node
 * @param operation
 * @param said
 * @param starting whether the virtual machines were just switched on
 */
export function stateOf(node: NodeView, operation: Operation | undefined, said?: Attention, starting: boolean = false): NodeState {
    //The node itself goes on as it is while a volume is copied from it or to it
    if (operation?.kind === 'volume.move') operation = undefined
    if (operation && (operation.state === 'running' || operation.state === 'queued' || operation.state === 'cancelling')) {
        return {mark: 'progress', word: WORDS[operation.kind] ?? 'working'}
    }
    if (operation && isAsking(operation)) return {mark: operation.state === 'failed' ? 'failed' : 'warning', word: 'asking'}
    if (operation?.state === 'waiting') return {mark: 'warning', word: WORDS[operation.kind] ?? 'working'}
    if (node.installation === 'failed') {
        if (node.failure?.code === LEFT_OUT) return {mark: 'failed', word: 'leftOut'}
        if (node.kubernetes?.ready) return {mark: 'warning', word: 'failedButReady'}
        return {mark: 'failed', word: node.machine?.state === 'stopped' ? 'unfinished' : 'failed'}
    }
    if (node.installation !== 'installed') return {mark: 'progress', word: 'working'}
    if (node.machine?.state === 'stopped') return {mark: 'failed', word: 'off'}
    //An external node is not switched on here, but comes back once the cluster is there. Unknown would hide that the others are starting
    if (starting && !node.kubernetes?.ready) return {mark: 'progress', word: node.machine ? 'starting' : 'returning'}
    //Of a virtual machine this much is known: it runs. Of an external one nothing is
    if (!node.kubernetes) return {mark: 'unknown', word: node.kind === 'external' ? 'unsure' : 'apiGone'}
    //It answers, and has no node of this name
    if (!node.kubernetes.version) return {mark: 'failed', word: 'unknown', reason: node.failure}
    if (!node.kubernetes.ready) return {mark: 'failed', word: 'notReady', reason: said?.reason ?? node.failure, since: said?.since}
    if (said) return {mark: said.mark, word: 'pressed', reason: said.reason, since: said.since}
    return node.kubernetes.schedulable ? {mark: 'ok', word: 'ready'} : {mark: 'idle', word: 'cordoned'}
}

export type SegmentCode = 'files' | 'prepare' | 'power' | 'copy' | 'wait' | 'install' | 'ready' | 'move' | 'off' | 'leave' | 'erase'
    | 'access' | 'tailnet' | 'test' | 'leaveTailnet' | 'etcd' | 'role' | 'resize' | 'servers' | 'reset' | 'hostCopy' | 'hostInstall' | 'hostJoin'
    | 'stopWork' | 'newVolume' | 'copyData' | 'compare' | 'bind' | 'startWork' | 'release'

const SEGMENTS: Record<StepCode, SegmentCode> = {
    k3sFiles: 'files',
    prepare: 'prepare', start: 'power', reach: 'power', copy: 'copy', waitServer: 'wait', install: 'install', waitReady: 'ready', sync: 'ready',
    cordon: 'move', drain: 'move', powerOff: 'off', leaveCluster: 'leave', deleteDisk: 'erase', forget: 'erase',
    access: 'access', tailnet: 'tailnet', podTest: 'test', leaveTailnet: 'leaveTailnet',
    leaveEtcd: 'etcd', switchRole: 'role', resize: 'resize',
    stopServers: 'servers', resetEtcd: 'reset',
    hostCopy: 'hostCopy', hostInstall: 'hostInstall', hostJoin: 'hostJoin',
    holdVolume: 'stopWork', stopWorkloads: 'stopWork', newVolume: 'newVolume', copyVolume: 'copyData', compareVolume: 'compare', bindVolume: 'bind', startWorkloads: 'startWork', releaseVolume: 'release'
}

export interface Segment {
    /**
     * A step this UI does not know is a segment of its own, under its code
     */
    code: SegmentCode | string
    state: StepState
    steps: OperationStep[]
    /**
     * There is no way back from here on
     */
    limit: boolean
    /**
     * The part that is done, where the amount is known. Never a guess
     */
    share?: number
}

export function segmentOf(code: StepCode): SegmentCode | string {
    return SEGMENTS[code] ?? code
}

/**
 * The steps of an operation as the parts of its track: a person need not know each of them
 */
export function segmentsOf(steps: OperationStep[]): Segment[] {
    const segments: Segment[] = []
    for (const step of steps) {
        const last: Segment | undefined = segments.at(-1)
        //Forgetting is a moment: it belongs to what came before, a disk or an account
        const code: string = step.code === 'forget' && last ? last.code : segmentOf(step.code)
        if (last?.code === code) last.steps.push(step)
        else segments.push({code, state: 'pending', steps: [step], limit: false})
    }
    for (const segment of segments) {
        const has = (state: StepState): boolean => segment.steps.some((step: OperationStep) => step.state === state)
        const over: boolean = segment.steps.every((step: OperationStep) => step.state === 'done' || step.state === 'skipped')
        segment.state = has('failed') ? 'failed' : over ? 'done' : has('running') || has('done') ? 'running' : 'pending'
        segment.limit = segment.steps.some((step: OperationStep) => step.limit)
        const counted: OperationStep | undefined = segment.steps.find((step: OperationStep) => step.state === 'running' && step.progress?.total)
        if (counted?.progress?.total) segment.share = counted.progress.done / counted.progress.total
    }
    return segments
}

export function currentStep(operation: Operation): OperationStep | undefined {
    return operation.steps.find((step: OperationStep) => step.state === 'running' || step.state === 'failed') ?? operation.steps.find((step: OperationStep) => step.state === 'pending') ?? operation.steps.at(-1)
}

export function isOver({state, choices}: Operation): boolean {
    return state === 'succeeded' || state === 'cancelled' || state === 'failed' && !choices?.length
}

/**
 * Whether an operation goes on only when somebody says how
 */
export function isAsking(operation: Operation): boolean {
    return !isOver(operation) && operation.state !== 'cancelling' && !!operation.choices?.length
}

/**
 * What the cluster says of its nodes, as far as it needs a person, by the name of the node
 */
export function saidOf(attention: Attention[] | undefined): Map<string, Attention> {
    return new Map(attention?.filter((each: Attention) => each.subject.kind === 'Node').map((each: Attention) => [each.subject.name, each]))
}

/**
 * The reason beside the name of the node. Where it says no more than the state, the original text does
 */
export function besideName(reason: Reason): Reason {
    if (reason.code === 'nodeNotReady' && reason.raw) return {code: 'raw', raw: reason.raw}
    return {...reason, params: {...reason.params, node: ''}}
}

/**
 * How the nodes are, in one sentence. While Kubernetes does not answer nobody knows
 */
export function summaryOf(nodes: readonly NodeView[], {t}: Words, starting: boolean = false): string {
    if (starting && nodes.some(({machine}: NodeView) => machine) && !nodes.some(({kubernetes}: NodeView) => kubernetes?.ready)) return t.nodes.startingOf(nodes.length)
    if (nodes.every(({kubernetes}: NodeView) => !kubernetes)) return t.nodes.unknownOf(nodes.length)
    return t.nodes.summary(nodes.filter(({installation, kubernetes}: NodeView) => installation === 'installed' && kubernetes?.ready).length, nodes.length)
}
