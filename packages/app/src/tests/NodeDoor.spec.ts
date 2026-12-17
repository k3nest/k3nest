import {after, before, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {Component} from 'lakutata'
import {readdirSync, readFileSync} from 'node:fs'
import {setTimeout as sleep} from 'node:timers/promises'
import type {NodeView, Operation, OperationKind, Plan, Role, StructureChange} from 'shared'
import type {StructureConfirmation} from '../components/Structure.js'
import type {Audit} from '../components/Audit.js'
import type {Confirmation} from '../components/NodeLifecycle.js'
import {BusyException, OperationUnknownException, PlanChangedException} from '../exceptions/RefusedException.js'
import type {Choice} from '../lib/operations.js'
import {type Answer, Browser, PASSWORD, type Request} from './fixtures/Browser.js'
import {UI} from './fixtures/UI.js'

/**
 * What got through to the nodes: nothing that was refused may be here
 */
const ordered: unknown[][] = []

/**
 * What an order fails with once its plan is made
 */
let failure: Error | undefined

/**
 * Keeps a plan from being finished
 */
let held: Promise<void> | undefined

const operation = (id: string, node: string, kind: OperationKind): Operation => ({id: id, node: node, kind: kind, by: {kind: 'command'}, state: 'waiting', steps: [], cancellable: true, createdAt: ''})

const OPERATIONS: Readonly<Record<string, Operation>> = {
    removing01: operation('removing01', 'node2', 'node.remove'),
    rebuilding: operation('rebuilding', 'node3', 'node.rebuild'),
    starting01: operation('starting01', 'node2', 'node.start'),
    adding0001: operation('adding0001', 'node4', 'node.add')
}

const planOf = (kind: OperationKind, inCluster: boolean): Plan => ({kind: kind, hash: 'h', findings: [], steps: inCluster ? ['leaveCluster', 'deleteDisk'] : ['deleteDisk'], startable: true, confirm: 'simple'})

/**
 * The life of nodes as far as the actions see it: a plan takes its time, then whoever ordered is looked at once more
 */
class PlayedLifecycle extends Component {
    public sizeOf = (): object => ({cpus: 2, memory: 2048, disk: '20G'})

    public async planAdd(...args: unknown[]): Promise<Plan> {
        await held
        ordered.push(['planAdd', args[0], args[1]])
        return planOf('node.add', false)
    }

    public async planRemoval(name: string, kind: OperationKind): Promise<Plan> {
        await held
        return {...planOf(kind, name !== 'failed'), hash: `${name} ${kind}`}
    }

    public async add(size: object, count: number, role: string, by: Operation['by'], options: { plan?: string, force?: boolean, vouch?: (plan: Plan) => void }): Promise<Operation[]> {
        await held
        options.vouch?.(planOf('node.add', false))
        ordered.push(['add', size, count, role, by, options.plan, options.force])
        return Array.from({length: count}, (_: unknown, index: number): Operation => operation(`adding000${index}`, `node${index + 4}`, 'node.add'))
    }

    public async remove(name: string, kind: OperationKind, {vouch, ...confirmation}: Confirmation): Promise<Operation> {
        await held
        if (failure) throw failure
        vouch?.(planOf(kind, name !== 'failed'))
        ordered.push([kind, name, confirmation])
        return operation('removing02', name, kind)
    }

    public async planDrain(): Promise<Plan> {
        return planOf('node.drain', false)
    }

    public async drainNode(name: string, confirmation: Confirmation): Promise<Operation> {
        return this.remove(name, 'node.drain', confirmation)
    }

    public async start(name: string, by: Operation['by']): Promise<Operation> {
        ordered.push(['start', name, by])
        return operation('starting02', name, 'node.start')
    }
}

class PlayedOperations extends Component {
    public readonly all: Operation[] = Array.from({length: 60}, (_: unknown, index: number): Operation => operation(`id${String(60 - index).padStart(8, '0')}`, index % 2 ? 'node3' : 'node2', 'node.remove'))

    public get(id: string): Operation {
        const found: Operation | undefined = OPERATIONS[id]
        if (!found) throw new OperationUnknownException('There is no operation {id}', {id: id})
        return found
    }

    public async logOf(id: string, after: number): Promise<{ text: string, size: number }> {
        return {text: `${id} from ${after}`, size: 1}
    }

    public async decide(id: string, choice: Choice): Promise<Operation> {
        ordered.push(['decide', id, choice])
        return OPERATIONS[id]
    }
}

class PlayedViews extends Component {
    public readonly all: object[] = [{name: 'node1'}]

    public get(name: string): Pick<NodeView, 'name' | 'installation'> {
        return {name: name, installation: name.startsWith('failed') ? 'failed' : 'installed'}
    }
}

class PlayedCapacity extends Component {
    public async facts(): Promise<object> {
        return {cpus: 4}
    }
}

class Nothing extends Component {
}

class PlayedRecovery extends Component {
    public async plan(name: string): Promise<Plan> {
        return {...planOf('cluster.recover', true), steps: ['resetEtcd'], findings: [{code: 'ROLE_RESTARTS', level: 'note', group: 'cluster', params: {node: name}}]}
    }

    public async recover(name: string, {vouch, ...confirmation}: Confirmation): Promise<Operation> {
        await held
        vouch?.(planOf('cluster.recover', true))
        ordered.push(['recover', name, confirmation])
        return operation('recovering', name, 'cluster.recover')
    }
}

class PlayedStructure extends Component {
    public async plan(changes: StructureChange[]): Promise<object> {
        ordered.push(['planStructure', changes])
        return {hash: '0123456789abcdef', findings: [], parts: [], startable: true}
    }

    public readonly ranges: object = {pods: '10.42.0.0/16', services: '10.43.0.0/16', machines: '10.89.0.0/24'}

    public async apply(changes: StructureChange[], {vouch, ...confirmation}: StructureConfirmation, _signal: AbortSignal, told: (operation: Operation, change: StructureChange) => void): Promise<Operation[]> {
        await held
        vouch?.()
        ordered.push(['structure', changes, confirmation])
        return changes.map((change: StructureChange, index: number): Operation => {
            const ordered: Operation = operation(`changing0${index}`, 'node' in change ? change.node : `new${index}`, 'node.role')
            told(ordered, change)
            return ordered
        })
    }
}

const HASH: string = '0123456789abcdef'

/**
 * The actions on nodes and operations behind the real door, for a viewer, an operator and an administrator
 */
describe('Nodes behind the door', {timeout: 60000}, (): void => {
    let ui: UI
    const browsers: Partial<Record<Role, Browser>> = {}
    const as = (role: Role): Browser => browsers[role]!

    before(async (): Promise<void> => {
        ui = await UI.launch({
            nodes: {
                lifecycle: {class: PlayedLifecycle}, operations: {class: PlayedOperations}, nodeViews: {class: PlayedViews}, capacity: {class: PlayedCapacity},
                reconciler: {class: Nothing}, host: {class: Nothing}, externalMachines: {class: Nothing}, structure: {class: PlayedStructure}, recovery: {class: PlayedRecovery}, outsideConnection: {class: Nothing}
            }
        })
        browsers.administrator = await ui.administrator()
        browsers.operator = await ui.person('olga', 'operator')
        browsers.viewer = await ui.person('victor', 'viewer')
    })

    after((): Promise<void> => ui.stop())

    beforeEach((): void => {
        ordered.length = 0
        failure = held = undefined
    })

    const post = (body: unknown): Request => ({method: 'POST', body: body})

    const change = (...changes: object[]): Request => post({changes: changes, plan: HASH})

    const rebuild = (name: string): Request => ({method: 'POST', body: {plan: 'h', allow: ['localVolumes'], confirm: name}})

    const outcome = ({status, body}: Answer): string => `${status}${body.errno ? ` ${body.errno}` : ''}${body.params?.permission ? ` ${body.params.permission}` : ''}`

    /**
     * The session of somebody whose password was typed long ago. The one of a browser is known by its cookie only
     */
    async function forgetPassword(browser: Browser): Promise<void> {
        const sessions = await ui.object('sessions') as unknown as { byCookie(cookie: string): { confirm(typed: boolean): void } }
        sessions.byCookie(browser.cookie.split('=')[1]).confirm(false)
    }

    const typePassword = (browser: Browser): Promise<Answer> => browser.send('/api/session/confirm', post({password: PASSWORD}))

    /**
     * What is in the audit log
     */
    async function entries(): Promise<Record<string, unknown>[]> {
        await (await ui.object<Audit>('audit')).written()
        return readdirSync(`${ui.storage}/audit`).flatMap((name: string): Record<string, unknown>[] =>
            readFileSync(`${ui.storage}/audit/${name}`, 'utf8').trim().split('\n').map((line: string): Record<string, unknown> => JSON.parse(line) as Record<string, unknown>))
    }

    it('lets each role do what it may, and nobody else', async (): Promise<void> => {
        const add: Request = change({do: 'add', role: 'agent', memory: 4096})
        //What, then the answers for a viewer, an operator and an administrator
        const cases: [string, Request, string, string, string][] = [
            ['/api/nodes', {}, '200', '200', '200'],
            ['/api/nodes/node2', {}, '200', '200', '200'],
            ['/api/host', {}, '200', '200', '200'],
            ['/api/nodes/node2/rebuild/plan', {}, '403 E_FORBIDDEN nodes.rebuild', '403 E_FORBIDDEN nodes.rebuild', '200'],
            ['/api/operations', {}, '200', '200', '200'],
            ['/api/operations/removing01', {}, '200', '200', '200'],
            ['/api/operations/removing01/log?after=12', {}, '200', '200', '200'],
            ['/api/structure', add, '403 E_FORBIDDEN nodes.add', '403 E_FORBIDDEN nodes.add', '202'],
            ['/api/structure/plan', post({changes: [{do: 'role', node: 'node2', role: 'server'}]}), '403 E_FORBIDDEN nodes.add', '403 E_FORBIDDEN nodes.add', '200'],
            ['/api/structure', change({do: 'role', node: 'node2', role: 'server'}), '403 E_FORBIDDEN nodes.add', '403 E_FORBIDDEN nodes.add', '202'],
            ['/api/structure', change({do: 'remove', node: 'node2'}), '403 E_FORBIDDEN nodes.add', '403 E_FORBIDDEN nodes.add', '202'],
            ['/api/nodes/node2/rebuild', rebuild('node2'), '403 E_FORBIDDEN nodes.rebuild', '403 E_FORBIDDEN nodes.rebuild', '202'],
            ['/api/nodes/failed/rebuild', rebuild('failed'), '403 E_FORBIDDEN nodes.rebuild', '403 E_FORBIDDEN nodes.rebuild', '202'],
            ['/api/nodes/node2/recover/plan', {}, '403 E_FORBIDDEN nodes.rebuild', '403 E_FORBIDDEN nodes.rebuild', '200'],
            ['/api/nodes/node2/recover', rebuild('node2'), '403 E_FORBIDDEN nodes.change', '403 E_FORBIDDEN nodes.change', '202'],
            ['/api/nodes/node2/power', post({action: 'start'}), '403 E_FORBIDDEN nodes.power', '202', '202'],
            ['/api/operations/starting01/decide', post({choice: 'retry'}), '403 E_FORBIDDEN operations.decide', '202', '202'],
            ['/api/operations/adding0001/decide', post({choice: 'cancel'}), '403 E_FORBIDDEN operations.decide', '403 E_FORBIDDEN nodes.add', '202'],
            ['/api/operations/removing01/decide', post({choice: 'force'}), '403 E_FORBIDDEN operations.decide', '403 E_FORBIDDEN nodes.remove', '202'],
            ['/api/operations/removing01/decide', post({choice: 'cancel'}), '403 E_FORBIDDEN operations.decide', '403 E_FORBIDDEN nodes.remove', '202'],
            ['/api/operations/rebuilding/decide', post({choice: 'continue'}), '403 E_FORBIDDEN operations.decide', '403 E_FORBIDDEN nodes.rebuild', '202']
        ]
        for (const [path, request, ...wanted] of cases) for (const [position, role] of (['viewer', 'operator', 'administrator'] as const).entries()) {
            ordered.length = 0
            assert.strictEqual(outcome(await as(role).send(path, request)), wanted[position], `${role}: ${request.method ?? 'GET'} ${path} ${JSON.stringify(request.body ?? '')}`)
            if (wanted[position].startsWith('403')) assert.deepStrictEqual(ordered, [], `${role}: ${path}`)
        }
    })

    it('has no action on a node or an operation that nobody looked at here', async (): Promise<void> => {
        const {actions} = (await ui.app.getObject('entrypoint') as unknown as { getHttpActions(): { actions: { route: string, groups: string[] }[] } }).getHttpActions()
        const found: string[] = actions.filter(({route}): boolean => /^\/api\/(nodes|host|operations|structure|machines)/.test(route)).map(({route, groups}): string => `${route.replace(/\/$/, '')} ${groups.join()}`).sort()
        assert.deepStrictEqual(found, [
            '/api/host cluster.view',
            '/api/machines/introduce nodes.add',
            '/api/machines/plan nodes.add',
            '/api/nodes cluster.view',
            '/api/nodes/:name cluster.view',
            '/api/nodes/:name/drain nodes.change',
            '/api/nodes/:name/drain/plan nodes.rebuild',
            '/api/nodes/:name/power nodes.power',
            '/api/nodes/:name/rebuild nodes.rebuild',
            '/api/nodes/:name/rebuild/plan nodes.rebuild',
            '/api/nodes/:name/recover nodes.change',
            '/api/nodes/:name/recover/plan nodes.rebuild',
            '/api/operations cluster.view',
            '/api/operations/:id cluster.view',
            '/api/operations/:id/decide operations.decide',
            '/api/operations/:id/log cluster.view',
            '/api/structure nodes.add',
            '/api/structure/plan nodes.add',
            '/api/structure/ranges cluster.view',
            '/api/structure/ranges nodes.add'
        ])
    })

    it('asks for the password again before something is destroyed, and not to stop it', async (): Promise<void> => {
        const alice: Browser = as('administrator')
        await forgetPassword(alice)
        const cases: [string, Request, string][] = [
            ['/api/nodes/node2/rebuild', rebuild('node2'), '403 E_CONFIRM'],
            ['/api/nodes/node2/recover', rebuild('node2'), '403 E_CONFIRM'],
            ['/api/nodes/node2/drain', rebuild('node2'), '403 E_CONFIRM'],
            ['/api/structure', change({do: 'add', role: 'agent'}, {do: 'role', node: 'node2', role: 'server'}), '403 E_CONFIRM'],
            ['/api/structure', change({do: 'remove', node: 'node2'}), '403 E_CONFIRM'],
            ['/api/operations/removing01/decide', post({choice: 'force'}), '403 E_CONFIRM'],
            ['/api/operations/removing01/decide', post({choice: 'retry'}), '403 E_CONFIRM'],
            ['/api/operations/rebuilding/decide', post({choice: 'continue'}), '403 E_CONFIRM']
        ]
        for (const [path, request, wanted] of cases) assert.strictEqual(outcome(await alice.send(path, request)), wanted, path)
        assert.deepStrictEqual(ordered, [])
        //New machines of this host take nothing away
        assert.strictEqual(outcome(await alice.send('/api/structure', change({do: 'add', role: 'agent'}))), '202')
        //Nothing is lost with a node that was never finished, nor by going back
        assert.strictEqual(outcome(await alice.send('/api/nodes/failed/rebuild', rebuild('failed'))), '202')
        assert.strictEqual(outcome(await alice.send('/api/operations/removing01/decide', post({choice: 'cancel'}))), '202')
        assert.strictEqual(outcome(await alice.send('/api/operations/adding0001/decide', post({choice: 'retry'}))), '202')
        //One that has failed, and has joined the cluster since, runs something: the plan says so
        assert.strictEqual(outcome(await alice.send('/api/nodes/failed2/rebuild', rebuild('failed2'))), '403 E_CONFIRM')
        assert.strictEqual((await typePassword(alice)).status, 200)
        for (const [path, request] of cases) assert.strictEqual(outcome(await alice.send(path, request)), '202', path)
    })

    it('takes no order of somebody whose session has ended while the plan was made', async (): Promise<void> => {
        const orders: [string, Request][] = [
            ['/api/nodes/node2/rebuild', rebuild('node2')], ['/api/nodes/node2/recover', rebuild('node2')], ['/api/structure', change({do: 'add', role: 'agent'})]
        ]
        for (const [path, request] of orders) {
            const browser: Browser = ui.browser()
            assert.strictEqual((await browser.enter('/api/session', {username: 'alice', password: PASSWORD})).status, 200)
            let release: () => void
            held = new Promise((resolve: () => void): void => void (release = resolve))
            const answer: Promise<Answer> = browser.send(path, request)
            await sleep(100)
            const other: Browser = ui.browser()
            Object.assign(other, {cookie: browser.cookie, key: browser.key})
            assert.strictEqual((await other.send('/api/session', {method: 'DELETE'})).status, 200)
            release!()
            assert.strictEqual(outcome(await answer), '401 E_SIGN_IN', path)
        }
        assert.deepStrictEqual(ordered, [])
    })

    it('takes what the page sends, and nothing else', async (): Promise<void> => {
        const alice: Browser = as('administrator')
        await alice.send('/api/nodes/node2/rebuild', rebuild('node2'))
        //Who it is says the session
        assert.deepStrictEqual(ordered, [['node.rebuild', 'node2', {by: {kind: 'user', name: 'alice'}, plan: 'h', allow: ['localVolumes'], confirm: 'node2'}]])
        for (const path of ['/api/nodes/..%2Fx', '/api/operations/..%2f..%2fetc']) assert.strictEqual((await alice.send(path)).status, 400, path)
        assert.strictEqual(outcome(await alice.send('/api/operations/removing01/decide', post({choice: 'destroy'}))), '400 E_INVALID_VALUE')
        assert.strictEqual(outcome(await alice.send('/api/operations/unknown001/decide', post({choice: 'force'}))), '404 E_OPERATION_UNKNOWN')
        //What is in the address of a write is not read: addresses are logged, and can be sent by a link
        assert.strictEqual(outcome(await alice.send('/api/nodes/node2/rebuild?plan=h', {method: 'POST'})), '400 E_INVALID_VALUE')
        ordered.length = 0
        const sent: Request = post({changes: [{do: 'add', role: 'server', disk: '30G', lan: '192.168.1.60', node: 'x', machine: undefined}, {do: 'remove', node: 'node2', role: 'agent'}], plan: HASH, allow: ['node2/unmanaged'], confirm: 'node2'})
        assert.strictEqual(outcome(await alice.send('/api/structure', sent)), '202')
        assert.deepStrictEqual(ordered, [['structure', [{do: 'add', role: 'server', count: 1, disk: '30G', lan: '192.168.1.60'}, {do: 'remove', node: 'node2'}], {by: {kind: 'user', name: 'alice'}, plan: HASH, allow: ['node2/unmanaged'], confirm: 'node2'}]])
        //A change without what belongs to it is refused before anything is read
        ordered.length = 0
        for (const wrong of [{do: 'add'}, {do: 'add', role: 'agent', lan: '192.168.1'}, {do: 'role', node: 'node2'}, {do: 'resize', node: 'node2', cpus: 2}, {do: 'remove'}, {do: 'join'}, {do: 'restart', node: 'node2'}, {do: 'add', role: 'agent', cpus: 0}, {do: 'add', role: 'agent', cpus: 1.5}, {do: 'add', role: 'agent', memory: 1}, {do: 'add', role: 'agent', disk: '20G,x=y'}, {do: 'add', role: 'agent', disk: '20'}, {do: 'add', role: 'agent', count: 100}, {do: 'add', role: 'boss'}, {do: 'role', node: '../x', role: 'server'}]) assert.strictEqual(outcome(await alice.send('/api/structure', change(wrong))), '400 E_INVALID_VALUE', JSON.stringify(wrong))
        assert.strictEqual(outcome(await alice.send('/api/structure', change())), '400 E_INVALID_VALUE', 'no change')
        assert.deepStrictEqual(ordered, [])
    })

    it('says with a code and its parameters why something is refused', async (): Promise<void> => {
        const alice: Browser = as('administrator')
        failure = new BusyException('{node} is busy', {node: 'node2', operation: 'x'})
        const {status, body} = await alice.send('/api/nodes/node2/rebuild', rebuild('node2'))
        assert.deepStrictEqual([status, body.errno, body.params], [409, 'E_BUSY', {node: 'node2', operation: 'x'}])
        failure = new PlanChangedException('changed')
        assert.strictEqual(outcome(await alice.send('/api/nodes/node2/rebuild', rebuild('node2'))), '409 E_PLAN_CHANGED')
    })

    it('lists the operations in pages', async (): Promise<void> => {
        const victor: Browser = as('viewer')
        const first: Operation[] = (await victor.send('/api/operations')).body.data
        assert.deepStrictEqual([first.length, first[0].id], [50, 'id00000060'])
        const rest: Operation[] = (await victor.send(`/api/operations?cursor=${first.at(-1)!.id}`)).body.data
        assert.deepStrictEqual([rest.length, rest[0].id], [10, 'id00000010'])
        assert.strictEqual((await victor.send('/api/operations?node=node3')).body.data.length, 30)
    })

    it('makes few plans at the same time', async (): Promise<void> => {
        let release: () => void
        held = new Promise((resolve: () => void): void => void (release = resolve))
        const plan = (): Promise<Answer> => as('administrator').send('/api/nodes/node2/rebuild/plan')
        const waiting: Promise<Answer>[] = [plan(), plan()]
        await sleep(100)
        assert.strictEqual(outcome(await plan()), '429 E_LIMIT')
        release!()
        assert.deepStrictEqual((await Promise.all(waiting)).map(({status}: Answer): number => status), [200, 200])
        held = undefined
        assert.strictEqual(outcome(await plan()), '200')
    })

    it('writes down who ordered and decided what, and who was not let', async (): Promise<void> => {
        const before: number = (await entries()).length
        const [alice, olga] = [as('administrator'), as('operator')]
        await alice.send('/api/structure', change({do: 'add', role: 'agent', memory: 2048}))
        await alice.send('/api/nodes/node2/rebuild', rebuild('node2'))
        await alice.send('/api/nodes/failed/rebuild', post({plan: 'h'}))
        await alice.send('/api/operations/removing01/decide', post({choice: 'force'}))
        await olga.send('/api/nodes/node2/power', post({action: 'start'}))
        await olga.send('/api/operations/removing01/decide', post({choice: 'force'}))
        const said: string[] = (await entries()).slice(before).map(({name, action, result, target, operation: id, reason, memory, lost, choice, kind}): string =>
            [name, action, result, target, id, reason, memory, lost, choice, kind].filter((part: unknown): boolean => part !== undefined).join(' '))
        assert.deepStrictEqual(said, [
            'alice node.role done new0 changing00 2048',
            'alice node.rebuild done node2 removing02 localVolumes',
            'alice node.rebuild done failed removing02',
            'alice operation.decide done node2 removing01 force node.remove',
            'olga node.start done node2 starting02',
            'olga request refused POST /api/operations/removing01/decide E_FORBIDDEN'
        ])
        assert.ok(!JSON.stringify(await entries()).includes(PASSWORD))
    })
})
