import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import type {KubeObject} from 'shared/health'
import {evictedBy, isSystemLabel, marksOf, problemsOf, systemOf, withMarks, withScheduling} from '../nodes/marks.ts'

const NODE: KubeObject = {
    metadata: {name: 'node4', uid: 'u', labels: {'kubernetes.io/arch': 'arm64', 'svccontroller.k3s.cattle.io/enablelb': 'true', 'topology.kubernetes.io/zone': 'a', disk: 'ssd'}},
    spec: {podCIDR: '10.42.1.0/24', unschedulable: true, taints: [{key: 'node.kubernetes.io/unschedulable', effect: 'NoSchedule', timeAdded: 'now'}, {key: 'dedicated', value: 'db', effect: 'NoExecute', timeAdded: 'before'}]}
} as KubeObject

describe('the labels and taints of a node', () => {
    it('are those people set: what the system has is only to look at', () => {
        assert.deepEqual(marksOf(NODE), {labels: [{name: 'topology.kubernetes.io/zone', value: 'a'}, {name: 'disk', value: 'ssd'}], taints: [{key: 'dedicated', value: 'db', effect: 'NoExecute'}]})
        assert.deepEqual([systemOf(NODE).labels.map(([name]) => name), systemOf(NODE).taints.length], [['kubernetes.io/arch', 'svccontroller.k3s.cattle.io/enablelb'], 1])
        assert.deepEqual(['node-role.kubernetes.io/etcd', 'k3nest.dev/external', 'example.org/team', 'mykubernetes.io/x', 'team'].map(isSystemLabel), [true, true, false, false, false])
    })

    it('change nothing when nothing was changed, and keep the rest whatever is', () => {
        assert.deepEqual(withMarks(NODE, marksOf(NODE)), NODE)
        const next: KubeObject = withMarks(NODE, {labels: [{name: ' gpu ', value: ''}], taints: [{key: 'public', value: '', effect: 'NoSchedule'}]})
        assert.deepEqual(next.metadata.labels, {'kubernetes.io/arch': 'arm64', 'svccontroller.k3s.cattle.io/enablelb': 'true', gpu: ''})
        assert.deepEqual(next.spec, {podCIDR: '10.42.1.0/24', unschedulable: true, taints: [NODE.spec!.taints[0], {key: 'public', effect: 'NoSchedule'}]})
        assert.ok(!('taints' in withMarks({...NODE, spec: {}}, {labels: [], taints: []}).spec!))
    })

    it('are refused where Kubernetes would, and where they are not for people', () => {
        assert.deepEqual(problemsOf({
            labels: [{name: 'ok', value: 'a'}, {name: 'ok', value: 'b'}, {name: 'a b', value: ''}, {name: 'kubernetes.io/arch', value: 'x'}, {name: 'x', value: 'a/b'}],
            taints: [{key: 'a', value: '', effect: 'NoSchedule'}, {key: 'a', value: '1', effect: 'NoExecute'}, {key: 'a', value: '2', effect: 'NoSchedule'}, {key: '', value: '', effect: 'NoSchedule'}, {key: 'node.kubernetes.io/not-ready', value: '', effect: 'NoExecute'}]
        }), {'labels.1': 'twice', 'labels.2': 'invalid', 'labels.3': 'system', 'labels.4': 'invalid', 'taints.2': 'twice', 'taints.3': 'invalid', 'taints.4': 'system'})
    })

    it('say whom a new taint throws out', () => {
        const pod = (name: string, tolerations: object[] = []): KubeObject => ({metadata: {name, namespace: 'shop'}, spec: {tolerations}, status: {phase: 'Running'}} as KubeObject)
        const pods: KubeObject[] = [pod('web'), pod('any', [{operator: 'Exists'}]), pod('fits', [{key: 'public', value: 'yes', effect: 'NoExecute'}]), pod('other', [{key: 'public', operator: 'Equal', value: 'no'}])]
        const out = (effect: string): string[] => evictedBy(NODE, {labels: [], taints: [...marksOf(NODE).taints, {key: 'public', value: 'yes', effect}]}, pods).map(({metadata}: KubeObject) => metadata.name)
        assert.deepEqual([out('NoExecute'), out('NoSchedule'), evictedBy(NODE, marksOf(NODE), pods)], [['web', 'other'], [], []])
    })

    it('close and open a node without touching anything else', () => {
        assert.deepEqual([withScheduling(NODE, false), 'unschedulable' in withScheduling(NODE, true).spec!, withScheduling(NODE, true).spec!.podCIDR], [NODE, false, '10.42.1.0/24'])
    })
})
