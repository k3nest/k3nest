import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {membersOf, type InstanceView, type KubeObject, type NamespaceOverview} from 'shared/health'
import {optionalOf, skeletonOf} from '../custom/skeleton.ts'
import {isCustom, KINDS, type Kind} from '../data/kinds.ts'
import {arrange, fits, type Placed, type Zone} from '../overview/layout.ts'
import {instanceHref, listOfKind, placeOf, PLACES, runningHref} from '../shell/nav.ts'

const CLUSTER: Kind = {group: 'postgresql.cnpg.io', version: 'v1', resource: 'clusters', kind: 'Cluster', namespaced: true}

const definition = (schema: object): KubeObject => ({metadata: {name: 'clusters.postgresql.cnpg.io'}, spec: {versions: [{name: 'v1beta1', schema: {openAPIV3Schema: {}}}, {name: 'v1', schema: {openAPIV3Schema: schema}}]}})

const INSTANCE: InstanceView = {
    apiVersion: 'postgresql.cnpg.io/v1', kind: 'Cluster', namespace: 'shop', name: 'db', mark: 'ok', ready: 1, wanted: 1, images: ['registry/postgresql:17'], tag: '17', nodes: ['node1'], pods: []
}

describe('a new custom resource', () => {
    it('begins as what its definition requires, with the values Kubernetes would take', () => {
        const spec = {
            type: 'object', required: ['instances', 'mode', 'storage', 'parts', 'on', 'port', 'missing'], properties: {
                instances: {type: 'integer', default: 1}, mode: {type: 'string', enum: ['async', 'sync']}, parts: {type: 'array', items: {type: 'string'}}, on: {type: 'boolean'}, port: {'x-kubernetes-int-or-string': true},
                storage: {type: 'object', required: ['size'], properties: {size: {type: 'string'}, class: {type: 'string'}}}, imageName: {type: 'string'}, affinity: {type: 'object'}
            }
        }
        const all: KubeObject = definition({type: 'object', required: ['metadata', 'spec'], properties: {metadata: {type: 'object'}, spec, status: {type: 'object'}}})
        assert.equal(skeletonOf(CLUSTER, all), [
            'apiVersion: postgresql.cnpg.io/v1', 'kind: Cluster', 'metadata:', '  name: ""', 'spec:', '  instances: 1', '  mode: async', '  storage:', '    size: ""', '  parts: []', '  "on": false', '  port: 1', ''
        ].join('\n'))
        assert.deepEqual(optionalOf(CLUSTER, all), ['affinity', 'imageName'])
    })

    it('has only its head when nothing is known of its kind, and no spec when it has none', () => {
        assert.equal(skeletonOf(CLUSTER, undefined), 'apiVersion: postgresql.cnpg.io/v1\nkind: Cluster\nmetadata:\n  name: ""\nspec: {}\n')
        assert.equal(skeletonOf(CLUSTER, definition({type: 'object', required: ['data'], properties: {data: {type: 'string'}}})), 'apiVersion: postgresql.cnpg.io/v1\nkind: Cluster\nmetadata:\n  name: ""\ndata: ""\n')
        assert.deepEqual(optionalOf(CLUSTER, undefined), [])
    })

    it('ends where a description contains itself', () => {
        const self: Record<string, unknown> = {type: 'object', required: ['self']}
        self.properties = {self}
        assert.ok(skeletonOf(CLUSTER, definition({type: 'object', properties: {spec: self}})).length < 500)
    })
})

describe('what runs and is no workload', () => {
    it('leads to its own page, a pod to the one of a pod', () => {
        assert.equal(runningHref(INSTANCE), '/object/?of=postgresql.cnpg.io%2Fv1%2FCluster&ns=shop&name=db')
        assert.equal(instanceHref({apiVersion: 'v1', kind: 'Pod', namespace: 'shop', name: 'debug'}), '/object/?res=v1%2Fpods&ns=shop&name=debug')
    })

    it('stands on the map, and is found by its name, its image and its sort', () => {
        const counts = {failed: 0, warning: 0, unknown: 0, progress: 0, ok: 1, idle: 0}
        const page: NamespaceOverview = {
            namespace: 'shop', total: 1, counts, attention: [], grouping: 'layer', entries: [], warnings: [], claims: [], elsewhere: [], layout: {layers: [{id: 'other'}], from: 'default'}, instances: [INSTANCE],
            groups: [{key: 'other', workloads: [], instances: [INSTANCE], counts}]
        }
        const zones: Zone[] = arrange(page, [])
        assert.deepEqual(zones.map(({key, size, places}: Zone) => [key, size, places.map(({workload}: Placed) => workload.name)]), [['other', 1, ['db']]])
        //It is gone, and leaves its place empty
        assert.deepEqual(arrange({...page, groups: [{key: 'other', workloads: [], counts}]}, zones)[0].places.map(({gone}: Placed) => gone), [true])
        assert.deepEqual(membersOf({key: 'other', workloads: [], counts}), [])
        assert.deepEqual([fits(INSTANCE, {text: 'postgresql'}), fits(INSTANCE, {text: '', kind: 'instances'}), fits(INSTANCE, {text: '', kind: 'Deployment'}), fits(INSTANCE, {text: '', kind: 'jobs'})], [true, true, false, false])
    })

    it('is among the custom resources of its namespace, what belongs to none among all kinds', () => {
        assert.deepEqual([isCustom(CLUSTER), isCustom(KINDS.policies), isCustom(KINDS.pods), isCustom({group: 'gateway.networking.k8s.io', resource: 'listenersets'}), isCustom(KINDS.routes), isCustom(undefined)], [true, false, false, true, false, false])
        assert.deepEqual([listOfKind('postgresql.cnpg.io/v1/clusters', true), listOfKind('postgresql.cnpg.io/v1/clusterimagecatalogs', false), listOfKind('v1/pods', true), listOfKind('v1/serviceaccounts', true)], ['customs', 'kinds', 'pods', 'kinds'])
        assert.deepEqual([placeOf('/customs/', PLACES), placeOf('/object/', PLACES, 'postgresql.cnpg.io/v1/clusters', true)], ['customs', 'customs'])
    })
})
