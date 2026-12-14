import {judgeNode} from './nodes.js'
import {byName, keyOf, timeOf} from './kube.js'
import type {Judgement} from './reasons.js'
import type {ClusterData, KubeObject} from './types.js'

/**
 * What is needed beside an object to judge it: the time, the nodes that are gone, the warnings and the usage. Made once for
 * all the objects of a page
 */
export interface Surroundings {
    /**
     * The time everything is judged at, in milliseconds
     */
    now: number
    /**
     * The nodes that are not ready, by name, and how they were judged. Without the ones that just joined
     */
    lost: ReadonlyMap<string, Judgement>
    /**
     * The nodes that joined, and are not ready yet
     */
    joining: ReadonlySet<string>
    /**
     * The warnings about an object, the newest first
     * @param kind
     * @param namespace
     * @param name
     */
    warningsOf(kind: string, namespace: string | undefined, name: string): readonly KubeObject[]
    /**
     * The sample of the metrics of a pod
     * @param namespace
     * @param name
     */
    metricsOf(namespace: string | undefined, name: string): KubeObject | undefined
}

/**
 * When something was last seen, as an event of core/v1 tells it
 * @param warning
 */
export function seenAt(warning: KubeObject): string | undefined {
    return warning.series?.lastObservedTime ?? warning.lastTimestamp ?? warning.eventTime ?? warning.metadata.creationTimestamp
}

/**
 * Make the surroundings from the nodes, the warnings and the metrics, as far as they are loaded
 * @param data
 * @param now
 */
export function surroundings(data: Pick<ClusterData, 'nodes' | 'warnings' | 'podMetrics'>, now: Date): Surroundings {
    const time: number = now.getTime()
    const lost: [string, Judgement][] = []
    const joining: Set<string> = new Set()
    for (const node of data.nodes ?? []) {
        const judgement: Judgement = judgeNode(node, time)
        if (judgement.mark === 'failed') lost.push([node.metadata.name, judgement])
        if (judgement.mark === 'progress') joining.add(node.metadata.name)
    }
    const warnings: Map<string, KubeObject[]> = new Map()
    for (const warning of data.warnings ?? []) {
        //The list is asked for with type=Warning, but whoever passes all events gets the same result
        if (warning.type && warning.type !== 'Warning') continue
        const {kind, namespace, name} = warning.involvedObject ?? {}
        const key: string = `${kind}:${keyOf(namespace ?? warning.metadata.namespace, name)}`
        const known: KubeObject[] | undefined = warnings.get(key)
        if (known) known.push(warning)
        else warnings.set(key, [warning])
    }
    for (const some of warnings.values()) {
        some.sort((a: KubeObject, b: KubeObject): number => (timeOf(seenAt(b)) - timeOf(seenAt(a))) || byName(a.metadata.name, b.metadata.name))
    }
    const metrics: Map<string, KubeObject> = new Map(
        (data.podMetrics ?? []).map((sample: KubeObject): [string, KubeObject] => [keyOf(sample.metadata.namespace, sample.metadata.name), sample])
    )
    return {
        now: time,
        lost: new Map(lost.sort((a: [string, Judgement], b: [string, Judgement]): number => byName(a[0], b[0]))),
        joining: joining,
        warningsOf: (kind: string, namespace: string | undefined, name: string): readonly KubeObject[] =>
            warnings.get(`${kind}:${keyOf(namespace, name)}`) ?? [],
        metricsOf: (namespace: string | undefined, name: string): KubeObject | undefined => metrics.get(keyOf(namespace, name))
    }
}
