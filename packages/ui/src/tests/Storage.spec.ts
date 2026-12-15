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
