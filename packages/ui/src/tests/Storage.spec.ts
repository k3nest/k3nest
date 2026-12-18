import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {classObjects, classProblems, isDefaultStorageClass, newClass, withDefault, type ClassDraft} from '../storage/drivers.ts'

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
    it('have a class for each driver that takes them, made where there is none', async () => {
        const {snapshotClassFor, snapshotDriverOf} = await import('../storage/snapshots.ts')
        assert.equal(snapshotDriverOf('smb.csi.k8s.io'), undefined)
        assert.equal(snapshotDriverOf('rancher.io/local-path'), undefined)
        assert.deepEqual(snapshotClassFor(snapshotDriverOf('nfs.csi.k8s.io')!), {apiVersion: 'snapshot.storage.k8s.io/v1', kind: 'VolumeSnapshotClass', metadata: {name: 'nfs-snapshots'}, driver: 'nfs.csi.k8s.io', deletionPolicy: 'Delete'})
        assert.deepEqual(snapshotClassFor(snapshotDriverOf('driver.longhorn.io')!).parameters, {type: 'snap'})
    })

    it('are named after their claim and when, and restored into a new claim', async () => {
        const {restoredClaim, snapshotName, snapshotOf, isSize} = await import('../storage/snapshots.ts')
        assert.equal(snapshotName('db', new Date(2026, 11, 15, 9, 5)), 'db-20261215-0905')
        assert.ok(snapshotName('x'.repeat(80), new Date()).length <= 63)
        const snapshot = snapshotOf('shop', 'db-1', 'db', 'nfs-snapshots')
        assert.deepEqual(snapshot.spec, {volumeSnapshotClassName: 'nfs-snapshots', source: {persistentVolumeClaimName: 'db'}})
        const claim = restoredClaim(snapshot, 'db-restored', 'nas', '2Gi', ['ReadWriteMany'])
        assert.deepEqual(claim.spec, {storageClassName: 'nas', accessModes: ['ReadWriteMany'], resources: {requests: {storage: '2Gi'}}, dataSource: {apiGroup: 'snapshot.storage.k8s.io', kind: 'VolumeSnapshot', name: 'db-1'}})
        assert.equal(claim.metadata.namespace, 'shop')
        assert.ok(isSize('1Gi') && isSize('512Mi') && !isSize('1 GB') && !isSize(''))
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
