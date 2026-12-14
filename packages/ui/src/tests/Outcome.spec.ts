import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import type {Mark, PodView, WorkloadView} from 'shared/health'
import {outcomeOf, podsOf} from '../change/outcome.ts'

const pod = (name: string, mark: Mark = 'ok', code?: string, created: string = '2026-12-14T08:00:00Z'): PodView =>
    ({name, mark, ready: mark === 'ok', containers: {ready: mark === 'ok' ? 1 : 0, total: 1}, restarts: 0, created, ...(code ? {reason: {code}} : {})})

const workload = (mark: Mark, pods: PodView[], more: Partial<WorkloadView> = {}): WorkloadView => ({
    kind: 'Deployment', namespace: 'shop', name: 'web', mark, wanted: 2, ready: pods.filter(({ready}: PodView) => ready).length, images: [], tag: '', service: false, entry: false, nodes: [], pods, ...more
})

const RESTARTED: PodView[] = [pod('old-1', 'warning', 'restarted'), pod('old-2', 'warning', 'restarted')]

describe('what became of a change', () => {
    const before: ReadonlySet<string> = podsOf(workload('warning', RESTARTED))

    it('does not blame it for what the pods had before', () => {
        const old: Partial<WorkloadView> = {reason: {code: 'restarted'}, rolling: true}
        assert.deepEqual(outcomeOf('restart', before, workload('warning', [pod('new-1', 'progress', 'pulling'), ...RESTARTED], old), true), {state: 'going'})
        assert.deepEqual(outcomeOf('restart', before, workload('warning', RESTARTED, old), true), {state: 'going'})
        assert.deepEqual(outcomeOf('restart', before, workload('ok', [pod('new-1'), pod('new-2')]), false), {state: 'going'})
        assert.deepEqual(outcomeOf('restart', before, workload('ok', [pod('new-1'), pod('new-2')]), true), {state: 'done'})
    })

    it('tells what is wrong with a new pod, as soon as it is', () => {
        const wrong: WorkloadView = workload('warning', [pod('new-1', 'failed', 'imagePullFailed'), ...RESTARTED], {reason: {code: 'restarted'}, rolling: true})
        assert.deepEqual(outcomeOf('image', before, wrong, false), {state: 'failed', reason: {code: 'imagePullFailed'}})
        assert.deepEqual(outcomeOf('image', before, workload('failed', RESTARTED, {reason: {code: 'quotaReached'}, rolling: true}), true), {state: 'failed', reason: {code: 'quotaReached'}})
    })

    it('lets the image of a broken workload be put right', () => {
        const broken: PodView[] = [pod('old-1', 'failed', 'imagePullFailed')]
        const repaired: ReadonlySet<string> = podsOf(workload('failed', broken))
        assert.deepEqual(outcomeOf('image', repaired, workload('failed', [...broken, pod('new-1', 'progress', 'pulling')], {wanted: 1, rolling: true}), true), {state: 'going'})
        assert.deepEqual(outcomeOf('image', repaired, workload('ok', [pod('new-1')], {wanted: 1}), true), {state: 'done'})
    })

    it('needs no new pod to go back to a version whose pods still run', () => {
        const serving: PodView[] = [pod('old-1'), pod('old-2')]
        const stuck: ReadonlySet<string> = podsOf(workload('failed', [...serving, pod('wrong-1', 'failed', 'imagePullFailed')]))
        assert.deepEqual(outcomeOf('rollBack', stuck, workload('failed', [...serving, pod('wrong-1', 'failed', 'imagePullFailed')], {rolling: true}), true), {state: 'going'})
        assert.deepEqual(outcomeOf('rollBack', stuck, workload('ok', serving), true), {state: 'done'})
        assert.deepEqual(outcomeOf('rollBack', before, workload('warning', RESTARTED, {reason: {code: 'restarted'}}), true), {state: 'done'})
    })

    it('knows a new pod of a StatefulSet, which has the old name', () => {
        const old: ReadonlySet<string> = podsOf(workload('ok', [pod('db-0')], {wanted: 1}))
        const again: PodView = pod('db-0', 'failed', 'crashLoop', '2026-12-14T08:05:00Z')
        assert.deepEqual(outcomeOf('restart', old, workload('failed', [again], {wanted: 1, rolling: true}), true), {state: 'failed', reason: {code: 'crashLoop'}})
        assert.deepEqual(outcomeOf('restart', old, workload('ok', [{...again, mark: 'ok'}], {wanted: 1}), true), {state: 'done'})
    })

    it('does not say that it is done where the rollouts are paused', () => {
        assert.deepEqual(outcomeOf('image', before, workload('ok', RESTARTED, {paused: true}), true), {state: 'going'})
    })

    it('counts the pods when there are to be more or fewer', () => {
        assert.deepEqual(outcomeOf('scale', before, workload('warning', RESTARTED, {wanted: 3}), true), {state: 'going'})
        assert.deepEqual(outcomeOf('scale', before, workload('warning', [...RESTARTED, pod('new-1', 'progress', 'starting')], {wanted: 3}), true), {state: 'going'})
        assert.deepEqual(outcomeOf('scale', before, workload('warning', [...RESTARTED, pod('new-1')], {wanted: 3}), true), {state: 'done'})
        assert.deepEqual(outcomeOf('scale', before, workload('idle', [], {wanted: 0}), true), {state: 'done'})
        assert.deepEqual(outcomeOf('scale', before, workload('warning', RESTARTED), false), {state: 'going'})
    })
})
