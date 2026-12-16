import type {Operation, OperationKind, Reason, StepCode} from 'shared'

export type Choice = NonNullable<Operation['choices']>[number]

/**
 * What cannot run beside what: an operation that takes room away from the cluster waits for the others that do, and so many
 * nodes are installed at the same time
 */
export type Lane = 'room' | 'install'

/**
 * An operation, with what it needs to go on after a restart. It is kept in a file: no secret may be in it
 */
export interface OperationRecord {
    operation: Operation
    /**
     * What was asked for
     */
    input: Record<string, unknown>
    /**
     * What the steps have to remember, such as the labels of a node that left the cluster
     */
    memory: Record<string, unknown>
    lane?: Lane
    /**
     * The operations that have to have succeeded before this one begins
     */
    after?: string[]
}

/**
 * What a step is given
 */
export interface StepContext {
    readonly operation: Readonly<Operation>
    /**
     * The node it is about
     */
    readonly node: string
    readonly input: Readonly<Record<string, unknown>>
    /**
     * Aborted when the supervisor stops, and when the operation is cancelled. A step ends within a second or two then
     */
    readonly signal: AbortSignal
    readonly memory: Readonly<Record<string, unknown>>

    /**
     * Remember something. It is on the disk once this returns
     */
    remember(values: Record<string, unknown>): Promise<void>

    progress(done: number, total?: number, unit?: 'bytes' | 'pods'): void

    /**
     * Write a line into the log of the operation
     */
    log(line: string): void

    /**
     * Say that the step waits for something while it goes on trying, and what the person can choose meanwhile. Without a
     * reason: that it does not wait any more
     */
    waiting(reason?: Reason, choices?: Choice[]): void

    /**
     * The choice the person has made since the last time, which is given once
     */
    choice(): Choice | undefined

    /**
     * Wait for the choice of a person
     */
    ask(reason: Reason, choices: Choice[]): Promise<Choice>
}

/**
 * How the operations of a kind are done
 */
export interface Procedure {
    /**
     * Each step can be repeated: what is done already is success
     */
    steps: Partial<Record<StepCode, (context: StepContext) => Promise<void>>>

    /**
     * The way back, until the step that is the limit. Without it the operation cannot be cancelled
     */
    undo?: (context: StepContext) => Promise<void>

    /**
     * What becomes of an operation when a step has failed. ask: it stops there, and the person tries again
     * or, before the limit, goes back. end: it is over
     */
    onFailure: (context: StepContext, reason: Reason) => Promise<'ask' | 'end'>

    /**
     * What becomes of an operation that was not over when the supervisor ended. go on: from the step it was in. again: from
     * the first. ask: the person decides. end: it has failed
     */
    onRestart: (record: OperationRecord) => Promise<'go on' | 'again' | 'ask' | 'end'>
}

export type Procedures = Partial<Record<OperationKind, Procedure>>

/**
 * Whether an operation still has its node: it is going on, or somebody has to decide
 * @param operation
 */
export function isOpen({state, choices}: Operation): boolean {
    return !['succeeded', 'cancelled'].includes(state) && (state !== 'failed' || !!choices?.length)
}

/**
 * Whether the step with no way back has begun
 * @param operation
 */
export function isPastLimit({steps}: Operation): boolean {
    const limit: number = steps.findIndex((step): boolean => !!step.limit)
    return limit >= 0 && steps[limit].state !== 'pending'
}

/**
 * Whether a step of an operation has begun, so that it may have had its effect
 * @param operation
 * @param code
 */
export function hasReached({steps}: Operation, code: StepCode): boolean {
    return steps.some((step): boolean => step.code === code && !['pending', 'skipped'].includes(step.state))
}
