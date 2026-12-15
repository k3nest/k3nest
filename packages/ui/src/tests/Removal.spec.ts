import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {isGrave, isKept, proofOf, type Removal} from '../change/removal.ts'
import {KINDS, type Kind} from '../data/kinds.ts'

const of = (kind: Kind, name: string = 'one', namespace?: string): Removal => ({kind, name, namespace})
const role: Kind = {group: 'rbac.authorization.k8s.io', version: 'v1', resource: 'clusterroles', kind: 'ClusterRole', namespaced: false}

describe('deleting', () => {
    it('asks for the name of what all namespaces use, and of what holds data', () => {
        assert.equal(isGrave([of(KINDS.configMaps, 'a', 'shop')]), false)
        for (const kind of [KINDS.definitions, KINDS.namespaces, KINDS.storageClasses, KINDS.volumes, KINDS.claims, KINDS.deployments, role]) assert.equal(proofOf([of(kind)]), 'one', kind.kind)
        assert.equal(proofOf([of(KINDS.definitions), of(KINDS.definitions, 'two')]), '2')
        //With the resource of an operator may go a whole database
        assert.equal(proofOf([of({group: 'postgresql.cnpg.io', version: 'v1', resource: 'clusters', kind: 'Cluster', namespaced: true}, 'one', 'shop')]), 'one')
    })

    it('leaves alone what k3nest and the cluster cannot do without', () => {
        for (const [kind, name] of [[{...role, resource: 'nodes', group: ''}, 'node1'], [KINDS.namespaces, 'kube-system'], [KINDS.namespaces, 'default'], [role, 'k3nest:gateway'], [{...role, resource: 'clusterrolebindings'}, 'k3nest:administrators'], [role, 'cluster-admin'], [role, 'system:node'], [{...KINDS.pods, resource: 'serviceaccounts'}, 'k3nest-gateway']] as [Kind, string][]) assert.equal(isKept(kind, name), true, name)
        for (const [kind, name] of [[KINDS.namespaces, 'shop'], [role, 'traefik'], [KINDS.definitions, 'a.example'], [KINDS.configMaps, 'k3nest-layers']] as [Kind, string][]) assert.equal(isKept(kind, name), false, name)
    })
})
