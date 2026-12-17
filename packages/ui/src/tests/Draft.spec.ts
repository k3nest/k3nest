import assert from 'node:assert'
import {describe, it} from 'node:test'
import type {NodeView, StructureChange} from 'shared'
import {busyOf, changesOf, piecesOf, settled, undone, withRole, withSize, without, type Draft, type Piece, type Size} from '../structure/draft.ts'

const yes = {allowed: true}
const node = (name: string, role: 'server' | 'agent', extra: Partial<NodeView> = {}): NodeView => ({
    name, kind: 'vm', role, architecture: 'aarch64', address: '10.89.0.11', installation: 'installed', machine: {state: 'running', cpus: 2, memory: 2048, disk: '20G'},
    kubernetes: {ready: true, schedulable: true, version: 'v1'}, operation: null, can: {console: yes, drain: yes, power: yes, rebuild: yes, remove: yes, role: yes, resize: yes, recover: yes}, ...extra
})
const NODES: NodeView[] = [node('node10', 'agent'), node('node2', 'agent'), node('node1', 'server')]
const SIZE: Size = {cpus: 2, memory: 2048, disk: 20}
const added = (id: string, size: Size = SIZE): Draft => ({id, do: 'add', role: 'agent', size})
const roles = (drafts: Draft[]): string[] => piecesOf(NODES, drafts).map(({id, role, draft}: Piece) => `${id} ${role}${draft ? ` ${draft.do}` : ''}`)

describe('What is planned for the structure of the cluster', () => {
    it('shows the nodes in the order of their names, then the new ones', () => {
        assert.deepStrictEqual(roles([added('new-1'), {id: 'node2', do: 'role', role: 'server'}]), ['node1 server', 'node2 server role', 'node10 agent', 'new-1 agent add'])
    })

    it('forgets a change that gives back what is there', () => {
        const moved: Draft[] = withRole([], 'node2', 'server', NODES)
        assert.deepStrictEqual(changesOf(moved), [{do: 'role', node: 'node2', role: 'server'}])
        assert.deepStrictEqual(withRole(moved, 'node2', 'agent', NODES), [])
        assert.deepStrictEqual(withSize([], 'node2', SIZE, NODES), [])
        assert.deepStrictEqual(changesOf(withSize([], 'node2', {...SIZE, disk: 40}, NODES)), [{do: 'resize', node: 'node2', cpus: 2, memory: 2048, disk: '40G'}])
    })

    it('has one change for a node: the last one', () => {
        const sized: Draft[] = withSize([], 'node2', {...SIZE, cpus: 4}, NODES)
        assert.deepStrictEqual(roles(withRole(sized, 'node2', 'server', NODES)), ['node1 server', 'node2 server role', 'node10 agent'])
        const leaving: Draft[] = without(sized, 'node2')
        assert.deepStrictEqual(changesOf(leaving), [{do: 'remove', node: 'node2'}])
        //Dragged to the servers, it stays after all
        assert.deepStrictEqual(changesOf(withRole(leaving, 'node2', 'server', NODES)), [{do: 'role', node: 'node2', role: 'server'}])
        assert.deepStrictEqual(undone(leaving, 'node2'), [])
    })

    it('changes a node that is not there yet where it is planned', () => {
        const drafts: Draft[] = withSize(withRole([added('new-1'), added('new-2')], 'new-1', 'server', NODES), 'new-2', {...SIZE, cpus: 4}, NODES)
        assert.deepStrictEqual(changesOf(drafts), [{do: 'add', role: 'server', count: 1, cpus: 2, memory: 2048, disk: '20G'}, {do: 'add', role: 'agent', count: 1, cpus: 4, memory: 2048, disk: '20G'}] satisfies StructureChange[])
        assert.deepStrictEqual(without(drafts, 'new-1').map(({id}: Draft) => id), ['new-2'])
        const machine = {host: 'h', port: 22, hostKey: 'k', name: 'cloud', role: 'agent' as const, user: 'root', password: 'p'}
        assert.deepStrictEqual(changesOf(withRole([{id: 'new-3', do: 'join', machine}], 'new-3', 'server', NODES)), [{do: 'join', machine: {...machine, role: 'server'}}])
    })

    it('asks for machines that are alike in one change', () => {
        assert.deepStrictEqual(changesOf([added('new-1'), added('new-2'), added('new-3', {...SIZE, disk: 40})]).map((change: StructureChange) => change.do === 'add' && change.count), [2, 1])
        //One with an address of its own in the local network is like no other
        const own = {...added('new-2'), lan: '192.168.1.60'} as Draft
        assert.deepStrictEqual(changesOf([added('new-1'), own, added('new-3')]).map((change: StructureChange) => change.do === 'add' && [change.count, change.lan]), [[2, undefined], [1, '192.168.1.60']])
    })

    it('drops what means nothing any more, and keeps what only has to wait', () => {
        const drafts: Draft[] = [{id: 'gone', do: 'remove'}, {id: 'node2', do: 'role', role: 'server'}, {id: 'node10', do: 'remove'}, added('new-1')]
        const now: NodeView[] = [node('node1', 'server'), node('node2', 'server'), node('node10', 'agent', {operation: 'x'})]
        const left: Draft[] = settled(drafts, now)
        assert.deepStrictEqual(left.map(({id}: Draft) => id), ['node10', 'new-1'])
        assert.deepStrictEqual(busyOf(left, now), ['node10'])
    })

    it('tells new machines apart where there are several', () => {
        const numbers = (drafts: Draft[]): unknown[] => piecesOf([], drafts).map(({number}: Piece) => number)
        assert.deepStrictEqual(numbers([added('new-4')]), [undefined])
        assert.deepStrictEqual(numbers([added('new-4'), added('new-7')]), [1, 2])
    })
})
