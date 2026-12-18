import {describe, it} from 'node:test'
import assert from 'node:assert'
import type {KubeObject} from 'shared/health'
import {sortClaims} from '../lib/volumes.js'
import {claimOf, localVolume} from './fixtures/FakeKubernetes.js'

const DB: [string, string, string] = ['postgresql.cnpg.io/v1', 'Cluster', 'db']

describe('The claims for volumes whose data is gone', (): void => {
    const names = (claims: KubeObject[]): string[] => claims.map(({metadata}: KubeObject): string => metadata.name)
    const sorted = (claims: KubeObject[], ...lost: KubeObject[]): string[][] => {
        const {renewed, kept} = sortClaims(claims, lost)
        return [names(renewed), names(kept)]
    }

    it('are made anew where an operator has the same data on another node', (): void => {
        const [one, two] = [localVolume('pvc-1', 'node2', 'db-1'), localVolume('pvc-2', 'node1', 'db-2')]
        assert.deepStrictEqual(sorted([claimOf(one, DB), claimOf(two, DB)], one), [['db-1'], []])
        //The only instance, or all of them on that node: there is nothing to copy from
        assert.deepStrictEqual(sorted([claimOf(one, DB)], one), [[], ['db-1']])
        assert.deepStrictEqual(sorted([claimOf(one, DB), claimOf(two, DB)], one, two), [[], ['db-1', 'db-2']])
        //The other one has no volume yet, or is another database
        assert.deepStrictEqual(sorted([claimOf(one, DB), {...claimOf(two, DB), status: {phase: 'Pending'}}], one), [[], ['db-1']])
        assert.deepStrictEqual(sorted([claimOf(one, DB), claimOf(two, ['postgresql.cnpg.io/v1', 'Cluster', 'another'])], one), [[], ['db-1']])
    })

    it('stay where Kubernetes itself looks after them: they would begin empty', (): void => {
        const [one, two] = [localVolume('pvc-1', 'node2', 'data-redis-0'), localVolume('pvc-2', 'node1', 'data-redis-1')]
        assert.deepStrictEqual(sorted([claimOf(one), claimOf(two)], one), [[], ['data-redis-0']])
        assert.deepStrictEqual(sorted([claimOf(one, ['apps/v1', 'StatefulSet', 'redis']), claimOf(two, ['apps/v1', 'StatefulSet', 'redis'])], one), [[], ['data-redis-0']])
        assert.deepStrictEqual(sorted([claimOf(one, ['snapshot.storage.k8s.io/v1', 'VolumeSnapshot', 'x']), claimOf(two, ['snapshot.storage.k8s.io/v1', 'VolumeSnapshot', 'x'])], one), [[], ['data-redis-0']])
    })

    it('are those that have the volume, not those it was once kept for', (): void => {
        const [kept, healthy, other] = [localVolume('pvc-1', 'node2', 'data'), localVolume('pvc-9', 'node1', 'data'), localVolume('pvc-2', 'node1', 'db-2')]
        delete (kept.spec!.claimRef as { uid?: string }).uid
        assert.deepStrictEqual(sorted([claimOf(healthy, DB), claimOf(other, DB)], kept), [[], []])
        //A former claim of the same name had another volume there
        const [former, now] = [localVolume('pvc-3', 'node2', 'data'), localVolume('pvc-4', 'node2', 'data')]
        former.spec!.claimRef.uid = 'uid-former'
        for (const lost of [[former, now], [now, former]]) assert.deepStrictEqual(sorted([claimOf(now, DB), claimOf(other, DB)], ...lost), [['data'], []])
    })
})
