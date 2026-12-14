import {describe, it} from 'node:test'
import assert from 'node:assert'
import {type ClusterData, type KubeObject, namespaceOverview, type NamespaceOverview, type WorkloadKind, type WorkloadView} from '../health/index.js'
import {advanceSample, changeSample, SAMPLE_NAMESPACE, sampleCluster, versionsOf} from '../samples/index.js'

const NOW: number = Date.parse('2026-12-14T08:00:00Z')

const calm = (): ClusterData => sampleCluster({now: new Date(NOW), workloads: 50, scene: 'calm', layers: true})

const find = (data: ClusterData, list: 'deployments' | 'statefulSets', name: string): KubeObject => data[list]!.find(({metadata}: KubeObject): boolean => metadata.name === name)!

function viewOf(data: ClusterData, kind: WorkloadKind, name: string, now: number): WorkloadView {
    const overview: NamespaceOverview = namespaceOverview(data, SAMPLE_NAMESPACE, {now: new Date(now)})
    return overview.groups.flatMap(({workloads}): WorkloadView[] => workloads).find((one: WorkloadView): boolean => one.kind === kind && one.name === name)!
}

/**
 * Change a Deployment as a person would, and let its controller work for some ticks
 */
function changed(data: ClusterData, name: string, change: (spec: KubeObject) => object, ticks: number): { data: ClusterData, now: number, between: string[] } {
    const object: KubeObject = find(data, 'deployments', name)
    let next: ClusterData = changeSample(data, 'Deployment', {...object, spec: {...object.spec, ...change(object.spec)}}, new Date(NOW))
    const between: string[] = []
    for (let tick: number = 1; tick <= ticks; tick++) {
        between.push(viewOf(next, 'Deployment', name, NOW + tick * 4000).mark)
        //Ticks at which the story itself begins nothing
        next = advanceSample(next, 2, new Date(NOW + tick * 4000))
    }
    return {data: next, now: NOW + ticks * 4000, between: between}
}

describe('A change of the sample cluster', (): void => {
    it('rolls out another image, pod by pod', (): void => {
        const {data, now, between} = changed(calm(), 'web', (spec: KubeObject): object => ({template: {...spec.template, spec: {...spec.template.spec, containers: [{...spec.template.spec.containers[0], image: 'registry.example/web:9.9.9'}]}}}), 20)
        const view: WorkloadView = viewOf(data, 'Deployment', 'web', now)
        assert.ok(between.includes('progress'))
        assert.deepStrictEqual([view.mark, view.tag, view.ready, view.wanted, view.pods.length], ['ok', '9.9.9', 3, 3, 3])
    })

    it('makes new pods at a restart, and more or fewer when it is scaled', (): void => {
        const before: ClusterData = calm()
        const names = (data: ClusterData): string[] => viewOf(data, 'Deployment', 'web', NOW).pods.map(({name}): string => name)
        const restarted = changed(before, 'web', (spec: KubeObject): object => ({template: {...spec.template, metadata: {...spec.template.metadata, annotations: {'kubectl.kubernetes.io/restartedAt': '2026-12-14T08:00:00Z'}}}}), 20)
        assert.strictEqual(names(restarted.data).length, 3)
        assert.ok(names(restarted.data).every((name: string): boolean => !names(before).includes(name)))
        assert.strictEqual(viewOf(changed(before, 'web', (): object => ({replicas: 5}), 6).data, 'Deployment', 'web', NOW + 24000).ready, 5)
        assert.deepStrictEqual(viewOf(changed(before, 'web', (): object => ({replicas: 0}), 1).data, 'Deployment', 'web', NOW + 4000).pods, [])
    })

    it('leaves the data it was given as it was', (): void => {
        const before: ClusterData = calm()
        const copy: string = JSON.stringify(before)
        changed(before, 'web', (): object => ({replicas: 1}), 3)
        assert.strictEqual(JSON.stringify(before), copy)
    })

    it('has an earlier version of everything that can go back', (): void => {
        const data: ClusterData = calm()
        const [now, before]: KubeObject[] = versionsOf('Deployment', find(data, 'deployments', 'web'), data.pods)
        assert.notStrictEqual(now.spec.template.spec.containers[0].image, before.spec.template.spec.containers[0].image)
        const [latest, older]: KubeObject[] = versionsOf('StatefulSet', data.statefulSets![0])
        assert.deepStrictEqual([latest.revision - older.revision, older.data.spec.template.$patch], [1, 'replace'])
    })
})
