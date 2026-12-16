import {afterEach, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {Component, Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {setTimeout as sleep} from 'node:timers/promises'
import type {Operation, OperationStep, Reason, StepCode} from 'shared'
import {ClusterSpec} from '../components/ClusterSpec.js'
import {type OperationOrder, Operations} from '../components/Operations.js'
import {type Choice, isPastLimit, type OperationRecord, type Procedure, type StepContext} from '../lib/operations.js'

const REMOVAL: StepCode[] = ['cordon', 'drain', 'powerOff', 'leaveCluster', 'deleteDisk', 'forget']

class FakeSecrets extends Component {
    public redact(text: string): string {
        return text.replaceAll('the-token', '***')
    }
}

describe('Operations', {timeout: 20000}, (): void => {
    let directory: string
    let operations: Operations
    const containers: Container[] = []
    /**
     * The steps done, in order
     */
    const done: string[] = []
    /**
     * What a step does instead of nothing
     */
    let acts: Partial<Record<StepCode | 'undo', (context: StepContext) => Promise<void>>>

    const step = (code: StepCode | 'undo') => async (context: StepContext): Promise<void> => {
        await acts[code]?.(context)
        done.push(`${context.node}:${code}`)
    }

    const removal: Procedure = {
        steps: Object.fromEntries(REMOVAL.map((code: StepCode): [StepCode, (context: StepContext) => Promise<void>] => [code, step(code)])),
        undo: step('undo'),
        onFailure: async (): Promise<'ask'> => 'ask',
        onRestart: async ({operation}: OperationRecord): Promise<'go on' | 'ask'> => operation.steps[4].state === 'pending' ? 'ask' : 'go on'
    }

    const installation: Procedure = {
        steps: {prepare: step('prepare'), start: step('start')},
        onFailure: async (): Promise<'end'> => 'end',
        onRestart: async (): Promise<'again'> => 'again'
    }

    /**
     * A supervisor that starts on the same storage
     */
    async function open(): Promise<Operations> {
        const container: Container = new Container()
        containers.push(container)
        await container.registerNamed('log', Logger, {level: 'silent'})
        await container.registerNamed('spec', ClusterSpec, {storage: directory})
        await container.registerNamed('secrets', FakeSecrets)
        operations = await container.set(Operations, {progressInterval: 1})
        operations.define('node.remove', removal)
        operations.define('node.add', installation)
        await operations.load()
        return operations
    }

    const order = (node: string, changes: Partial<OperationOrder> = {}): OperationOrder => ({kind: 'node.remove', node: node, by: {kind: 'command'}, steps: REMOVAL, lane: 'room', ...changes})

    const states = ({steps}: Operation): string => steps.map(({state}: OperationStep): string => state[0]).join('')

    /**
     * What is on the disk of an operation
     */
    const written = (id: string): OperationRecord => JSON.parse(readFileSync(`${directory}/operations/${id}.json`, 'utf8')) as OperationRecord

    const until = async (condition: () => boolean): Promise<void> => {
        for (const deadline: number = Date.now() + 5000; !condition(); await sleep(5)) assert.ok(Date.now() < deadline, `Never true: ${condition}`)
    }

    /**
     * Waits until it is aborted
     */
    const forever = ({signal}: StepContext): Promise<void> => new Promise((_: unknown, reject: (reason: unknown) => void): void => signal.addEventListener('abort', (): void => reject(signal.reason)))

    beforeEach(async (): Promise<void> => {
        directory = mkdtempSync(path.join(tmpdir(), 'k3n-'))
        done.length = 0
        acts = {}
        await open()
    })

    afterEach(async (): Promise<void> => {
        await operations.stop()
        for (const container of containers.splice(0)) await container.destroy()
        rmSync(directory, {recursive: true})
    })

    it('gives up what is being done to a node, in whatever state it is, and takes nothing back', async (): Promise<void> => {
        const why: Reason = {code: 'E_GIVEN_UP'}
        const told: (Reason | undefined)[] = []
        operations.define('node.remove', {...removal, onFailure: async (_context: StepContext, reason: Reason): Promise<'ask'> => {
            told.push(reason)
            return 'ask'
        }})
        acts = {cordon: forever, undo: forever}
        const running: Operation = await operations.start(order('node2'))
        const queued: Operation = await operations.start(order('node3'))
        const held: Operation = await operations.start(order('node4', {after: [queued.id]}))
        await until((): boolean => running.state === 'running')
        await operations.giveUp('node3', why)
        assert.deepStrictEqual([queued.state, queued.error, states(queued), held.state], ['failed', why, 'pppppp', 'interrupted'])
        await operations.giveUp('node2', why)
        assert.deepStrictEqual([running.state, running.error, operations.of('node2'), done], ['failed', why, undefined, []])
        //Also the way back, which may wait for ever
        const again: Operation = await operations.start(order('node2'))
        await until((): boolean => again.state === 'running')
        await operations.decide(again.id, 'cancel')
        await sleep(20)
        assert.strictEqual(again.state, 'cancelling')
        await operations.giveUp('node2', why)
        assert.deepStrictEqual([again.state, written(again.id).operation.state, done], ['failed', 'failed', []])
        await operations.giveUp('node2', why)
        assert.deepStrictEqual(told, [why, why, why], 'what each has left behind is for its procedure to write down')
    })

    it('does the steps in order, and has all of them from the start', async (): Promise<void> => {
        const seen: string[] = []
        operations.events.on('changed', (operation: Operation): unknown => seen.push(`${operation.state} ${states(operation)}`))
        const operation: Operation = await operations.start(order('node2'))
        assert.deepStrictEqual(operation.steps.map(({code}: OperationStep): StepCode => code), REMOVAL)
        assert.deepStrictEqual(operation.steps.filter(({limit}: OperationStep): boolean => !!limit).map(({code}: OperationStep): StepCode => code), ['deleteDisk'])
        const {state, endedAt} = await operations.settled(operation.id)
        assert.ok(endedAt)
        assert.strictEqual(state, 'succeeded')
        assert.deepStrictEqual(done, REMOVAL.map((code: StepCode): string => `node2:${code}`))
        assert.strictEqual(seen[0], 'queued pppppp')
        assert.strictEqual(seen.at(-1), 'succeeded dddddd')
        assert.deepStrictEqual(written(operation.id).operation, operations.get(operation.id))
    })

    it('has a step on the disk before it does anything', async (): Promise<void> => {
        let state: string = ''
        acts.deleteDisk = async ({operation}: StepContext): Promise<void> => void (state = states(written(operation.id).operation))
        await operations.settled((await operations.start(order('node2'))).id)
        assert.strictEqual(state, 'ddddrp')
    })

    it('refuses a second operation on a node, until the first is over', async (): Promise<void> => {
        acts.drain = forever
        const {id} = await operations.start(order('node2'))
        await assert.rejects(operations.start(order('node2')), {errno: 'E_BUSY', statusCode: 409})
        assert.strictEqual(operations.of('node2')?.id, id)
        await operations.decide(id, 'cancel')
        await operations.settled(id)
        assert.strictEqual(operations.of('node2'), undefined)
        acts.drain = undefined
        await operations.settled((await operations.start(order('node2'))).id)
    })

    it('takes one node away at a time, and installs so many at once', async (): Promise<void> => {
        acts.drain = async (context: StepContext): Promise<void> => {
            if (context.node === 'node2') await forever(context)
        }
        const first: Operation = await operations.start(order('node2'))
        const second: Operation = await operations.start(order('node3'))
        await until((): boolean => first.steps[1].state === 'running')
        assert.deepStrictEqual([second.state, second.waitingFor?.code, second.waitingFor?.params?.operation], ['queued', 'WAIT_QUEUED', first.id])
        let installing: number = 0
        let most: number = 0
        acts.start = async (): Promise<void> => {
            most = Math.max(most, ++installing)
            //Until there are two at once; a third one would have come by then
            for (const deadline: number = Date.now() + 3000; most < 2 && Date.now() < deadline;) await sleep(5)
            await sleep(30)
            installing--
        }
        const added: Operation[] = []
        for (const node of ['node4', 'node5', 'node6', 'node7']) added.push(await operations.start(order(node, {kind: 'node.add', steps: ['prepare', 'start'], lane: 'install'})))
        for (const {id} of added) assert.strictEqual((await operations.settled(id)).state, 'succeeded')
        assert.strictEqual(most, 2)
        await operations.decide(first.id, 'cancel')
        assert.strictEqual((await operations.settled(second.id)).state, 'succeeded')
    })

    it('goes back when it is cancelled, until the limit', async (): Promise<void> => {
        acts.drain = forever
        const {id} = await operations.start(order('node2'))
        await until((): boolean => operations.get(id).steps[1].state === 'running')
        assert.strictEqual(operations.get(id).cancellable, true)
        await operations.decide(id, 'cancel')
        const operation: Operation = await operations.settled(id)
        assert.deepStrictEqual([operation.state, states(operation), operation.cancellable], ['cancelled', 'dsssss', false])
        assert.deepStrictEqual(done, ['node2:cordon', 'node2:undo'])
        await assert.rejects(operations.decide(id, 'cancel'), {errno: 'E_CHOICE'})
    })

    it('cannot be cancelled after the limit', async (): Promise<void> => {
        let release: (() => void) | undefined
        acts.forget = (): Promise<void> => new Promise((resolve: () => void): void => void (release = resolve))
        const {id} = await operations.start(order('node2'))
        await until((): boolean => !!release)
        assert.strictEqual(operations.get(id).cancellable, false)
        await assert.rejects(operations.decide(id, 'cancel'), {errno: 'E_NOT_CANCELLABLE'})
        release!()
        assert.strictEqual((await operations.settled(id)).state, 'succeeded')
    })

    it('stops at a step that fails, and tries it again only when asked to', async (): Promise<void> => {
        acts.leaveCluster = async (): Promise<void> => {
            throw new Error('it said the-token')
        }
        const {id} = await operations.start(order('node2'))
        let operation: Operation = await operations.settled(id)
        assert.deepStrictEqual([operation.state, states(operation), operation.choices], ['failed', 'dddfpp', ['retry', 'restore']])
        //What is kept and shown has no secret in it
        assert.deepStrictEqual(operation.error, {code: 'E_UNEXPECTED', raw: 'it said ***'})
        assert.doesNotMatch((await operations.logOf(id)).text, /the-token/)
        //It still has its node
        assert.strictEqual(operations.of('node2')?.id, id)
        await sleep(20)
        assert.strictEqual(done.length, 3)
        acts.leaveCluster = undefined
        await operations.decide(id, 'retry')
        operation = await operations.settled(id)
        assert.deepStrictEqual([operation.state, operation.error, done.slice(3)], ['succeeded', undefined, ['node2:leaveCluster', 'node2:deleteDisk', 'node2:forget']])
    })

    it('offers nothing but to go on when the deletion fails', async (): Promise<void> => {
        acts.deleteDisk = async (): Promise<void> => {
            throw new Error('input/output error')
        }
        const {id} = await operations.start(order('node2'))
        assert.deepStrictEqual((await operations.settled(id)).choices, ['retry'])
        await assert.rejects(operations.decide(id, 'restore'), {errno: 'E_CHOICE'})
        //Trying again does not open the way back, not even for a moment
        acts = {}
        const back: boolean[] = []
        operations.events.on('changed', (operation: Operation): unknown => back.push(operation.cancellable || !isPastLimit(operation)))
        await operations.decide(id, 'retry')
        assert.strictEqual((await operations.settled(id)).state, 'succeeded')
        assert.ok(back.length > 2 && !back.includes(true), back.join())
    })

    it('waits for a person, who chooses among what is offered', async (): Promise<void> => {
        let chosen: Choice | undefined
        acts.drain = async (context: StepContext): Promise<void> => void (chosen = await context.ask({code: 'WAIT_BUDGET'}, ['continue', 'force', 'cancel']))
        const {id} = await operations.start(order('node2'))
        await until((): boolean => written(id).operation.state === 'waiting')
        assert.deepStrictEqual([operations.get(id).waitingFor, written(id).operation.choices], [{code: 'WAIT_BUDGET'}, ['continue', 'force', 'cancel']])
        await assert.rejects(operations.decide(id, 'retry'), {errno: 'E_CHOICE'})
        await operations.decide(id, 'force')
        assert.strictEqual((await operations.settled(id)).state, 'succeeded')
        assert.strictEqual(chosen, 'force')
    })

    it('remembers with the operation what its steps need', async (): Promise<void> => {
        acts.cordon = ({remember}: StepContext): Promise<void> => remember({marks: {a: 1}})
        acts.drain = forever
        const {id} = await operations.start(order('node2', {input: {accepted: ['x']}}))
        await until((): boolean => operations.get(id).steps[1].state === 'running')
        await operations.stop()
        acts = {}
        let seen: unknown
        acts.powerOff = async ({memory, input}: StepContext): Promise<void> => void (seen = [memory, input])
        await open()
        await operations.resume()
        await operations.decide(id, 'continue')
        await operations.settled(id)
        assert.deepStrictEqual(seen, [{marks: {a: 1}}, {accepted: ['x']}])
    })

    //A stop aborts the steps. A power cut leaves the file as it was written last, which the test puts back
    for (const how of ['a stop', 'a power cut']) for (const [position, code] of REMOVAL.entries()) it(`${how} in the step ${code}: ${position < 4 ? 'a person decides, forth or back' : 'it goes on by itself'}`, async (): Promise<void> => {
        const interrupt = async (): Promise<string> => {
            acts = {[code]: forever}
            const {id} = await operations.start(order('node2'))
            await until((): boolean => operations.get(id).steps[position].state === 'running')
            await until((): boolean => written(id).operation.steps[position].state === 'running')
            const last: string = readFileSync(`${directory}/operations/${id}.json`, 'utf8')
            await operations.stop()
            if (how === 'a power cut') writeFileSync(`${directory}/operations/${id}.json`, last)
            acts = {}
            done.length = 0
            await open()
            assert.strictEqual(operations.get(id).state, 'interrupted')
            await operations.resume()
            return id
        }
        const rest: string[] = REMOVAL.slice(position).map((later: StepCode): string => `node2:${later}`)
        const id: string = await interrupt()
        if (position >= 4) {
            assert.strictEqual((await operations.settled(id)).state, 'succeeded')
            assert.deepStrictEqual(done, rest)
            return
        }
        await sleep(10)
        assert.deepStrictEqual([operations.get(id).state, operations.get(id).choices, done], ['interrupted', ['continue', 'restore'], []])
        await assert.rejects(operations.start(order('node2')), {errno: 'E_BUSY'})
        await operations.decide(id, 'continue')
        assert.strictEqual((await operations.settled(id)).state, 'succeeded')
        assert.deepStrictEqual(done, rest)
        done.length = 0
        const other: string = await interrupt()
        await operations.decide(other, position % 2 ? 'restore' : 'cancel')
        assert.strictEqual((await operations.settled(other)).state, 'cancelled')
        assert.deepStrictEqual(done, ['node2:undo'])
    })

    it('goes on with the way back after a restart, as somebody has decided', async (): Promise<void> => {
        acts = {drain: forever, undo: forever}
        const {id} = await operations.start(order('node2'))
        await until((): boolean => operations.get(id).steps[1].state === 'running')
        await operations.decide(id, 'cancel')
        await operations.stop()
        assert.strictEqual(written(id).operation.state, 'cancelling')
        acts = {}
        done.length = 0
        await open()
        await operations.resume()
        assert.strictEqual((await operations.settled(id)).state, 'cancelled')
        assert.deepStrictEqual(done, ['node2:undo'])
    })

    it('says so when the way back fails, and tries it again when asked to', async (): Promise<void> => {
        acts = {
            drain: forever,
            undo: async (): Promise<void> => {
                throw new Error('no')
            }
        }
        const {id} = await operations.start(order('node2'))
        await until((): boolean => operations.get(id).steps[1].state === 'running')
        await operations.decide(id, 'cancel')
        const operation: Operation = await operations.settled(id)
        assert.deepStrictEqual([operation.state, operation.error?.raw, operation.choices], ['failed', 'no', ['restore', 'continue']])
        acts = {}
        await operations.decide(id, 'restore')
        assert.strictEqual((await operations.settled(id)).state, 'cancelled')
    })

    it('tells the progress, but not more often than it is of use', async (): Promise<void> => {
        const container: Container = containers[0]
        const slow: Operations = await container.build(Operations, {progressInterval: 1000})
        slow.define('node.remove', removal)
        await slow.load()
        let told: number = 0
        slow.events.on('changed', (): unknown => told++)
        acts.drain = async ({progress}: StepContext): Promise<void> => {
            const before: number = told
            for (let pods: number = 0; pods <= 1000; pods++) progress(pods, 1000, 'pods')
            assert.ok(told - before <= 1, String(told - before))
        }
        const {id} = await slow.start(order('node2'))
        const operation: Operation = await slow.settled(id)
        assert.deepStrictEqual([operation.state, operation.steps[1].progress], ['succeeded', {done: 1000, total: 1000, unit: 'pods'}])
        await slow.stop()
    })

    it('keeps a log, which can be read in parts', async (): Promise<void> => {
        acts.drain = async ({log}: StepContext): Promise<void> => log('shop/web-1: refused')
        const {id} = await operations.start(order('node2'))
        await operations.settled(id)
        const {text, size} = await operations.logOf(id)
        assert.match(text, /^\S+Z cordon: begins\n[\s\S]*shop\/web-1: refused\n[\s\S]*succeeded\n$/)
        assert.deepStrictEqual(await operations.logOf(id, size), {text: '', size: size})
        assert.strictEqual((await operations.logOf(id, size - 10)).text, text.slice(-10))
        await assert.rejects(operations.logOf('nothing'), {errno: 'E_OPERATION_UNKNOWN'})
    })

    it('forgets the oldest ones that are over', async (): Promise<void> => {
        acts.prepare = async (context: StepContext): Promise<void> => {
            if (context.node === 'node0') await forever(context)
        }
        const first: Operation = await operations.start(order('node0', {kind: 'node.add', steps: ['prepare'], lane: undefined}))
        for (let index: number = 1; index <= 105; index++) await operations.settled((await operations.start(order(`node${index}`, {kind: 'node.add', steps: ['prepare'], lane: undefined}))).id)
        await until((): boolean => readdirSync(`${directory}/operations`).filter((name: string): boolean => name.endsWith('.json')).length <= 102)
        //The one that goes on is the oldest
        assert.strictEqual(operations.get(first.id).state, 'running')
    })

    it('starts although a file cannot be read', async (): Promise<void> => {
        writeFileSync(`${directory}/operations/damaged.json`, '{')
        await open()
        assert.deepStrictEqual(operations.all, [])
    })

    it('does not know an operation on something that is no node', async (): Promise<void> => {
        const known: Operation = await operations.start(order('node2', {kind: 'node.add', steps: ['prepare'], lane: undefined}))
        await operations.settled(known.id)
        const record = JSON.parse(readFileSync(`${directory}/operations/${known.id}.json`, 'utf8')) as { operation: Operation }
        const write = (id: string, node: string): void => writeFileSync(`${directory}/operations/${id}.json`, JSON.stringify({...record, operation: {...record.operation, id: id, node: node}}))
        write('edited0001', '../../outside')
        write('edited0002', 'node3')
        await open()
        assert.deepStrictEqual(operations.all.map(({node}: Operation): string | undefined => node).sort(), ['node2', 'node3'])
    })
})
