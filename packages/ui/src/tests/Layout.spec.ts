import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import type {Mark, NamespaceOverview, WorkloadView} from 'shared/health'
import {arrange, columns, densityFor, fits, type Placed, type Zone} from '../overview/layout.ts'

const COUNTS: Record<Mark, number> = {failed: 0, warning: 0, unknown: 0, progress: 0, ok: 0, idle: 0}

function workload(name: string, extra: Partial<WorkloadView> = {}): WorkloadView {
    return {
        kind: 'Deployment', namespace: 'shop', name, mark: 'ok', ready: 1, wanted: 1, images: [`registry/${name}:1`], tag: '1', service: false, entry: false, nodes: ['node1'], pods: [], ...extra
    }
}

function page(groups: Record<string, WorkloadView[]>): NamespaceOverview {
    return {
        namespace: 'shop', total: 0, counts: COUNTS, attention: [], grouping: 'layer', entries: [], changes: [], warnings: [], claims: [], elsewhere: [],
        groups: Object.entries(groups).map(([key, workloads]) => ({key, workloads, counts: COUNTS}))
    }
}

const names = (zone: Zone): string[] => zone.places.map(({workload: {name}, gone}: Placed) => gone ? `(${name})` : name)

describe('the map of a namespace', () => {
    it('keeps every place while the page is open', () => {
        const first: Zone[] = arrange(page({web: [workload('a'), workload('c'), workload('d')]}), [])
        const second: Zone[] = arrange(page({web: [workload('a', {mark: 'failed'}), workload('b'), workload('d')]}), first)
        assert.deepEqual(names(second[0]), ['a', '(c)', 'd', 'b'])
        assert.equal(second[0].places[0].workload.mark, 'failed')
        assert.equal(second[0].size, 3)
    })

    it('puts what comes back where it was', () => {
        const first: Zone[] = arrange(page({web: [workload('a'), workload('b')]}), [])
        const without: Zone[] = arrange(page({web: [workload('b')]}), first)
        assert.deepEqual(names(without[0]), ['(a)', 'b'])
        assert.deepEqual(names(arrange(page({web: [workload('a'), workload('b')]}), without)[0]), ['a', 'b'])
    })

    it('keeps a group that has lost everything, and adds a new one at the end', () => {
        const first: Zone[] = arrange(page({gateway: [workload('a')], web: [workload('b')]}), [])
        const second: Zone[] = arrange(page({service: [workload('c')], web: [workload('b')]}), first)
        assert.deepEqual(second.map(({key}: Zone) => key), ['gateway', 'web', 'service'])
        assert.deepEqual(names(second[0]), ['(a)'])
    })

    it('does not draw again what did not change', () => {
        const same: WorkloadView = workload('a')
        const first: Zone[] = arrange(page({web: [same]}), [])
        assert.equal(arrange(page({web: [same]}), first)[0].places[0], first[0].places[0])
    })

    it('has middleware and monitoring at the right, unless one side would be empty', () => {
        const zone = (key: string, size: number): Zone => ({key, places: [], size, counts: COUNTS})
        const height = ({size}: Zone): number => size
        assert.deepEqual(columns([zone('web', 3), zone('service', 4), zone('middleware', 5)], height).map((side: Zone[]) => side.map(({key}: Zone) => key)), [['web', 'service'], ['middleware']])
        //Alone at the right, the one middleware would leave that side empty: then the groups go where there is room
        assert.deepEqual(columns([zone('web', 3), zone('service', 30), zone('middleware', 1)], height).map((side: Zone[]) => side.map(({key}: Zone) => key)), [['web', 'middleware'], ['service']])
    })

    it('gets denser with the number of workloads', () => {
        assert.deepEqual([5, 60, 61, 150, 151, 300].map(densityFor), ['tiles', 'tiles', 'compact', 'compact', 'folded', 'folded'])
    })
})

describe('the filter', () => {
    it('finds by name, image and node', () => {
        const one: WorkloadView = workload('pay-worker', {images: ['ghcr.io/shop/payments:3'], nodes: ['node2']})
        for (const text of ['PAY', 'payments', 'node2']) assert.ok(fits(one, {text}), text)
        //A node by its whole name only, or node1 would find node10
        assert.ok(!fits(one, {text: 'node'}))
    })

    it('counts what nobody can tell as something that needs a person', () => {
        const needy = (mark: Mark): boolean => fits(workload('a', {mark}), {text: '', mark: 'needy'})
        assert.deepEqual((['failed', 'warning', 'unknown', 'progress', 'ok', 'idle'] as Mark[]).filter(needy), ['failed', 'warning', 'unknown'])
    })

    it('takes Jobs and CronJobs together', () => {
        assert.ok(fits(workload('a', {kind: 'CronJob'}), {text: '', kind: 'jobs'}))
        assert.ok(!fits(workload('a'), {text: '', kind: 'jobs'}))
    })
})
