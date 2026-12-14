import {describe, it} from 'node:test'
import assert from 'node:assert'
import type {NodeView, Operation, Plan} from '../index.js'
import {Fleet} from '../samples/index.js'

const NOW: number = Date.parse('2026-12-14T08:00:00Z')

const BY: Operation['by'] = {kind: 'user', name: 'admin'}

const fleet = (): Fleet => new Fleet(['node1', 'node2', 'node3'], NOW, true)

const node = (of: Fleet, name: string): NodeView | undefined => of.views.find((each: NodeView): boolean => each.name === name)

/**
 * Let time go by, as a timer does
 */
function play(of: Fleet, from: number, seconds: number): number {
    for (let at: number = from; at <= from + seconds * 1000; at += 300) of.tick(at)
    return from + seconds * 1000
}

const states = (of: Fleet, id: string): string => of.operations.find((each: Operation): boolean => each.id === id)!.state

describe('The played nodes', (): void => {
    it('are added, and join', (): void => {
        const all: Fleet = fleet()
        const [id] = all.add({count: 1, cpus: 2, memory: 2048, disk: 20}, BY, NOW)
        assert.deepStrictEqual([node(all, 'node4')?.installation, node(all, 'node4')?.can.remove.reason?.code], ['waiting', 'E_BUSY'])
        play(all, NOW, 60)
        assert.deepStrictEqual([states(all, id), node(all, 'node4')?.installation, node(all, 'node4')?.operation], ['succeeded', 'installed', null])
        assert.match(all.logOf(id), /install: done/)
    })

    it('are removed, with everything that is lost named before', (): void => {
        const all: Fleet = fleet()
        all.volumesOf = (): { name: string, namespace: string, size: string, usedBy: string }[] => [{name: 'data', namespace: 'shop', size: '8Gi', usedBy: 'mysql'}]
        const plan: Plan = all.planRemoval('node2', 'node.remove')!
        assert.deepStrictEqual([plan.confirm, plan.findings.filter(({level}): boolean => level === 'loss').map(({allow}) => allow)], ['typed', ['unmanaged', 'localVolumes']])
        const id: string = all.take('node2', plan, BY, NOW)
        play(all, NOW, 60)
        assert.deepStrictEqual([states(all, id), node(all, 'node2')], ['succeeded', undefined])
        assert.strictEqual(all.planRemoval('node1', 'node.remove')!.startable, false)
    })

    it('are there again when the removal is taken back, until the disk is deleted', (): void => {
        const all: Fleet = fleet()
        const id: string = all.take('node2', all.planRemoval('node2', 'node.remove')!, BY, NOW)
        const at: number = play(all, NOW, 5)
        assert.deepStrictEqual(all.choicesOf(id), ['cancel'])
        assert.ok(all.decide(id, 'cancel', at))
        play(all, at, 1)
        assert.deepStrictEqual([states(all, id), node(all, 'node2')?.kubernetes?.schedulable], ['cancelled', true])
        const second: string = all.take('node2', all.planRemoval('node2', 'node.remove')!, BY, at)
        play(all, at, 20)
        assert.deepStrictEqual(all.choicesOf(second), [])
        assert.strictEqual(all.decide(second, 'cancel', at), false)
    })

    it('wait for somebody to decide, and do nothing until then', (): void => {
        for (const [what, choice] of [['wait', 'force'], ['interrupt', 'continue'], ['fail', 'retry']] as const) {
            const all: Fleet = fleet()
            const id: string = all.take('node2', all.planRemoval('node2', 'node.remove')!, BY, NOW)
            let at: number = play(all, NOW, 4)
            assert.ok(all.trouble(what, at))
            const before: string = JSON.stringify(all.operations)
            at = play(all, at, 120)
            assert.strictEqual(JSON.stringify(all.operations), before)
            assert.ok(all.decide(id, choice, at), what)
            play(all, at, 60)
            assert.strictEqual(states(all, id), 'succeeded', what)
        }
    })
})
