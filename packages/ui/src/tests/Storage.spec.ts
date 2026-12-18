import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import type {KubeObject} from 'shared/health'
import {changesBetween} from '../change/patch.ts'
import {growthOf, grownClaim, homeOf, moveOf} from '../storage/claims.ts'
import {classObjects, classProblems, DRIVERS, isDefaultStorageClass, newClass, withDefault, type ClassDraft, type Driver, type DriverName} from '../storage/drivers.ts'
import {orphansOf, restorationOf, restoredClaim, restoredName, snapshotClassFor, snapshotsOf, snapshotWay, stateOf, type Grounds} from '../storage/snapshots.ts'

describe('a new storage class', () => {
    it('of NFS names the server, the share and the version', () => {
        const draft: ClassDraft = {...newClass('nfs'), name: 'nas', server: '192.168.1.20', share: '/volume1/k8s', usual: true}
        assert.deepEqual(classProblems(draft), {})
        const {secret, storageClass} = classObjects(draft)
        assert.equal(secret, undefined)
        assert.deepEqual(storageClass, {
            apiVersion: 'storage.k8s.io/v1', kind: 'StorageClass', metadata: {name: 'nas', annotations: {'storageclass.kubernetes.io/is-default-class': 'true'}},
            provisioner: 'nfs.csi.k8s.io', reclaimPolicy: 'Delete', volumeBindingMode: 'Immediate', allowVolumeExpansion: true,
            parameters: {server: '192.168.1.20', share: '/volume1/k8s'}, mountOptions: ['nfsvers=4.1']
        })
    })

    it('of SMB keeps its password in a Secret beside the driver, and names it', () => {
        const draft: ClassDraft = {...newClass('smb'), name: 'share', source: '//nas.example.com/k8s', user: 'k3s', password: 'p&ss w0rd', reclaim: 'Retain'}
        const {secret, storageClass} = classObjects(draft)
        assert.deepEqual(secret, {apiVersion: 'v1', kind: 'Secret', metadata: {name: 'share-smb', namespace: 'kube-system'}, type: 'Opaque', stringData: {username: 'k3s', password: 'p&ss w0rd'}})
        assert.equal(storageClass.provisioner, 'smb.csi.k8s.io')
        assert.equal(storageClass.reclaimPolicy, 'Retain')
        assert.equal((storageClass.parameters as Record<string, string>)['csi.storage.k8s.io/node-stage-secret-name'], 'share-smb')
        assert.ok(!JSON.stringify(storageClass).includes('p&ss'), 'the password is in the Secret only')
    })

    it('says what is missing or wrong, field by field', () => {
        assert.deepEqual(classProblems({...newClass('nfs'), name: 'Nas', server: 'a b', share: 'exports'}), {name: true, server: true, share: true})
        assert.deepEqual(classProblems({...newClass('smb'), name: 'x', source: '\\\\nas\\share', user: 'u'}), {source: true, user: true})
    })

    it('can be made the default, and the former one not', () => {
        const local = {metadata: {name: 'local-path', annotations: {'storageclass.kubernetes.io/is-default-class': 'true', other: 'kept'}}}
        assert.ok(isDefaultStorageClass(local))
        assert.deepEqual(withDefault(local, false).metadata.annotations, {other: 'kept'})
        assert.ok(isDefaultStorageClass(withDefault({metadata: {name: 'nas'}}, true)))
    })
})

describe('Longhorn', () => {
    it('keeps as many copies as there are nodes, three at most, and leaves local-path the default', async () => {
        const {longhornValues} = await import('../storage/drivers.ts')
        const {parse} = await import('yaml')
        for (const [nodes, copies] of [[1, 1], [2, 2], [5, 3], [0, 1]]) {
            const values = parse(longhornValues(nodes))
            assert.deepEqual([values.persistence.defaultClassReplicaCount, values.defaultSettings.defaultReplicaCount], [copies, copies], String(nodes))
            assert.equal(values.persistence.defaultClass, false)
            assert.equal(values.longhornGlobalManager.replicas, copies)
        }
    })
})

