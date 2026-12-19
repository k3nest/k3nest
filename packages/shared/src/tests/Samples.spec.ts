import {describe, it} from 'node:test'
import assert from 'node:assert'
import {readdirSync, readFileSync} from 'node:fs'
import path from 'node:path'
import {
    clusterOverview, DEFAULT_LAYER, judgeNode, judgePod, MARKS, namespaceOverview, quantityOf, reasonInfo, REASONS, surroundings, type Attention, type ClusterData, type ClusterOverview, type InstanceView, type PodView, type KubeObject, type Mark, type NamespaceOverview, type ReasonInfo,
    type Surroundings, type Usage, type WorkloadGroup, type WorkloadView
} from '../health/index.js'
import type {Reason} from '../index.js'
import {advanceSample, sampleCluster, SAMPLE_NAMESPACE, type SampleOptions} from '../samples/index.js'
import {NOW} from './objects.js'

const SIZES: number[] = [5, 50, 300]

const SCENES: SampleOptions['scene'][] = ['calm', 'usual', 'everything', 'lostNode']

function sample(more: Partial<SampleOptions> = {}): ClusterData {
    return sampleCluster({now: NOW, workloads: 50, scene: 'usual', layers: true, ...more})
}

function page(data: ClusterData, now: Date = NOW): NamespaceOverview {
    return namespaceOverview(data, SAMPLE_NAMESPACE, {now: now})
}

function viewsOf(overview: NamespaceOverview): Map<string, WorkloadView> {
    return new Map(overview.groups.flatMap(({workloads}: WorkloadGroup): WorkloadView[] => workloads).map((view: WorkloadView): [string, WorkloadView] => [view.name, view]))
}

/**
 * A reason, the mark it came with, and what it was said of
 */
interface Said {
    mark: Mark | undefined
    reason: Reason
    of: ReasonInfo['of'][number]
}

/**
 * Everything that is said of a cluster: on both pages, and of each pod and node on its own
 */
function saidOf(data: ClusterData): Said[] {
    const said: Said[] = []
    const say = (of: Said['of'], thing: { mark?: Mark, reason?: Reason }): void => {
        if (thing.reason) said.push({mark: thing.mark, reason: thing.reason, of: of})
    }
    const kindOf = (kind: string): Said['of'] => kind === 'Node' ? 'node' : kind === 'PersistentVolumeClaim' ? 'claim' : kind === 'Ingress' || kind.endsWith('Route') ? 'entry' : kind === 'Service' ? 'service' : kind.endsWith('Job') ? 'job' : 'workload'
    const overview: NamespaceOverview = page(data)
    const cluster: ClusterOverview = clusterOverview(data, {now: NOW})
    for (const row of [...overview.attention, ...cluster.attention]) say(kindOf(row.subject.kind), row)
    for (const view of viewsOf(overview).values()) {
        say(kindOf(view.kind), view)
        for (const pod of view.pods) say('pod', pod)
    }
    //The others are repeated from the workload
    for (const entry of overview.entries) if (entry.reason && reasonInfo(entry.reason.code)!.of.includes('entry')) say('entry', entry)
    for (const claim of overview.claims) say('claim', claim)
    for (const {reason} of overview.warnings) say('event', {reason: reason})
    const around: Surroundings = surroundings(data, NOW)
    for (const pod of data.pods ?? []) say('pod', judgePod(pod, around))
    for (const node of data.nodes ?? []) say('node', judgeNode(node, NOW.getTime()))
    return said
}

