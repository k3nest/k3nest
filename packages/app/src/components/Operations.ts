import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {randomInt} from 'node:crypto'
import {EventEmitter} from 'node:events'
import {appendFile, mkdir, open, readdir, readFile, rm, stat} from 'node:fs/promises'
import type {Operation, OperationKind, OperationStep, Reason, StepCode} from 'shared'
import {limitOf} from 'shared/structure'
import {BusyException, ChoiceException, NotCancellableException, NotNowException, OperationUnknownException} from '../exceptions/RefusedException.js'
import {throttled} from '../lib/download.js'
import {writeDurably} from '../lib/durableFile.js'
import {EXTERNAL_NAME, NODE_NAME} from '../lib/nodes.js'
import {type Choice, hasReached, isOpen, isPastLimit, type Lane, type OperationRecord, type Procedure, type Procedures, type StepContext} from '../lib/operations.js'
import {reasonOf} from '../lib/reasons.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {Secrets} from './Secrets.js'

/**
 * How many operations are kept once they are over
 */
const HISTORY: number = 100

/**
 * How much the log of an operation holds, in bytes
 */
const LOG_LIMIT: number = 1024 * 1024

/**
 * Why an operation is interrupted when the supervisor ended in the middle of it
 */
const INTERRUPTED: Reason = {code: 'E_INTERRUPTED', raw: 'it was interrupted by the end of the supervisor'}

/**
 * Why an operation does not begin: one that had to come before has not succeeded
 */
const HELD: string = 'WAIT_BEFORE'

export interface OperationOrder {
    kind: OperationKind
    node?: string
    claim?: Operation['claim']
    by: Operation['by']
    /**
     * All of them, from the start
     */
    steps: StepCode[]
    input?: Record<string, unknown>
    lane?: Lane
    /**
     * The operations that have to have succeeded before it begins. When one has not, somebody decides
     */
    after?: string[]
}

/**
 * An operation in this process
 */
interface Running {
    record: OperationRecord
    /**
     * Aborted when it is cancelled
     */
    cancel: AbortController
    /**
     * Settles once nothing runs for it
     */
    done: Promise<void>
    running: boolean
    choice?: Choice
    /**
     * Wakes a step that waits for a choice
     */
    wake?: () => void
    /**
     * The last write of its files
     */
    written: Promise<void>
    report: (operation: Operation) => void
}

/**
 * Runs what takes a while and may wait for a person: adding, removing and rebuilding nodes, making the cluster. An operation
 * is on the disk at each change of a step, so that a restart of the container neither forgets one nor decides anything: what
 * goes on by itself is only what had no way back already
 */