describe('snapshots', () => {
    const driverNamed = (name: DriverName): Driver => DRIVERS.find((one: Driver) => one.name === name)!

    it('have a class for each driver that takes them, made where there is none', () => {
        assert.deepEqual(snapshotClassFor(driverNamed('nfs')), {apiVersion: 'snapshot.storage.k8s.io/v1', kind: 'VolumeSnapshotClass', metadata: {name: 'nfs-snapshots'}, driver: 'nfs.csi.k8s.io', deletionPolicy: 'Delete'})
        assert.deepEqual(snapshotClassFor(driverNamed('longhorn')).parameters, {type: 'snap'})
    })

    it('are named after their claim and when', async () => {
        const {snapshotName, snapshotOf} = await import('../storage/snapshots.ts')
        assert.equal(snapshotName('db', new Date(2026, 11, 15, 9, 5)), 'db-20261215-0905')
        assert.ok(snapshotName('x'.repeat(80), new Date()).length <= 63)
        assert.deepEqual(snapshotOf('shop', 'db-1', 'db', 'nfs-snapshots').spec, {volumeSnapshotClassName: 'nfs-snapshots', source: {persistentVolumeClaimName: 'db'}})
    })

    const claimOf = (storageClassName: string | undefined, size: string, more: Partial<KubeObject> = {}): KubeObject => ({
        metadata: {name: 'db', namespace: 'shop'}, spec: {storageClassName, accessModes: ['ReadWriteMany'], resources: {requests: {storage: size}}}, status: {phase: 'Bound', capacity: {storage: size}}, ...more
    })
    const classOf = (name: string, provisioner: string, more: object = {}): KubeObject => ({metadata: {name}, provisioner, ...more})
    const snapshotClass = (name: string, driver: string, usual?: true): KubeObject => ({metadata: {name, ...usual ? {annotations: {'snapshot.storage.kubernetes.io/is-default-class': 'true'}} : {}}, driver})
    const storageClasses: KubeObject[] = [classOf('local-path', 'rancher.io/local-path'), classOf('nas', 'nfs.csi.k8s.io', {allowVolumeExpansion: true}), classOf('share', 'smb.csi.k8s.io'), classOf('longhorn', 'driver.longhorn.io', {allowVolumeExpansion: true}), classOf('ceph', 'rbd.csi.ceph.com')]

    it('can be taken where there is a class for the driver, or one can be made', () => {
        const grounds: Grounds = {storageClasses, snapshotClasses: [], mayMakeClass: true}
        assert.deepEqual(snapshotWay(claimOf('nas', '1Gi'), grounds), {className: 'nfs-snapshots', make: snapshotClassFor(driverNamed('nfs'))})
        assert.deepEqual(snapshotWay(claimOf('nas', '1Gi'), {...grounds, snapshotClasses: [snapshotClass('one', 'nfs.csi.k8s.io'), snapshotClass('two', 'nfs.csi.k8s.io', true)]}), {className: 'two'})
        //A driver no add-on knows
        assert.deepEqual(snapshotWay(claimOf('ceph', '1Gi'), {...grounds, snapshotClasses: [snapshotClass('rbd', 'rbd.csi.ceph.com')]}), {className: 'rbd'})
        //Its class is gone, and Kubernetes has written on the claim who made its volume
        assert.deepEqual(snapshotWay(claimOf('gone', '1Gi', {metadata: {name: 'db', annotations: {'volume.kubernetes.io/storage-provisioner': 'nfs.csi.k8s.io'}}}), {...grounds, snapshotClasses: [snapshotClass('one', 'nfs.csi.k8s.io')]}), {className: 'one'})
    })

    it('say why they cannot be taken', () => {
        const grounds: Grounds = {storageClasses, snapshotClasses: [], mayMakeClass: false}
        const why = (claim: KubeObject, more: Partial<Grounds> = {}): unknown => (snapshotWay(claim, {...grounds, ...more}) as { not?: string }).not
        assert.equal(why(claimOf(undefined, '1Gi')), 'noClass')
        //That of the driver comes before the add-on: installing it would not help
        assert.equal(why(claimOf('local-path', '1Gi'), {snapshotClasses: undefined}), 'driver')
        assert.equal(why(claimOf('share', '1Gi')), 'driver')
        assert.equal(why(claimOf('nas', '1Gi'), {snapshotClasses: undefined}), 'absent')
        assert.equal(why(claimOf('nas', '1Gi', {status: {phase: 'Pending'}})), 'unbound')
        assert.equal(why(claimOf('ceph', '1Gi')), 'unknown')
        assert.equal(why(claimOf('nas', '1Gi')), 'administrator')
        const leaving: KubeObject = claimOf('nas', '1Gi', {metadata: {name: 'db', deletionTimestamp: '2026-12-18T08:00:00Z'}})
        assert.deepEqual([why(leaving), growthOf(leaving, storageClasses)], ['leaving', {not: 'leaving'}])
    })

    const taken = (name: string, className: string, restoreSize: string | undefined, at: string = '2026-12-18T08:00:00Z'): KubeObject => ({metadata: {name, namespace: 'shop', creationTimestamp: at}, spec: {volumeSnapshotClassName: className, source: {persistentVolumeClaimName: 'db'}}, status: {readyToUse: true, ...restoreSize ? {restoreSize} : {}}})

    it('are restored as the claim they were taken of, also when that is gone', () => {
        const known = {storageClasses, snapshotClasses: [snapshotClass('nfs-snapshots', 'nfs.csi.k8s.io'), snapshotClass('longhorn-snapshots', 'driver.longhorn.io')]}
        //NFS says the size of its archive
        const small: KubeObject = taken('db-1', 'nfs-snapshots', '4096')
        assert.deepEqual(restorationOf(small, known, [claimOf('nas', '10Gi')]), {source: 'db', classes: ['nas'], least: 1, storageClass: 'nas', modes: ['ReadWriteMany'], size: 10})
        assert.deepEqual(restorationOf(small, known, []), {source: 'db', classes: ['nas'], least: 1, storageClass: 'nas', modes: ['ReadWriteOnce'], size: 1})
        assert.equal(restorationOf(taken('db-1', 'nfs-snapshots', String(5 * 1024 ** 3 + 1)), known, [claimOf('nas', '500Mi')]).size, 6)
        //A claim of that name that came later, of another driver
        assert.deepEqual(restorationOf(small, known, [claimOf('longhorn', '20Gi')]), restorationOf(small, known, []))
        //It has grown since: Longhorn takes the size of the snapshot only
        const large = restorationOf(taken('db-1', 'longhorn-snapshots', '5Gi'), known, [claimOf('longhorn', '20Gi')])
        assert.deepEqual([large.exact, large.storageClass], ['5Gi', 'longhorn'])
        assert.deepEqual(restorationOf(taken('db-1', 'gone', '1Gi'), known, []).classes, [])
        assert.deepEqual([restoredName('db', []), restoredName('db', [claimOf('nas', '1Gi')]), restoredName('db', ['db', 'db-restored', 'db-restored-2'].map((name: string) => ({metadata: {name}})))], ['db', 'db-restored', 'db-restored-3'])
        const claim: KubeObject = restoredClaim(small, 'db-restored', 'nas', '2Gi', ['ReadOnlyMany', 'ReadWriteMany'])
        assert.deepEqual(claim.spec, {storageClassName: 'nas', accessModes: ['ReadOnlyMany', 'ReadWriteMany'], resources: {requests: {storage: '2Gi'}}, dataSource: {apiGroup: 'snapshot.storage.k8s.io', kind: 'VolumeSnapshot', name: 'db-1'}})
        assert.equal(claim.metadata.namespace, 'shop')
        //A block device stays one
        const block: KubeObject = claimOf('longhorn', '5Gi')
        assert.equal(restorationOf(taken('db-1', 'longhorn-snapshots', '5Gi'), known, [{...block, spec: {...block.spec, volumeMode: 'Block'}}]).volumeMode, 'Block')
    })

    it('stand with their claim, the youngest first, or by themselves when it is gone', () => {
        const all: KubeObject[] = [taken('one', 'nfs-snapshots', '1'), taken('two', 'nfs-snapshots', '1', '2026-12-18T09:00:00Z')]
        assert.deepEqual(snapshotsOf('db', all).map(({metadata}) => metadata.name), ['two', 'one'])
        assert.deepEqual(snapshotsOf('web', all), [])
        assert.deepEqual(orphansOf(all, [claimOf('nas', '1Gi')]), [])
        assert.deepEqual(orphansOf(all, []).map(({metadata}) => metadata.name), ['two', 'one'])
        //Brought in by its content, as tools for backups do
        assert.equal(orphansOf([{metadata: {name: 'x'}, spec: {source: {volumeSnapshotContentName: 'y'}}}], [claimOf('nas', '1Gi')]).length, 1)
        assert.equal(stateOf({...all[0], metadata: {...all[0].metadata, deletionTimestamp: '2026-12-18T10:00:00Z'}}).state, 'leaving')
        assert.deepEqual([stateOf(all[0]), stateOf({metadata: {name: 'x'}}), stateOf({metadata: {name: 'x'}, status: {readyToUse: false, error: {message: 'no space'}}})], [{state: 'ready'}, {state: 'going'}, {state: 'failed', message: 'no space'}])
    })

    it('a claim can be moved where its volume is on the disk of one node, and there is another', () => {
        const why = (claim: KubeObject, others: number = 1, moving: boolean = false): string | undefined => moveOf(claim, storageClasses, others, moving)?.not
        assert.equal(why(claimOf('local-path', '1Gi')), undefined)
        assert.equal(why(claimOf('nas', '1Gi')), 'shared')
        assert.equal(why(claimOf('longhorn', '1Gi')), 'shared')
        assert.equal(why(claimOf('local-path', '1Gi'), 0), 'alone')
        assert.equal(why(claimOf('local-path', '1Gi', {status: {phase: 'Pending'}})), 'unbound')
        assert.equal(why(claimOf('local-path', '1Gi', {metadata: {name: 'db', deletionTimestamp: '2026-12-18T08:00:00Z'}})), 'leaving')
        assert.equal(why(claimOf('local-path', '1Gi'), 1, true), 'moving')
        const on = (...values: string[]): KubeObject => ({metadata: {name: 'pvc-1'}, spec: {nodeAffinity: {required: {nodeSelectorTerms: [{matchExpressions: [{key: 'kubernetes.io/hostname', operator: 'In', values}]}]}}}})
        assert.deepEqual([homeOf(on('node3')), homeOf(on('node3', 'node4')), homeOf({metadata: {name: 'x'}, spec: {nfs: {}}})], ['node3', undefined, undefined])
    })

    it('a claim grows where its class lets it, from what it asks for or has', () => {
        assert.deepEqual(growthOf(claimOf('nas', '10Gi'), storageClasses), {least: 11})
        assert.deepEqual(growthOf(claimOf('nas', '1Gi', {status: {phase: 'Bound', capacity: {storage: '8Gi'}}}), storageClasses), {least: 9})
        assert.deepEqual(growthOf(claimOf('local-path', '1Gi'), storageClasses), {not: 'fixed'})
        assert.deepEqual(growthOf(claimOf('gone', '1Gi'), storageClasses), {not: 'noClass'})
        assert.deepEqual(growthOf(claimOf('nas', '1Gi', {status: {phase: 'Pending'}}), storageClasses), {not: 'unbound'})
        assert.deepEqual(growthOf(claimOf('nas', '500Mi'), storageClasses), {least: 1})
        const claim: KubeObject = claimOf('nas', '1Gi')
        assert.deepEqual(changesBetween(claim, grownClaim(claim, 2)), [{steps: ['spec', 'resources', 'requests', 'storage'], from: '1Gi', to: '2Gi'}])
    })
})

describe('the add-ons', () => {
    it('are known to be there by a sign, whoever installed them', async () => {
        const {ADDONS, isThere} = await import('../addons/catalogue.ts')
        const present = {ingressControllers: new Set(['traefik.io/ingress-controller']), csiDrivers: new Set(['nfs.csi.k8s.io']), definitions: new Set<string>(), metricsApi: false}
        assert.deepEqual(ADDONS.filter((one) => isThere(one, present)).map(({id}) => id), ['traefik', 'nfs'])
        assert.deepEqual(ADDONS.filter((one) => isThere(one, {...present, metricsApi: true})).map(({id}) => id), ['traefik', 'nfs', 'metrics'])
        assert.deepEqual(ADDONS.map(({id, kind}) => `${kind}/${id}`), ['ingress/traefik', 'storage/nfs', 'storage/smb', 'storage/longhorn', 'snapshots/snapshots', 'metrics/metrics'])
        assert.equal(ADDONS.find(({id}) => id === 'snapshots')!.values!(1), 'keepCRDs: true\n')
    })
})