describe('the samples', (): void => {
    for (const workloads of SIZES) for (const scene of SCENES) it(`have ${workloads} workloads in ${scene}, always the same`, (): void => {
        const data: ClusterData = sample({workloads: workloads, scene: scene})
        assert.deepStrictEqual(sample({workloads: workloads, scene: scene}), data)
        assert.notDeepStrictEqual(sample({workloads: workloads, scene: scene, seed: 3}), data)
        const overview: NamespaceOverview = page(data)
        assert.strictEqual(viewsOf(overview).size, workloads)
        assert.deepStrictEqual([overview.grouping, overview.missing], ['layer', undefined])
        //Without a single label all stand in the default layer
        assert.deepStrictEqual(page(sample({workloads: workloads, scene: scene, layers: false})).groups.map(({key}: WorkloadGroup): string => key), [DEFAULT_LAYER])
    })

    it('are objects as the API gives them: the owners, the claims and the metrics fit the pods, and no name is there twice', (): void => {
        for (const scene of SCENES) {
            const data: ClusterData = sample({workloads: 300, scene: scene})
            const names: string[] = Object.entries(data).flatMap(([list, objects]: [string, KubeObject[]]): string[] => objects.map(({metadata}: KubeObject): string => `${list}/${metadata.namespace}/${metadata.name}`))
            assert.deepStrictEqual(names.filter((name: string, index: number): boolean => names.indexOf(name) !== index), [])
            const pods: Set<string> = new Set(data.pods!.map(({metadata}: KubeObject): string => metadata.name))
            for (const {metadata} of data.podMetrics!) assert.ok(pods.has(metadata.name))
            const nodes: Set<string> = new Set(data.nodes!.map(({metadata}: KubeObject): string => metadata.name))
            for (const pod of data.pods!) if (pod.spec.nodeName) assert.ok(nodes.has(pod.spec.nodeName))
            const known: Set<string> = new Set([...viewsOf(page(data)).values()].flatMap(({pods: some}: WorkloadView): string[] => some.map(({name}: { name: string }): string => name)).concat(page(data).instances?.filter(({kind}: InstanceView): boolean => kind !== 'Pod').flatMap(({pods: some}: InstanceView): string[] => some.map(({name}: PodView): string => name)) ?? []))
            const left: KubeObject[] = data.pods!.filter((pod: KubeObject): boolean => !known.has(pod.metadata.name))
            //What was evicted, the first try of a job, and the pod of nobody
            assert.deepStrictEqual(left.map(({metadata, status}: KubeObject): string => `${metadata.labels!['app.kubernetes.io/name']} ${status.phase}`).sort(), scene === 'everything'
                ? ['cart Failed', 'rebuild-search-index Failed', 'undefined Running'] : [])
            for (const list of [data.deployments!, data.pods!]) for (const {metadata} of list) assert.ok(Date.parse(metadata.creationTimestamp!) <= NOW.getTime(), metadata.name)
        }
    })

    it('have only a few things wrong in usual', (): void => {
        for (const workloads of SIZES) {
            const overview: NamespaceOverview = page(sample({workloads: workloads}))
            assert.deepStrictEqual(overview.attention.map(({subject, reason}: Attention): string => `${subject.name} ${reason.code}`), ['pay-worker imagePullFailed', 'search memoryNearLimit'])
            assert.deepStrictEqual([overview.attention[0].reason.params!.ready, overview.attention[0].reason.params!.wanted], [2, 3])
            assert.deepStrictEqual([overview.counts.progress, overview.counts.idle], [1, workloads < 50 ? 1 : 2])
            assert.deepStrictEqual(overview.elsewhere, ['media'])
        }
    })

    it('have one row for the lost node', (): void => {
        const {attention}: NamespaceOverview = page(sample({scene: 'lostNode'}))
        assert.deepStrictEqual(attention.map(({subject}: Attention): string => subject.name), ['node2'])
        assert.ok(attention[0].affected! > 5)
    })

    it('know every mark and every reason in everything, and no other', (): void => {
        for (const workloads of [50, 300]) {
            const said: Said[] = saidOf(sample({workloads: workloads, scene: 'everything'}))
            const codes: Set<string> = new Set(said.map(({reason}: Said): string => reason.code))
            assert.deepStrictEqual(REASONS.map(({code}: ReasonInfo): string => code).filter((code: string): boolean => !codes.has(code)), [])
            const {counts}: NamespaceOverview = page(sample({workloads: workloads, scene: 'everything'}))
            for (const mark of MARKS) assert.ok(counts[mark] > 0, mark)
        }
    })

    it('say nothing that REASONS does not describe', (): void => {
        for (const scene of SCENES) for (const open of [SAMPLE_NAMESPACE, null]) for (const {mark, reason, of} of saidOf(sample({scene: scene, open: open}))) {
            const info: ReasonInfo | undefined = reasonInfo(reason.code)
            assert.ok(info, reason.code)
            assert.ok(info.of.includes(of), `${reason.code} of ${of}`)
            if (mark) assert.ok(info.marks.includes(mark), `${reason.code} with ${mark}`)
            const given: string[] = Object.keys(reason.params ?? {})
            const known: string[] = Object.keys(info.params).map((name: string): string => name.replace('?', ''))
            assert.deepStrictEqual(given.filter((name: string): boolean => !known.includes(name) && !((of === 'workload' || of === 'entry') && (name === 'ready' || name === 'wanted'))), [], reason.code)
            assert.deepStrictEqual(Object.keys(info.params).filter((name: string): boolean => !name.endsWith('?') && !given.includes(name)), [], reason.code)
            if (of === 'workload') assert.ok(given.includes('ready') && given.includes('wanted'), reason.code)
        }
    })

    it('use less memory than the nodes and the quota have', (): void => {
        for (const workloads of SIZES) {
            const data: ClusterData = sample({workloads: workloads, scene: 'everything'})
            const {memory, memoryLimit}: Usage = page(data).usage!
            const room: number = data.nodes!.slice(0, 3).reduce((sum: number, {status}: KubeObject): number => sum + quantityOf(status.capacity.memory)!, 0)
            assert.ok(memory < memoryLimit! && memory < room, `${workloads}: ${memory} of ${memoryLimit} and ${room}`)
        }
    })

    it('have five different marks in everything already with five workloads', (): void => {
        const {counts}: NamespaceOverview = page(sample({workloads: 5, scene: 'everything'}))
        assert.deepStrictEqual(counts, {failed: 1, warning: 1, unknown: 1, progress: 1, ok: 2, idle: 1})
    })

    it('leave out what belongs to a namespace when none is open', (): void => {
        const data: ClusterData = sample({open: null})
        assert.deepStrictEqual([data.pods, data.services, data.warnings], [undefined, undefined, undefined])
        assert.ok(clusterOverview(data, {now: NOW}).total > 50)
    })
})

