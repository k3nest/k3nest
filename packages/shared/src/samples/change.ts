import type {ClusterData, KubeObject, WorkloadKind} from '../health/index.js'
import {copyOf, hashOf, iso, podOf, preparing, RESTARTED, settle, uidOf} from './objects.js'

/**
 * The lists of the workloads that a person can change
 */
const LISTS: Partial<Record<WorkloadKind, 'deployments' | 'statefulSets' | 'daemonSets'>> = {Deployment: 'deployments', StatefulSet: 'statefulSets', DaemonSet: 'daemonSets'}

const REVISION: string = 'deployment.kubernetes.io/revision'

const text = (value: unknown): string => JSON.stringify(value) ?? ''

const isOf = (object: KubeObject, kind: WorkloadKind) => (pod: KubeObject): boolean => {
    const owner: { kind: string, name: string } | undefined = pod.metadata.ownerReferences?.[0]
    if (!owner || pod.metadata.namespace !== object.metadata.namespace) return false
    return kind === 'Deployment' ? owner.kind === 'ReplicaSet' && owner.name.slice(0, owner.name.lastIndexOf('-')) === object.metadata.name : owner.kind === kind && owner.name === object.metadata.name
}

/**
 * Put a workload that somebody has changed into a sample, and let its pods follow. Those of a Deployment do it one by one,
 * with advanceSample(); those of the others are there at once
 * @param data is not changed
 * @param kind
 * @param changed the object as the person left it
 * @param now
 */
export function changeSample(data: ClusterData, kind: WorkloadKind, changed: KubeObject, now: Date): ClusterData {
    const list = LISTS[kind]
    const before: KubeObject | undefined = list && data[list]?.find(({metadata}: KubeObject): boolean => metadata.name === changed.metadata.name && metadata.namespace === changed.metadata.namespace)
    if (!list || !before) return data
    const object: KubeObject = copyOf(changed)
    const result = (pods: KubeObject[] | undefined): ClusterData => ({...data, [list]: data[list]!.map((each: KubeObject): KubeObject => each === before ? object : each), ...(pods ? {pods: pods} : {})})
    if (text(before.spec) === text(object.spec)) return result(undefined)
    object.metadata.generation = (object.metadata.generation ?? 1) + 1
    if (kind === 'Deployment' && text(before.spec.template) !== text(object.spec.template)) {
        object.metadata.annotations = {...object.metadata.annotations, [REVISION]: String(Number(before.metadata.annotations?.[REVISION] ?? 1) + 1)}
    }
    if (!data.pods) return result(undefined)
    const time: number = now.getTime()
    const mine = isOf(object, kind)
    const others: KubeObject[] = data.pods.filter((pod: KubeObject): boolean => !mine(pod))
    let own: KubeObject[] = data.pods.filter(mine)
    const wanted: number = kind === 'DaemonSet' ? own.length : object.spec.replicas
    const node = (index: number): string => data.nodes?.[index % data.nodes.length]?.metadata.name ?? 'node1'
    if (kind === 'Deployment') {
        const isNew = (pod: KubeObject): boolean => pod.metadata.labels?.['pod-template-hash'] === hashOf(object)
        //What cannot start is the first that goes
        own = own.filter((pod: KubeObject): boolean => isNew(pod) || pod.status.phase === 'Running').slice(0, wanted)
        if (own.every(isNew)) {
            for (let index: number = own.length; index < wanted; index++) {
                const pod: KubeObject = podOf(kind, object, `${time}/${index}`, node(index), time)
                preparing(pod, time, 'image')
                own.push(pod)
            }
        }
    } else own = Array.from({length: wanted}, (_: unknown, index: number): KubeObject => podOf(kind, object, kind === 'StatefulSet' ? index : `${time}/${index}`, own[index]?.spec.nodeName ?? node(index), time))
    settle(kind, object, own, {changed: time}, wanted, time)
    return result([...others, ...own])
}

/**
 * The version of a workload as Kubernetes keeps it: a ReplicaSet of a Deployment, a ControllerRevision of the others
 * @param kind
 * @param object
 * @param number
 * @param created
 */
export function versionOf(kind: WorkloadKind, object: KubeObject, number: number, created: string): KubeObject {
    const {namespace, name, uid, labels} = object.metadata
    const hash: string = hashOf(object)
    const metadata: KubeObject['metadata'] = {
        name: `${name}-${hash}`, namespace: namespace, uid: uidOf(`rs/${namespace}/${name}/${hash}`), creationTimestamp: created, labels: {...object.spec.template.metadata?.labels, ...labels},
        ownerReferences: [{kind: kind, name: name, uid: uid, controller: true} as { kind: string, name: string }]
    }
    const template: KubeObject = copyOf(object.spec.template)
    if (kind !== 'Deployment') return {metadata: metadata, revision: number, data: {spec: {template: {...template, $patch: 'replace'}}}}
    template.metadata = {...template.metadata, labels: {...template.metadata?.labels, 'pod-template-hash': hash}}
    return {metadata: {...metadata, annotations: {[REVISION]: String(number)}}, spec: {replicas: 0, selector: {matchLabels: {...object.spec.selector?.matchLabels, 'pod-template-hash': hash}}, template: template}, status: {replicas: 0}}
}

/**
 * The versions of a workload that was not changed yet: the one of now, and the one before it
 * @param kind
 * @param object
 * @param pods those of the sample: where an older one still runs, its version was the one before
 */
export function versionsOf(kind: WorkloadKind, object: KubeObject, pods: KubeObject[] = []): KubeObject[] {
    const image: string = object.spec.template.spec.containers[0].image
    const older: string | undefined = pods.filter(isOf(object, kind)).map((pod: KubeObject): string => pod.spec.containers[0].image).find((each: string): boolean => each !== image)
    const before: KubeObject = copyOf(object)
    before.spec.template.spec.containers[0].image = older ?? `${image.replace(/@.*$|:[^/:]+$/, '')}:${earlier(/:([^/:]+)$/.exec(image)?.[1] ?? '')}`
    delete before.spec.template.metadata?.annotations?.[RESTARTED]
    const number: number = Math.max(2, Number(object.metadata.annotations?.[REVISION] ?? 2))
    const now: number = Date.parse(object.status?.conditions?.find(({type}: { type: string }): boolean => type === 'Progressing')?.lastUpdateTime ?? object.metadata.creationTimestamp)
    return [versionOf(kind, object, number, iso(now)), versionOf(kind, before, number - 1, iso(now - 9 * 24 * 3_600_000))]
}

function earlier(tag: string): string {
    const numbers: RegExpExecArray | null = /^(.*?)(\d+)\.(\d+)$/.exec(tag)
    if (!numbers) return 'before'
    const [, head, middle, last] = numbers
    return Number(last) ? `${head}${middle}.${Number(last) - 1}` : `${head}${Math.max(0, Number(middle) - 1)}.${Number(middle) ? 3 : 0}`
}
