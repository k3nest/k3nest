import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import type {NodeView, Operation, OperationStep, StepCode, StepState} from 'shared'
import {FORMATS} from '../i18n/format.ts'
import {addressesOf} from '../nodes/addresses.ts'
import {isOver, segmentsOf, stateOf, type Segment} from '../nodes/state.ts'
import {dutiesIn, dutiesOfNode} from '../nodes/duty.ts'

function node(extra: Partial<NodeView> = {}): NodeView {
    const allowed = {allowed: true}
    return {
        name: 'node2', kind: 'vm', role: 'agent', architecture: 'aarch64', address: '10.89.0.12', installation: 'installed', machine: {state: 'running', cpus: 2, memory: 2048, disk: '20G'},
        kubernetes: {ready: true, schedulable: true, version: 'v1'}, operation: null, can: {console: allowed, drain: allowed, power: allowed, rebuild: allowed, remove: allowed, role: allowed, resize: allowed, recover: allowed}, ...extra
    }
}

const steps = (...all: [StepCode, StepState][]): OperationStep[] => all.map(([code, state]) => ({code, state}))

function operation(extra: Partial<Operation> = {}): Operation {
    return {id: '1', kind: 'node.add', by: {kind: 'supervisor'}, state: 'running', steps: [], cancellable: true, createdAt: new Date(0).toISOString(), ...extra}
}

describe('the state of a node', () => {
    const off = {state: 'stopped' as const, cpus: 2, memory: 2048, disk: '20G'}
    const cases: [string, NodeView, Operation | undefined, string, string][] = [
        ['ready', node(), undefined, 'ok', 'ready'],
        ['cordoned', node({kubernetes: {ready: true, schedulable: false, version: 'v1'}}), undefined, 'idle', 'cordoned'],
        ['not ready', node({kubernetes: {ready: false, schedulable: true, version: 'v1'}}), undefined, 'failed', 'notReady'],
        ['the API does not answer', node({kubernetes: null}), undefined, 'unknown', 'apiGone'],
        ['the API does not answer, and the machine is somebody\'s', node({kind: 'external', machine: null, kubernetes: null}), undefined, 'unknown', 'unsure'],
        ['a machine of somebody is ready', node({kind: 'external', machine: null}), undefined, 'ok', 'ready'],
        ['its machine has ended', node({machine: off}), undefined, 'failed', 'off'],
        ['being installed', node({installation: 'copying', kubernetes: null}), operation(), 'progress', 'working'],
        ['being removed', node(), operation({kind: 'node.remove'}), 'progress', 'leaving'],
        ['not installed', node({installation: 'failed', kubernetes: null}), undefined, 'failed', 'failed'],
        ['not installed, and not started', node({installation: 'failed', kubernetes: null, machine: off}), undefined, 'failed', 'unfinished'],
        ['started again', node({machine: off}), operation({kind: 'node.start'}), 'progress', 'starting'],
        ['not known to Kubernetes', node({kubernetes: {ready: false, schedulable: false, version: ''}}), undefined, 'failed', 'unknown'],
        ['waiting for a decision', node(), operation({kind: 'node.remove', state: 'waiting', choices: ['force']}), 'warning', 'asking'],
        ['interrupted', node(), operation({kind: 'node.remove', state: 'interrupted', choices: ['continue', 'restore']}), 'warning', 'asking'],
        ['stopped by a failure that can be tried again', node(), operation({kind: 'node.remove', state: 'failed', choices: ['retry', 'restore']}), 'failed', 'asking'],
        ['waiting for another operation', node(), operation({state: 'waiting', waitingFor: {code: 'WAIT_QUEUED'}}), 'warning', 'working'],
        ['not installed, and in the cluster all the same', node({installation: 'failed'}), undefined, 'warning', 'failedButReady']
    ]
    it('starts as long as k3nest starts its virtual machines, and no longer than until it is ready', () => {
        const word = (view: NodeView): string => `${stateOf(view, undefined, undefined, true).mark} ${stateOf(view, undefined, undefined, true).word}`
        assert.equal(word(node({kubernetes: null})), 'progress starting')
        assert.equal(word(node({kubernetes: {ready: false, schedulable: true, version: 'v1'}})), 'progress starting')
        assert.equal(word(node()), 'ok ready')
        assert.equal(word(node({machine: off, kubernetes: null})), 'failed off')
        //Nobody here has switched it on: it comes back once the cluster is there
        assert.equal(word(node({kind: 'external', machine: null, kubernetes: null})), 'progress returning')
        assert.equal(word(node({kind: 'external', machine: null, kubernetes: {ready: false, schedulable: true, version: 'v1'}})), 'progress returning')
        assert.equal(word(node({kind: 'external', machine: null})), 'ok ready')
    })
    for (const [name, view, running, mark, word] of cases) it(name, () => assert.deepEqual([stateOf(view, running).mark, stateOf(view, running).word], [mark, word]))
})

describe('an operation', () => {
    it('is over when nobody can do anything with it any more', () => {
        assert.deepEqual([operation({state: 'succeeded'}), operation({state: 'cancelled'}), operation({state: 'failed'}), operation({state: 'failed', choices: ['retry']}), operation({state: 'interrupted', choices: ['continue']}), operation()].map(isOver), [true, true, true, false, false, false])
    })
})

