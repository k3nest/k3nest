import type {KubeObject} from 'shared/health'
import {LABEL, LABEL_VALUE} from '../edit/objects.ts'
import type {Kind} from '../data/kinds'

export const NODES: Kind = {group: '', version: 'v1', resource: 'nodes', kind: 'Node', namespaced: false}

export const nodePath = (name: string): string => `/api/v1/nodes/${encodeURIComponent(name)}`

export const EFFECTS = ['NoSchedule', 'PreferNoSchedule', 'NoExecute'] as const

export interface Taint {
    key: string
    value?: string
    effect: string
}

/**
 * The labels and taints of a node that are for people to set, as they stand in the fields
 */
export interface NodeMarks {
    labels: { name: string, value: string }[]
    taints: Required<Taint>[]
}

const SYSTEM: RegExp = /(^|\.)(kubernetes\.io|k8s\.io|k3s\.io|cattle\.io|k3nest\.dev)$/

/**
 * Whether a label is for Kubernetes, k3s or k3nest to set. Where a node stands is for people to say, though the name is one of Kubernetes.
 * One of k3s decides which nodes have the ports of the Services: on one node alone, it closes them on all others
 */
export function isSystemLabel(name: string): boolean {
    const [domain, rest] = name.split('/')
    return rest !== undefined && SYSTEM.test(domain!) && domain !== 'topology.kubernetes.io'
}

/**
 * Whether a taint comes and goes with the state of the node. One that keeps the pods off a server is for people
 */
export const isSystemTaint = ({key}: Pick<Taint, 'key'>): boolean => /^node\.(cloudprovider\.)?kubernetes\.io\//.test(key)

const taintsOf = ({spec}: KubeObject): Taint[] => (spec?.taints ?? []) as Taint[]

export function marksOf(node: KubeObject): NodeMarks {
    return {
        labels: Object.entries(node.metadata.labels ?? {}).filter(([name]) => !isSystemLabel(name)).map(([name, value]) => ({name, value})),
        taints: taintsOf(node).filter((taint: Taint) => !isSystemTaint(taint)).map(({key, value = '', effect}: Taint) => ({key, value, effect}))
    }
}

/**
 * What the system has set, to look at: a workload can ask for these labels too
 */
export function systemOf(node: KubeObject): { labels: [string, string][], taints: Taint[] } {
    return {labels: Object.entries(node.metadata.labels ?? {}).filter(([name]) => isSystemLabel(name)), taints: taintsOf(node).filter(isSystemTaint)}
}

const sameTaint = (one: Taint, other: Taint): boolean => one.key === other.key && one.effect === other.effect && (one.value ?? '') === (other.value ?? '')

/**
 * The node with other labels and taints. What the system has set stays as it is, and so does a taint nobody touched, with its time
 */
export function withMarks(node: KubeObject, {labels, taints}: NodeMarks): KubeObject {
    const {taints: _before, ...spec} = node.spec ?? {}
    const all: Taint[] = [
        ...systemOf(node).taints,
        ...taints.map(({key, value, effect}): Taint => {
            const wanted: Taint = {key: key.trim(), ...value.trim() ? {value: value.trim()} : {}, effect}
            return taintsOf(node).find((taint: Taint) => sameTaint(taint, wanted)) ?? wanted
        })
    ]
    return {
        ...node,
        metadata: {...node.metadata, labels: Object.fromEntries([...systemOf(node).labels, ...labels.map(({name, value}) => [name.trim(), value.trim()])])},
        spec: {...spec, ...all.length ? {taints: all} : {}}
    }
}

export function withScheduling(node: KubeObject, on: boolean): KubeObject {
    const {unschedulable: _before, ...spec} = node.spec ?? {}
    return {...node, spec: {...spec, ...on ? {} : {unschedulable: true}}}
}

export type MarkProblem = 'invalid' | 'system' | 'twice'

/**
 * What is wrong in the fields, by the place: labels.0, taints.1
 */
export function problemsOf({labels, taints}: NodeMarks): Record<string, MarkProblem> {
    const problems: Record<string, MarkProblem> = {}
    labels.forEach(({name, value}, i: number) => {
        const key: string = name.trim()
        if (!LABEL.test(key) || !LABEL_VALUE.test(value.trim())) problems[`labels.${i}`] = 'invalid'
        else if (isSystemLabel(key)) problems[`labels.${i}`] = 'system'
        else if (labels.findIndex((other) => other.name.trim() === key) !== i) problems[`labels.${i}`] = 'twice'
    })
    taints.forEach((taint, i: number) => {
        const key: string = taint.key.trim()
        if (!LABEL.test(key) || !LABEL_VALUE.test(taint.value.trim())) problems[`taints.${i}`] = 'invalid'
        else if (isSystemTaint({key})) problems[`taints.${i}`] = 'system'
        //Kubernetes takes one of a key for each effect
        else if (taints.findIndex((other) => other.key.trim() === key && other.effect === taint.effect) !== i) problems[`taints.${i}`] = 'twice'
    })
    return problems
}

interface Toleration {
    key?: string
    operator?: string
    value?: string
    effect?: string
}

/**
 * The pods a node throws out at once when it gets other taints: those that run there and tolerate one of the new ones with the effect
 * NoExecute not
 * @param node as it is
 * @param marks
 * @param pods of the node
 */
export function evictedBy(node: KubeObject, marks: NodeMarks, pods: readonly KubeObject[]): KubeObject[] {
    const added: Taint[] = taintsOf(withMarks(node, marks)).filter((taint: Taint) => taint.effect === 'NoExecute' && !taintsOf(node).some((before: Taint) => sameTaint(before, taint)))
    if (!added.length) return []
    return pods.filter(({metadata, spec, status}: KubeObject) => !metadata.annotations?.['kubernetes.io/config.mirror'] && status?.phase !== 'Succeeded' && status?.phase !== 'Failed'
        && added.some((taint: Taint) => !((spec?.tolerations ?? []) as Toleration[]).some(({key, operator, value, effect}: Toleration) =>
            (!effect || effect === taint.effect) && (!key || key === taint.key) && (operator === 'Exists' || !!key && (value ?? '') === (taint.value ?? '')))))
}
