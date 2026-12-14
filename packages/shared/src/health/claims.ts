import {byName, createdOf, earlier, timeOf} from './kube.js'
import {hasEnded, PATIENCE} from './pods.js'
import {because, type Judgement} from './reasons.js'
import type {Surroundings} from './surroundings.js'
import type {ClaimView, KubeObject, WorkloadKind} from './types.js'

const SELECTED_NODE: string = 'volume.kubernetes.io/selected-node'

/**
 * Written as soon as Kubernetes asks for the volume. A class that waits for the first user asks only then
 */
const PROVISIONERS: string[] = ['volume.kubernetes.io/storage-provisioner', 'volume.beta.kubernetes.io/storage-provisioner']

/**
 * Who uses a claim
 */
export interface ClaimUse {
    /**
     * The workloads and the pods without one, by name
     */
    names: string[]
    /**
     * Whether something that runs or wants to run needs it now, and since when, when the pods are loaded
     */
    wanted: boolean
    since?: string
}

/**
 * A workload that may use a claim, and whether it wants pods
 */
export interface ClaimUser {
    kind: WorkloadKind
    object: KubeObject
    wanted: boolean
}

interface Volume {
    persistentVolumeClaim?: { claimName: string }
    ephemeral?: object
}

/**
 * Whether the pods of a workload use a claim, by its template and by the claims a StatefulSet makes
 * @param claim the name of the claim
 * @param kind
 * @param object
 */
export function usesClaim(claim: string, kind: WorkloadKind, object: KubeObject): boolean {
    const template: KubeObject | undefined = kind === 'CronJob' ? object.spec?.jobTemplate?.spec?.template : object.spec?.template
    const volumes: Volume[] = template?.spec?.volumes ?? []
    if (volumes.some((volume: Volume): boolean => volume.persistentVolumeClaim?.claimName === claim)) return true
    if (kind !== 'StatefulSet') return false
    const own: KubeObject[] = object.spec?.volumeClaimTemplates ?? []
    return own.some((some: KubeObject): boolean => {
        const prefix: string = `${some.metadata.name}-${object.metadata.name}-`
        return claim.startsWith(prefix) && /^\d+$/.test(claim.slice(prefix.length))
    })
}

/**
 * The pods that use a claim and have not ended
 * @param claim
 * @param pods of its namespace
 */
export function podsWithClaim(claim: string, pods: readonly KubeObject[]): KubeObject[] {
    return pods.filter((pod: KubeObject): boolean => !hasEnded(pod)
        && (pod.spec?.volumes as Volume[] | undefined ?? []).some((volume: Volume): boolean => volume.persistentVolumeClaim?.claimName === claim))
}

/**
 * Judge a claim
 * @param claim
 * @param use
 * @param around
 */
export function judgeClaim(claim: KubeObject, use: Pick<ClaimUse, 'wanted' | 'since'>, around: Surroundings): Judgement {
    const {metadata, spec, status} = claim
    if (status?.phase === 'Bound') return {mark: 'ok'}
    if (status?.phase === 'Lost') return {mark: 'failed', reason: because('claimLost')}
    const asked: boolean = PROVISIONERS.some((name: string): boolean => !!metadata.annotations?.[name]) || !!metadata.annotations?.[SELECTED_NODE]
    if (!asked && !use.wanted && spec?.storageClassName) return {mark: 'idle', reason: because('waitingForConsumer')}
    //One that waited for its first user has been on its way only since there is one
    const created: string | undefined = createdOf(claim)
    const since: string | undefined = use.since && timeOf(use.since) > timeOf(created) ? use.since : created
    const failure: KubeObject | undefined = around.warningsOf('PersistentVolumeClaim', metadata.namespace, metadata.name)
        .find((warning: KubeObject): boolean => /ProvisioningFailed|VolumeMismatch|FailedBinding/.test(warning.reason))
    if (around.now - timeOf(since) < PATIENCE) return {mark: 'progress', reason: because('claimPending'), since: since}
    if (failure) return {mark: 'failed', reason: because('provisioningFailed', {}, failure.message), since: since}
    return {mark: 'warning', reason: because('claimPending'), since: since}
}

/**
 * Find out who uses a claim
 * @param claim
 * @param workloads those of its namespace
 * @param pods those of its namespace; undefined when they are not loaded
 * @param loose the names of the pods that belong to no workload
 */
export function claimUseOf(
    claim: KubeObject, workloads: readonly ClaimUser[], pods: readonly KubeObject[] | undefined, loose: ReadonlySet<string>
): ClaimUse {
    const name: string = claim.metadata.name
    const users: ClaimUser[] = workloads.filter(({kind, object}: ClaimUser): boolean => usesClaim(name, kind, object))
    const consumers: KubeObject[] = podsWithClaim(name, pods ?? [])
    const names: Set<string> = new Set(users.map(({object}: ClaimUser): string => object.metadata.name))
    for (const pod of consumers) if (loose.has(pod.metadata.name)) names.add(pod.metadata.name)
    return {
        names: [...names].sort(byName),
        wanted: pods ? consumers.length > 0 : users.some(({wanted}: ClaimUser): boolean => wanted),
        since: consumers.reduce((first: string | undefined, pod: KubeObject): string | undefined => earlier(first, createdOf(pod)), undefined)
    }
}

/**
 * A claim as the pages show it
 * @param claim
 * @param use
 * @param around
 */
export function claimView(claim: KubeObject, use: ClaimUse, around: Surroundings): ClaimView {
    const judgement: Judgement = judgeClaim(claim, use, around)
    const node: string | undefined = claim.metadata.annotations?.[SELECTED_NODE]
    const view: ClaimView = {
        name: claim.metadata.name,
        mark: judgement.mark,
        size: claim.status?.capacity?.storage ?? claim.spec?.resources?.requests?.storage ?? '',
        usedBy: use.names
    }
    if (judgement.reason) view.reason = judgement.reason
    if (claim.spec?.storageClassName) view.storageClass = claim.spec.storageClassName
    if (node) view.node = node
    return view
}
