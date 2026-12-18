/**
 * What the pods of a namespace may have of their node, as Kubernetes itself knows it: the Pod Security Standards. Without a limit whoever
 * may make a pod in one namespace may make one with the disk of the node in it, and has the whole cluster
 */

import type {KubeObject} from '../health/index.js'

export type SecurityLevel = 'privileged' | 'baseline' | 'restricted'

/**
 * From none to the strictest
 */
export const SECURITY_LEVELS: readonly SecurityLevel[] = ['privileged', 'baseline', 'restricted']

const ENFORCED: string = 'pod-security.kubernetes.io/enforce'

/**
 * Tells it already of a Deployment. The first one lets that pass, and refuses its pods
 */
const TOLD: string = 'pod-security.kubernetes.io/warn'

/**
 * What a namespace gets that somebody is let into who has not the whole cluster
 */
export const LIMIT: SecurityLevel = 'baseline'

/**
 * The labels of a level
 */
export const labelsOfLevel = (level: SecurityLevel): Record<string, string> => ({[ENFORCED]: level, [TOLD]: level})

/**
 * @param namespace
 * @returns undefined when nobody has decided about it: then nothing is refused
 */
export const levelOf = ({metadata: {labels}}: Pick<KubeObject, 'metadata'>): SecurityLevel | undefined => SECURITY_LEVELS.find((level: SecurityLevel): boolean => level === labels?.[ENFORCED])

/**
 * Pods there are that a level would refuse
 */
export interface Unfit {
    pod: string
    /**
     * How many others are like it
     */
    others: number
    /**
     * What they have that the level does not allow, in the words of Kubernetes
     */
    why: string[]
}

/**
 * The texts of a Warning header. Several are in one, with commas between them and inside of them
 * @param header
 */
export const warningsIn = (header: string | null | undefined): string[] => [...(header ?? '').matchAll(/\b299 \S+ "((?:[^"\\]|\\.)*)"/g)].map(([, text]: RegExpMatchArray): string => text.replace(/\\(.)/g, '$1'))

/**
 * The pods that Kubernetes names when a namespace is to get a level
 * @param warnings
 */
export function unfitIn(warnings: readonly string[]): Unfit[] {
    return warnings.flatMap((text: string): Unfit[] => {
        const [, pod, others, why] = text.match(/^([a-z0-9][a-z0-9.-]*)(?: \(and (\d+) other pods?\))?: (.+)$/) ?? []
        return pod ? [{pod: pod, others: Number(others ?? 0), why: why.split(', ')}] : []
    })
}

/**
 * What is said when a pod is refused for the level of its namespace, or would be
 * @param message of the API, of a controller or of a warning
 * @returns what it has that the level does not allow, without the containers and volumes it is about
 */
export function violationIn(message: string): { level: string, what: string[] } | undefined {
    const [, level, why] = message.match(/violates? PodSecurity "([^":]+)[^"]*": (.+)$/s) ?? []
    return level ? {level: level, what: why.replace(/ \([^()]*(?:\([^()]*\)[^()]*)*\)/g, '').split(', ')} : undefined
}

interface Binding extends KubeObject {
    roleRef?: { name: string }
    subjects?: { kind: string, name: string, namespace?: string }[]
}

/**
 * The accounts of a namespace that have rights in the whole cluster. Whoever may change what runs in the namespace may take them
 * @param bindings the ClusterRoleBindings
 * @param namespace
 */
export function accountsBeyond(bindings: readonly KubeObject[], namespace: string): string[] {
    return [...new Set((bindings as readonly Binding[]).flatMap(({subjects}: Binding): string[] => (subjects ?? []).flatMap(({kind, name, namespace: of}): string[] =>
        kind === 'ServiceAccount' && of === namespace ? [name] : kind === 'Group' && name === `system:serviceaccounts:${namespace}` ? ['*'] : [])))].sort()
}
