import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import type {NodeView} from 'shared'
import type {Attention, KubeObject, NamespaceSummary} from 'shared/health'
import type {NodeState} from '../nodes/state.ts'
import {brokenNodes, shareOf, troubledFirst, versionsOf, warned} from '../overview/cluster.ts'

const GIB: number = 2 ** 30

const node = (name: string, ready: boolean | undefined, more: Partial<NodeView> = {}): NodeView => ({
    name, kind: 'vm', role: 'agent', installation: 'installed', machine: {state: 'running', cpus: 2, memory: 2048, disk: '20G'},
    kubernetes: ready === undefined ? null : {ready, schedulable: true, version: 'v1'}, ...more
} as NodeView)

describe('The cluster in a few numbers', () => {
    it('adds up what the ready nodes use', () => {
        const nodes: NodeView[] = [node('a', true), node('b', true, {machine: null, kubernetes: {ready: true, schedulable: true, version: 'v2', capacity: {cpus: 4, memory: 1024}}}), node('c', false)]
        const load = {a: {cpu: .5, memory: GIB, pods: 3}, b: {cpu: 1, memory: GIB / 2, pods: 1}, c: {cpu: 2, memory: GIB, pods: 0}}
        assert.deepEqual(shareOf('cpu', nodes, load), {used: 1.5, of: 6, without: 1})
        assert.deepEqual(shareOf('memory', nodes, load), {used: 1.5 * GIB, of: 3 * GIB, without: 1})
        assert.deepEqual(versionsOf(nodes), ['v1', 'v2'])
    })

    it('leaves out a node that was not measured, its size too, and says so', () => {
        assert.deepEqual(shareOf('cpu', [node('a', true), node('b', true)], {a: {cpu: .5}}), {used: .5, of: 2, without: 1})
    })

    it('never takes what is not known for nothing', () => {
        assert.deepEqual(shareOf('cpu', [node('a', true), node('b', true)], {}), {of: 4, without: 0})
        assert.deepEqual(shareOf('cpu', [node('a', undefined)], {}), {of: 2, without: 0})
        assert.equal(shareOf('cpu', [node('a', undefined, {machine: null})], {}), undefined)
    })

    it('tells of a machine that is broken before Kubernetes knows it, once', () => {
        const nodes: NodeView[] = [node('a', true), node('b', undefined, {installation: 'failed'}), node('c', false)]
        const states: Map<string, NodeState> = new Map([['a', {mark: 'ok', word: 'ready'}], ['b', {mark: 'failed', word: 'failed'}], ['c', {mark: 'failed', word: 'notReady'}]])
        const told = [{id: 'c', mark: 'failed', subject: {kind: 'Node', name: 'c'}, reason: {code: 'nodeLost'}, actions: []}] as Attention[]
        assert.deepEqual(brokenNodes(nodes, states, told, ({name}, {word}) => `${name} ${word}`).map(({mark, subject, reason}) => [mark, subject.name, reason.raw]), [['failed', 'b', 'b failed']])
    })

    it('puts the namespaces with a trouble first, the others as they were', () => {
        const one = (name: string, needy: number): NamespaceSummary => ({name, needy} as NamespaceSummary)
        assert.deepEqual(troubledFirst([one('a', 0), one('b', 2), one('c', 0), one('d', 1)]).map(({name}) => name), ['b', 'd', 'a', 'c'])
    })

    it('keeps apart what has no word of its own, and leaves out what stands above or means nothing', () => {
        const event = (kind: string, name: string, reason: string, message: string = ''): KubeObject => ({metadata: {name: `${name}.${reason}`}, involvedObject: {kind, name, ...kind === 'Pod' ? {namespace: 'shop'} : {}}, reason, message, type: 'Warning', lastTimestamp: '2026-12-17T01:00:00Z'})
        const told = [{id: 'w', mark: 'failed', subject: {kind: 'Deployment', namespace: 'shop', name: 'web'}, reason: {code: 'crashLoop'}, actions: []}] as Attention[]
        const all = warned([event('Node', 'a', 'Rebooted'), event('Node', 'a', 'ImageGCFailed'), event('Pod', 'web-5d-x', 'BackOff'), event('Pod', 'api-1', 'FailedScheduling', 'skip schedule deleting pod: shop/api-1')], told)
        assert.deepEqual(all.map(({event: {reason}, count}) => [reason, count]), [['Rebooted', 1], ['ImageGCFailed', 1]])
    })

    it('makes one line of many events about the same trouble', () => {
        const event = (name: string, reason: string, at: string, count?: number): KubeObject => ({metadata: {name: `${name}.${at}`}, involvedObject: {kind: 'Pod', namespace: 'shop', name}, reason, message: '', type: 'Warning', lastTimestamp: at, ...count ? {count} : {}})
        const all = warned([event('web', 'BackOff', '2026-12-17T01:00:00Z', 3), event('api', 'FailedScheduling', '2026-12-17T03:00:00Z'), event('web', 'BackOff', '2026-12-17T02:00:00Z', 2), event('web', 'FailedMount', '2026-12-17T00:00:00Z')])
        assert.deepEqual(all.map(({event: {involvedObject}, count, at}) => [involvedObject.name, count, at.slice(11, 13)]), [['api', 1, '03'], ['web', 5, '02'], ['web', 1, '00']])
    })
})