export class Operations extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('secrets')
    protected readonly secrets: Secrets

    /**
     * How many nodes are installed at the same time
     */
    public installations: number = 2

    /**
     * How often the progress of an operation is told at most, in milliseconds
     */
    @Configurable(DTO.Number().integer().min(1))
    protected readonly progressInterval: number = 1000

    /**
     * changed: an operation is new, or anything of it has changed; its progress at most once a second. log: a line was
     * written into the log of an operation. This is what the live channel sends
     */
    public readonly events: EventEmitter<{ changed: [Operation], log: [id: string, line: string] }> = new EventEmitter()

    readonly #entries: Map<string, Running> = new Map()

    readonly #procedures: Procedures = {}

    readonly #stop: AbortController = new AbortController()

    protected async init(): Promise<void> {
        this.events.setMaxListeners(0)
    }

    protected get directory(): string {
        return `${this.spec.storage}/operations`
    }

    /**
     * Say how the operations of a kind are done
     * @param kind
     * @param procedure
     */
    public define(kind: OperationKind, procedure: Procedure): void {
        this.#procedures[kind] = procedure
    }

    /**
     * All the operations, the newest first
     */
    public get all(): Operation[] {
        return [...this.#entries.values()].map(({record}: Running): Operation => record.operation).sort((one: Operation, other: Operation): number => other.id < one.id ? -1 : 1)
    }

    public get(id: string): Operation {
        return this.entry(id).record.operation
    }

    /**
     * The operation that has a node now: the one that goes on, or waits for somebody to decide
     * @param node
     */
    public of(node: string): Operation | undefined {
        return this.all.find((operation: Operation): boolean => (operation.node === node || operation.claim?.to === node) && isOpen(operation))
    }

    /**
     * The log of an operation
     * @param id
     * @param after how many bytes of it are known already
     */
    public async logOf(id: string, after: number = 0): Promise<{ text: string, size: number }> {
        await this.entry(id).written
        const file: string = `${this.directory}/${id}.log`
        const size: number = await stat(file).then((found): number => found.size, (): number => 0)
        if (after >= size) return {text: '', size: size}
        const handle = await open(file)
        try {
            const buffer: Buffer = Buffer.alloc(size - after)
            const {bytesRead} = await handle.read(buffer, 0, buffer.length, after)
            return {text: buffer.toString('utf8', 0, bytesRead), size: after + bytesRead}
        } finally {
            await handle.close()
        }
    }

    /**
     * Read the operations of before. Those that were not over are interrupted: nothing is started here
     */
    public async load(): Promise<void> {
        await mkdir(this.directory, {recursive: true, mode: 0o700})
        for (const file of (await readdir(this.directory)).filter((name: string): boolean => name.endsWith('.json')).sort()) {
            try {
                const record = JSON.parse(await readFile(`${this.directory}/${file}`, 'utf8')) as OperationRecord
                const {id, node, steps} = record.operation
                //The name leads to the directory that is deleted with a node
                if (file !== `${id}.json` || !Array.isArray(steps) || (node !== undefined && node !== null && !NODE_NAME.test(node) && !EXTERNAL_NAME.test(node))) throw new Error('it is not an operation')
                const entry: Running = this.enter(record)
                if (!isOpen(record.operation)) continue
                if (record.operation.state === 'cancelling') continue
                //One that had failed is still there for somebody to decide
                if (record.operation.state !== 'failed') this.interrupt(entry)
            } catch (error) {
                this.log.error('%s/%s cannot be read, the operation is unknown: %s', this.directory, file, (error as Error).message)
            }
        }
    }

    /**
     * Give up the operations of a cluster that is gone
     */
    public async abandon(): Promise<void> {
        for (const entry of [...this.#entries.values()].filter(({record}: Running): boolean => isOpen(record.operation))) await this.end(entry, 'failed', INTERRUPTED)
    }

    /**
     * Decide what becomes of the operations that were interrupted: some go on, the others wait for a person. What they need
     * has to be there: the nodes that run, the network
     */
    public async resume(): Promise<void> {
        for (const entry of [...this.#entries.values()]) {
            const {operation} = entry.record
            if (operation.state === 'cancelling') {
                //Somebody has decided already: the way back destroys nothing
                this.launch(entry, (): Promise<void> => this.undo(entry))
                continue
            }
            if (operation.state !== 'interrupted') continue
            const next: 'go on' | 'again' | 'ask' | 'end' = await this.procedure(operation).onRestart(entry.record)
            if (next === 'ask') {
                void this.save(entry)
                this.log.warn('%s of %s was interrupted at %s, and waits for a decision: k3nest operation %s continue, or restore', operation.kind, operation.node, this.current(operation)?.code, operation.id)
                continue
            }
            if (next === 'end') {
                const step: OperationStep | undefined = this.current(operation)
                if (step) step.state = 'failed'
                await this.end(entry, 'failed', INTERRUPTED)
                continue
            }
            if (next === 'again') for (const step of operation.steps) this.reset(step)
            this.log.info('%s of %s goes on, from %s', operation.kind, operation.node ?? 'the cluster', this.current(operation)?.code)
            this.queue(entry)
        }
        this.schedule()
    }

    /**
     * Order an operation. It starts at once, or as soon as what it cannot run beside is over
     * @param order
     */
    public async start(order: OperationOrder): Promise<Operation> {
        if (this.#stop.signal.aborted) throw new NotNowException('The supervisor is stopping')
        for (const node of [order.node, order.claim?.to]) if (node) this.checkFree(node)
        const operation: Operation = {
            id: newId(),
            kind: order.kind,
            ...(order.node ? {node: order.node} : {}),
            ...(order.claim ? {claim: order.claim} : {}),
            by: order.by,
            state: 'queued',
            steps: order.steps.map((code: StepCode): OperationStep => ({code: code, state: 'pending', ...(code === limitOf(order.steps) ? {limit: true} : {})})),
            cancellable: !!this.#procedures[order.kind]?.undo,
            createdAt: new Date().toISOString()
        }
        const entry: Running = this.enter({operation: operation, input: order.input ?? {}, memory: {}, ...(order.lane ? {lane: order.lane} : {}), ...(order.after?.length ? {after: order.after} : {})})
        this.queue(entry)
        this.schedule()
        await entry.written
        void this.prune()
        return operation
    }

    /**
     * Refuse a node that another operation has
     * @param node
     */
    public checkFree(node: string): void {
        const other: Operation | undefined = this.of(node)
        if (other) throw new BusyException('{node} has an operation that is not over: {kind} ({operation})', {node: node, operation: other.id, kind: other.kind})
    }

    /**
     * Wait until an operation is over, or needs somebody to decide
     * @param id
     */
    public async settled(id: string): Promise<Operation> {
        const entry: Running = this.entry(id)
        while (['queued', 'running', 'waiting', 'cancelling'].includes(entry.record.operation.state) && !this.#stop.signal.aborted) {
            await new Promise<void>((resolve: () => void): void => {
                const listen = (operation: Operation): void => {
                    if (operation.id !== id) return
                    this.events.off('changed', listen)
                    this.#stop.signal.removeEventListener('abort', stop)
                    resolve()
                }
                const stop = (): void => {
                    this.events.off('changed', listen)
                    resolve()
                }
                this.events.on('changed', listen)
                this.#stop.signal.addEventListener('abort', stop, {once: true})
            })
        }
        await entry.written
        return entry.record.operation
    }

    /**
     * Do what a person chose: cancel or restore (the way back), continue or retry (the way on), force (despite what stands
     * in the way)
     * @param id
     * @param choice
     */
    public async decide(id: string, choice: Choice): Promise<Operation> {
        if (this.#stop.signal.aborted) throw new NotNowException('The supervisor is stopping')
        const entry: Running = this.entry(id)
        const {operation} = entry.record
        const offered: Choice[] = this.choicesOf(operation)
        //The same for who asks, whether a step runs or not
        if (choice === 'cancel' && offered.includes('restore')) choice = 'restore'
        if (!offered.includes(choice)) {
            if (choice === 'cancel' && isOpen(operation)) throw new NotCancellableException('{kind} cannot be cancelled any more', {kind: operation.kind})
            throw new ChoiceException('{choice} is not possible now. What is: {offered}', {choice: choice, offered: offered.join(', ') || 'nothing, it is over'})
        }
        this.note(entry, `chosen: ${choice}`)
        if (choice === 'cancel' || choice === 'restore') {
            operation.state = 'cancelling'
            operation.cancellable = false
            delete operation.waitingFor
            delete operation.choices
            entry.cancel.abort(new Error('cancelled'))
            await this.save(entry)
            //The step that runs ends first
            this.launch(entry, (): Promise<void> => this.undo(entry))
        } else if (operation.state === 'waiting') {
            //The step that waits takes it
            entry.choice = choice
            entry.wake?.()
        } else {
            //The step that has failed stays as it is until it runs again: a deletion that had begun is never seen as still to come
            delete operation.error
            if (operation.waitingFor?.code === HELD) delete entry.record.after
            this.queue(entry)
            this.schedule()
        }
        return operation
    }

    /**
     * Give up what is being done to a node, for good, and wait until it has ended: nothing is taken back
     * @param node
     * @param error why
     */
    public async giveUp(node: string, error: Reason): Promise<void> {
        const entry: Running | undefined = [...this.#entries.values()].find(({record}: Running): boolean => (record.operation.node === node || record.operation.claim?.to === node) && isOpen(record.operation))
        if (!entry) return
        const {operation} = entry.record
        //One that was about to start does not
        if (operation.state === 'queued') operation.state = 'interrupted'
        entry.cancel.abort(new Error('given up'))
        await entry.done
        if (isOpen(operation)) {
            //What it has left behind is written down, as after any failure
            await this.procedure(operation).onFailure(this.contextOf(entry, this.current(operation), this.#stop.signal), error)
            await this.end(entry, 'failed', error)
        }
        this.schedule()
    }

    /**
     * Stop them all: each ends in the state "interrupted", unless it was over
     */
    public async stop(): Promise<void> {
        this.#stop.abort()
        await Promise.all([...this.#entries.values()].map(async (entry: Running): Promise<void> => {
            await entry.done
            await entry.written
        }))
    }

    protected procedure(operation: Operation): Procedure {
        const procedure: Procedure | undefined = this.#procedures[operation.kind]
        if (!procedure) throw new Error(`Nothing knows how to do ${operation.kind}`)
        return procedure
    }

    protected entry(id: string): Running {
        const entry: Running | undefined = this.#entries.get(id)
        if (!entry) throw new OperationUnknownException('There is no operation {id}', {id: id})
        return entry
    }

    protected enter(record: OperationRecord): Running {
        const entry: Running = {
            record: record,
            cancel: new AbortController(),
            done: Promise.resolve(),
            running: false,
            written: Promise.resolve(),
            report: throttled(this.progressInterval, (operation: Operation): void => void this.events.emit('changed', operation))
        }
        this.#entries.set(record.operation.id, entry)
        return entry
    }

    protected choicesOf(operation: Operation): Choice[] {
        if (!isOpen(operation)) return []
        return [...new Set([...operation.choices ?? [], ...(operation.cancellable ? ['cancel' as const] : [])])]
    }

    protected current({steps}: Operation): OperationStep | undefined {
        return steps.find(({state}: OperationStep): boolean => state !== 'done' && state !== 'skipped')
    }

    protected reset(step: OperationStep): void {
        step.state = 'pending'
        for (const key of ['startedAt', 'endedAt', 'progress'] as const) delete step[key]
    }

    /**
     * Put an operation in the line
     */
    protected queue(entry: Running): void {
        const {operation} = entry.record
        operation.state = 'queued'
        operation.cancellable = !!this.procedure(operation).undo && !isPastLimit(operation)
        delete operation.choices
        delete operation.waitingFor
        delete operation.endedAt
        void this.save(entry)
    }

    /**
     * Start what can start, the oldest first
     */
    protected schedule(): void {
        if (this.#stop.signal.aborted) return
        const active: Running[] = [...this.#entries.values()].filter(({running}: Running): boolean => running)
        const queued: Running[] = [...this.#entries.values()]
            .filter(({record, running}: Running): boolean => record.operation.state === 'queued' && !running)
            .sort((one: Running, other: Running): number => one.record.operation.id < other.record.operation.id ? -1 : 1)
        for (const entry of queued) {
            const {operation, lane, after = []} = entry.record
            const before: (Operation | undefined)[] = after.map((id: string): Operation | undefined => this.#entries.get(id)?.record.operation)
            const open: Operation | undefined = before.find((other: Operation | undefined): other is Operation => !!other && isOpen(other))
            if (open) {
                this.wait(entry, open)
                continue
            }
            const failed: number = before.findIndex((other: Operation | undefined): boolean => other?.state !== 'succeeded')
            if (failed >= 0) {
                this.hold(entry, before[failed])
                continue
            }
            const beside: Running[] = lane ? active.filter(({record}: Running): boolean => record.lane === lane) : []
            const limit: number = lane === 'install' ? this.installations : 1
            if (beside.length >= limit) {
                this.wait(entry, beside[0].record.operation)
                continue
            }
            active.push(entry)
            this.launch(entry, (): Promise<void> => this.run(entry))
        }
    }

    /**
     * Say which operation one that is queued waits for
     */
    protected wait(entry: Running, {id, kind}: Operation): void {
        const {operation} = entry.record
        if (operation.waitingFor?.params?.operation === id) return
        operation.waitingFor = {code: 'WAIT_QUEUED', params: {operation: id, kind: kind}}
        void this.save(entry)
    }

    /**
     * What had to be done before was not: whether this is still wanted is for a person to say
     */
    protected hold(entry: Running, before: Operation | undefined): void {
        const {operation} = entry.record
        operation.state = 'interrupted'
        operation.waitingFor = {code: HELD, params: {kind: before?.kind ?? '', node: before?.node ?? ''}, raw: `${before?.kind ?? 'what came before'}${before?.node ? ` of ${before.node}` : ''} was not done`}
        operation.choices = ['continue']
        operation.cancellable = !!this.#procedures[operation.kind]?.undo
        this.note(entry, `held: ${operation.waitingFor.raw}`)
        void this.save(entry)
    }

    /**
     * Do something for an operation, after what is being done for it
     */
    protected launch(entry: Running, work: () => Promise<void>): void {
        entry.running = true
        const done: Promise<void> = entry.done.then(work).catch((error: Error): void => {
            this.log.error(error, 'The operation %s is lost: %s', entry.record.operation.id, error.message)
        }).then((): void => {
            if (entry.done !== done) return
            entry.running = false
            this.schedule()
        })
        entry.done = done
    }

    protected async run(entry: Running): Promise<void> {
        const {operation} = entry.record
        //Cancelled while it was about to start
        if (operation.state !== 'queued') return
        const procedure: Procedure = this.procedure(operation)
        entry.cancel = new AbortController()
        const signal: AbortSignal = AbortSignal.any([this.#stop.signal, entry.cancel.signal])
        operation.state = 'running'
        delete operation.waitingFor
        for (let step: OperationStep | undefined; (step = this.current(operation));) {
            this.reset(step)
            step.state = 'running'
            step.startedAt = new Date().toISOString()
            operation.cancellable = !!procedure.undo && !isPastLimit(operation)
            //On the disk before anything is done: what was begun is known after a power cut
            const written: boolean = await this.save(entry)
            try {
                signal.throwIfAborted()
                if (!written && step.limit) throw new Error('it cannot be recorded that it begins: the storage cannot be written')
                const work = procedure.steps[step.code]
                if (!work) throw new Error(`Nothing knows how to do the step ${step.code}`)
                this.note(entry, `${step.code}: begins`)
                await work(this.contextOf(entry, step, signal))
                //A step may not notice that it was cancelled; it is undone then, like any other
                if (entry.cancel.signal.aborted) return
            } catch (error) {
                if (entry.cancel.signal.aborted) return
                if (this.#stop.signal.aborted) return this.interrupted(entry)
                return this.fail(entry, step, this.describe(error), procedure, signal)
            }
            step.state = 'done'
            step.endedAt = new Date().toISOString()
            delete operation.waitingFor
            delete operation.choices
            operation.state = 'running'
        }
        await this.end(entry, 'succeeded')
    }

    protected async fail(entry: Running, step: OperationStep, reason: Reason, procedure: Procedure, signal: AbortSignal): Promise<void> {
        const {operation} = entry.record
        step.state = 'failed'
        step.endedAt = new Date().toISOString()
        const pastLimit: boolean = isPastLimit(operation)
        const next: 'ask' | 'end' = await procedure.onFailure(this.contextOf(entry, step, signal), reason).catch((error: Error): 'end' => {
            this.log.error('%s: its failure cannot be recorded: %s', operation.node, error.message)
            return 'end'
        })
        if (next === 'end') return this.end(entry, 'failed', reason)
        operation.state = 'failed'
        operation.error = reason
        operation.choices = pastLimit || !procedure.undo ? ['retry'] : ['retry', 'restore']
        operation.cancellable = false
        delete operation.waitingFor
        this.note(entry, `${step.code}: failed: ${reason.raw ?? reason.code}`)
        this.log.error('%s of %s has failed at %s: %s\nIt waits for a decision: k3nest operation %s %s', operation.kind, operation.node ?? 'the cluster', step.code, reason.raw ?? reason.code, operation.id, operation.choices.join(', or '))
        await this.save(entry)
    }

    /**
     * Go back, after the step that ran has ended
     */
    protected async undo(entry: Running): Promise<void> {
        const {operation} = entry.record
        const step: OperationStep | undefined = this.current(operation)
        entry.cancel = new AbortController()
        this.note(entry, 'going back')
        const {signal} = entry.cancel
        try {
            await this.procedure(operation).undo!(this.contextOf(entry, step, AbortSignal.any([this.#stop.signal, signal])))
        } catch (error) {
            //It stays "cancelling" on the disk: the next start goes on with it
            if (this.#stop.signal.aborted || signal.aborted) return
            const reason: Reason = this.describe(error)
            operation.state = 'failed'
            operation.error = reason
            operation.choices = ['restore', 'continue']
            delete operation.waitingFor
            this.note(entry, `going back failed: ${reason.raw ?? reason.code}`)
            this.log.error('%s of %s cannot be taken back: %s', operation.kind, operation.node, reason.raw ?? reason.code)
            await this.save(entry)
            return
        }
        for (const {state: _state, ...rest} of operation.steps.splice(0)) operation.steps.push({...rest, state: _state === 'done' || _state === 'failed' ? _state : 'skipped'})
        await this.end(entry, 'cancelled')
    }

    protected async end(entry: Running, state: 'succeeded' | 'failed' | 'cancelled', error?: Reason): Promise<void> {
        const {operation} = entry.record
        operation.state = state
        operation.cancellable = false
        operation.endedAt = new Date().toISOString()
        delete operation.waitingFor
        delete operation.choices
        if (error) operation.error = error
        else delete operation.error
        const text: string = `${state}${error ? `: ${error.raw ?? error.code}` : ''}`
        this.note(entry, text)
        this.log[state === 'failed' ? 'error' : 'info']('%s%s %s', operation.kind, operation.node ? ` of ${operation.node}` : '', text)
        await this.save(entry)
    }

    /**
     * Leave an operation as it is, for the next start of the supervisor
     */
    protected async interrupted(entry: Running): Promise<void> {
        this.interrupt(entry)
        await this.save(entry)
    }

    protected interrupt({record}: Running): void {
        const {operation} = record
        operation.state = 'interrupted'
        operation.waitingFor = INTERRUPTED
        const back: boolean = !!this.#procedures[operation.kind]?.undo && !isPastLimit(operation)
        operation.choices = back ? ['continue', 'restore'] : ['continue']
        operation.cancellable = false
    }

    protected contextOf(entry: Running, step: OperationStep | undefined, signal: AbortSignal): StepContext {
        const {record} = entry
        const {operation} = record
        const waiting = (reason?: Reason, choices: Choice[] = []): void => {
            //Going back is shown as such, whatever it waits for
            const state: Operation['state'] = operation.state === 'cancelling' ? 'cancelling' : reason ? 'waiting' : 'running'
            if (operation.state === state && JSON.stringify([operation.waitingFor, operation.choices ?? []]) === JSON.stringify([reason, choices])) return
            if (reason && reason.code !== operation.waitingFor?.code) this.note(entry, `waiting: ${reason.raw ?? reason.code}`)
            operation.state = state
            if (reason) operation.waitingFor = reason
            else delete operation.waitingFor
            if (choices.length) operation.choices = choices
            else delete operation.choices
            void this.save(entry)
        }
        const choice = (): Choice | undefined => {
            const made: Choice | undefined = entry.choice
            delete entry.choice
            return made
        }
        return {
            operation: operation,
            node: operation.node ?? '',
            input: record.input,
            signal: signal,
            memory: record.memory,
            remember: async (values: Record<string, unknown>): Promise<void> => {
                Object.assign(record.memory, values)
                if (!await this.save(entry)) throw new Error('the storage cannot be written')
            },
            progress: (done: number, total?: number, unit: 'bytes' | 'pods' = 'bytes'): void => {
                if (!step) return
                step.progress = {done: done, ...(total === undefined ? {} : {total: total}), unit: unit}
                entry.report(operation)
            },
            log: (line: string): void => this.note(entry, line),
            waiting: waiting,
            choice: choice,
            ask: async (reason: Reason, choices: Choice[]): Promise<Choice> => {
                waiting(reason, choices)
                for (; ;) {
                    const made: Choice | undefined = choice()
                    if (made) {
                        waiting()
                        return made
                    }
                    await new Promise<void>((resolve: () => void, reject: (error: unknown) => void): void => {
                        const abort = (): void => reject(signal.reason)
                        entry.wake = (): void => {
                            signal.removeEventListener('abort', abort)
                            resolve()
                        }
                        signal.addEventListener('abort', abort, {once: true})
                        if (signal.aborted) abort()
                    }).finally((): unknown => delete entry.wake)
                }
            }
        }
    }

    /**
     * An error as it is shown and kept: what a node prints may have a token in it
     */
    protected describe(error: unknown): Reason {
        const {code, params, raw} = reasonOf(error)
        return {
            code: code,
            ...(params ? {params: Object.fromEntries(Object.entries(params).map(([name, value]): [string, string | number] => [name, typeof value === 'string' ? this.secrets.redact(value) : value]))} : {}),
            ...(raw ? {raw: this.secrets.redact(raw)} : {})
        }
    }

    /**
     * Write an operation to its file, and tell who listens
     * @returns whether it is on the disk
     */
    protected async save(entry: Running): Promise<boolean> {
        const {operation} = entry.record
        const content: string = `${JSON.stringify(entry.record, undefined, 2)}\n`
        const writing: Promise<boolean> = entry.written
            .then((): Promise<void> => writeDurably(`${this.directory}/${operation.id}.json`, content))
            .then((): boolean => true, (error: Error): boolean => {
                this.log.error('The operation %s cannot be written: %s', operation.id, error.message)
                return false
            })
        entry.written = writing.then((): void => undefined)
        this.events.emit('changed', operation)
        return writing
    }

    /**
     * Write a line into the log of an operation
     */
    protected note(entry: Running, line: string): void {
        const {id} = entry.record.operation
        const text: string = this.secrets.redact(line).trimEnd()
        const file: string = `${this.directory}/${id}.log`
        entry.written = entry.written.then(async (): Promise<void> => {
            const size: number = await stat(file).then((found): number => found.size, (): number => 0)
            if (size < LOG_LIMIT) await appendFile(file, `${new Date().toISOString()} ${text}\n`, {mode: 0o600})
        }).catch((error: Error): void => this.log.warn('The log of the operation %s cannot be written: %s', id, error.message))
        this.events.emit('log', id, text)
    }

    /**
     * Forget the oldest operations that are over
     */
    protected async prune(): Promise<void> {
        for (const {id} of this.all.filter((operation: Operation): boolean => !isOpen(operation)).slice(HISTORY)) {
            this.#entries.delete(id)
            for (const file of [`${id}.json`, `${id}.log`]) await rm(`${this.directory}/${file}`, {force: true}).catch((): void => undefined)
        }
    }
}

let lastTime: number = 0

/**
 * An id that sorts by time, short enough to be typed
 */
function newId(): string {
    lastTime = Math.max(Date.now(), lastTime + 1)
    return `${lastTime.toString(36)}${randomInt(36 ** 2).toString(36).padStart(2, '0')}`
}