describe('the build track', () => {
    const track = (all: OperationStep[]): string[] => segmentsOf(all).map(({code, state}: Segment) => `${code} ${state}`)

    it('folds the steps of the supervisor', () => {
        assert.deepEqual(track(steps(['prepare', 'done'], ['start', 'done'], ['reach', 'running'], ['copy', 'pending'], ['install', 'pending'], ['waitReady', 'pending'], ['sync', 'pending'])),
            ['prepare done', 'power running', 'copy pending', 'install pending', 'ready pending'])
    })

    it('runs between two steps of one part', () => {
        assert.deepEqual(track(steps(['start', 'done'], ['reach', 'pending'])), ['power running'])
    })

    it('shows where it has failed', () => {
        assert.deepEqual(track(steps(['install', 'done'], ['waitReady', 'failed'], ['sync', 'pending'])), ['install done', 'ready failed'])
    })

    it('draws the point of no return from the data', () => {
        const all: OperationStep[] = steps(['drain', 'done'], ['powerOff', 'running'], ['leaveCluster', 'pending'], ['deleteDisk', 'pending'], ['forget', 'pending'])
        all[3].limit = true
        assert.deepEqual(segmentsOf(all).map(({limit}: Segment) => limit), [false, false, false, true])
    })

    it('knows a share only where an amount is known', () => {
        const all: OperationStep[] = steps(['copy', 'running'], ['install', 'running'])
        all[0].progress = {done: 30, total: 120, unit: 'bytes'}
        assert.deepEqual(segmentsOf(all).map(({share}: Segment) => share), [.25, undefined])
    })

    it('gives a step it does not know a part of its own', () => {
        assert.deepEqual(track(steps(['tailnet' as StepCode, 'running'])), ['tailnet running'])
    })
})

describe('the addresses of a node', () => {
    const typed = (host: string) => addressesOf({address: host, external: {host, port: 22, os: ''}})[0].kind

    it('says which is which: the one somebody typed, and the one inside the cluster', () => {
        assert.deepEqual(addressesOf(node({address: '10.89.0.12'})), [{kind: 'cluster', value: '10.89.0.12'}])
        assert.deepEqual(addressesOf({address: '100.64.0.5', external: {host: '203.0.113.9', port: 22, os: '', tailnet: '100.64.0.5'}}), [{kind: 'public', value: '203.0.113.9'}, {kind: 'cluster', value: '100.64.0.5'}])
        assert.deepEqual(addressesOf(node({address: '10.89.0.12', lan: {address: '192.168.1.51', active: true}})), [{kind: 'lan', value: '192.168.1.51'}, {kind: 'cluster', value: '10.89.0.12'}])
        //The container is not in that network: nobody reaches it there
        assert.deepEqual(addressesOf(node({address: '10.89.0.12', lan: {address: '192.168.1.51', active: false}})), [{kind: 'cluster', value: '10.89.0.12'}])
        //It has not joined yet
        assert.deepEqual(addressesOf({address: '203.0.113.9', external: {host: '203.0.113.9', port: 22, os: ''}}), [{kind: 'public', value: '203.0.113.9'}])
    })

    it('calls public only what is on the internet', () => {
        assert.deepEqual(['203.0.113.9', '172.32.0.1', '100.128.0.1', '192.168.1.20', '10.0.0.5', '172.16.0.4', '100.100.2.2', 'box.example.org'].map(typed), ['public', 'public', 'public', 'lan', 'lan', 'lan', 'lan', 'host'])
    })
})

describe('what is used of the memory of a node', () => {
    it('is in the unit of the whole', () => {
        const mib = (value: number): number => value * 2 ** 20
        assert.deepEqual([FORMATS.zh.share(mib(481), mib(961)), FORMATS.zh.share(mib(717), mib(1536)), FORMATS.zh.share(undefined, mib(961))], ['481 / 961 MiB', '0.7 / 1.5 GiB', '— / 961 MiB'])
    })
})

describe('What a node does', () => {
    const server = {role: 'server', kubernetes: {ready: true, schedulable: true, version: 'v1'}} as const
    it('is what Kubernetes says, and what is usual for its role until then', () => {
        assert.deepEqual(dutiesOfNode({...server, kubernetes: null}), ['controlPlane', 'etcd', 'workloads'])
        //It has just joined: not a member of etcd yet
        assert.deepEqual(dutiesOfNode({...server, kubernetes: {...server.kubernetes, duties: ['controlPlane', 'workloads']}}), ['controlPlane', 'workloads'])
        assert.deepEqual(dutiesOfNode({role: 'agent', kubernetes: {...server.kubernetes, duties: []}}), [], 'closed to new pods')
    })

    it('changes with its role, but not whether it takes workloads', () => {
        assert.deepEqual(dutiesIn(server, 'agent'), ['workloads'])
        assert.deepEqual(dutiesIn({role: 'agent', kubernetes: {...server.kubernetes, duties: ['tainted']}}, 'server'), ['controlPlane', 'etcd', 'tainted'])
        assert.deepEqual(dutiesIn({role: 'agent', kubernetes: {...server.kubernetes, duties: []}}, 'server'), ['controlPlane', 'etcd'])
    })
})