describe('a sample that moves on', (): void => {
    it('tells a rollout, a restart, and a problem that is solved, and touches only what changes', (): void => {
        let data: ClusterData = sample({scene: 'calm', workloads: 23})
        const before: ClusterData = data
        const copy: string = JSON.stringify(data)
        const seen: Set<string> = new Set()
        for (let tick: number = 1; tick <= 28; tick++) {
            const now: Date = new Date(NOW.getTime() + tick * 5000)
            const next: ClusterData = advanceSample(data, tick, now)
            const same: number = next.pods!.filter((pod: KubeObject): boolean => data.pods!.includes(pod)).length
            assert.ok(same >= next.pods!.length - 4, `${next.pods!.length - same} pods changed at once`)
            assert.strictEqual(next.statefulSets, data.statefulSets)
            data = next
            const overview: NamespaceOverview = page(data, now)
            assert.strictEqual(overview.total, 23)
            for (const {reason, mark, ready, wanted, name} of viewsOf(overview).values()) {
                if (reason) seen.add(`${mark} ${reason.code}`)
                assert.ok(ready >= wanted, `${name} lost a pod`)
            }
            if (tick === 10) assert.ok(overview.attention.some(({reason}: Attention): boolean => reason.code === 'imagePullFailed'))
            if (tick === 13) assert.ok(!overview.attention.some(({reason}: Attention): boolean => reason.code === 'imagePullFailed'))
        }
        assert.deepStrictEqual([...seen].sort(), ['failed imagePullFailed', 'ok restarted', 'progress updating'])
        assert.strictEqual(JSON.stringify(before), copy)
    })

    it('finishes what was under way', (): void => {
        let data: ClusterData = sample()
        for (let tick: number = 1; tick <= 4; tick++) data = advanceSample(data, tick, new Date(NOW.getTime() + tick * 5000))
        assert.strictEqual(viewsOf(page(data, new Date(NOW.getTime() + 20000))).get('order-api')!.mark, 'ok')
    })
})

describe('health and samples', (): void => {
    it('make the page of 300 workloads in well under 20 ms', (): void => {
        const data: ClusterData = sample({workloads: 300, scene: 'everything'})
        const times: number[] = []
        for (let run: number = 0; run < 40; run++) {
            const start: number = performance.now()
            page(data)
            times.push(performance.now() - start)
        }
        const median: number = [...times].sort((a: number, b: number): number => a - b)[20]
        console.log(`300 workloads, ${data.pods!.length} pods: the first time ${times[0].toFixed(1)} ms, then ${median.toFixed(1)} ms`)
        assert.ok(median < 20, `${median} ms`)
    })

    it('need neither Node.js nor a browser, and depend on nothing but what they are given', (): void => {
        for (const directory of ['health', 'samples']) for (const file of readdirSync(path.join(import.meta.dirname, '..', directory))) {
            if (!file.endsWith('.js')) continue
            const code: string = readFileSync(path.join(import.meta.dirname, '..', directory, file), 'utf8')
            assert.doesNotMatch(code, /from '(?!\.\.?\/)|\b(process|Buffer|window|document|crypto|structuredClone)\b[.(]|Date\.now|new Date\(\)|Math\.random|localeCompare|toLocale/, `${directory}/${file}`)
        }
    })
})
