import {byName, timeOf, type Owner} from './kube.js'
import {containerIn, imageCauseOf, missingIn, mountReasonOf, probeIn, schedulingReasonOf} from './pods.js'
import {because} from './reasons.js'
import type {Reason} from '../index.js'
import {seenAt} from './surroundings.js'
import type {KubeObject, WarningView} from './types.js'
import {refusalOf} from './workloads.js'

/**
 * What the scheduler says of a pod that is being deleted before it got a node: nothing is wrong with that
 */
const OF_DELETED: RegExp = /^skip schedule deleting pod|is being deleted, cannot be assigned/

/**
 * Whether a warning says nothing: what it is about is going anyway
 */
export const isMoot = ({message}: KubeObject): boolean => OF_DELETED.test(message ?? '')

/**
 * What a warning of Kubernetes says, with the same codes as the judgements where it is the same thing
 * @param warning an event of core/v1
 */
export function reasonOfWarning(warning: KubeObject): Reason {
    const message: string = warning.message ?? ''
    const image: string | undefined = message.match(/image "([^"]+)"/)?.[1]
    const container: string | undefined = containerIn(warning)
    switch (warning.reason) {
        case 'Failed':
        case 'BackOff': {
            if (image) return because('imagePullFailed', {image: image, cause: imageCauseOf(message)}, message)
            const missing: { kind: string, name: string, key?: string } | undefined = missingIn(message)
            if (missing) return because('configMissing', missing, message)
            if (warning.reason === 'BackOff') return because('crashLoop', {container: message.match(/container (\S+) in pod/)?.[1]}, message)
            //The state of the container, and nothing else. Another warning tells why
            const state: string | undefined = message.match(/^Error: (ErrImagePull|ImagePullBackOff|ErrImageNeverPull|InvalidImageName)$/)?.[1]
            if (state === 'InvalidImageName') return because('imageNameInvalid', {container: container}, message)
            if (state) return because('imagePullFailed', {container: container, cause: state === 'ErrImageNeverPull' ? 'notPresent' : 'other'}, message)
            if (/failed to create containerd task|failed to start container/.test(message)) return because('containerNotStarted', {container: container}, message)
            break
        }
        case 'ErrImageNeverPull':
            return because('imagePullFailed', {image: image, container: container, cause: 'notPresent'}, message)
        case 'InspectFailed': {
            const name: string | undefined = message.match(/couldn't parse image name "([^"]+)"/)?.[1]
            if (name) return because('imageNameInvalid', {image: name, container: container}, message)
            break
        }
        case 'FailedScheduling':
            return schedulingReasonOf(message)
        case 'Unhealthy':
            return because('probeFailing', {container: container, probe: probeIn(message)}, message)
        case 'FailedMount':
        case 'FailedAttachVolume':
            return mountReasonOf(message)
        case 'FailedCreatePodSandBox':
            return because('sandboxFailed', {}, message)
        case 'ProvisioningFailed':
            return because('provisioningFailed', {}, message)
        case 'FailedCreate': {
            const {code, params} = refusalOf(message)
            return because(code, params, message)
        }
        case 'Evicted':
            return because('evicted', {}, message)
        case 'BackoffLimitExceeded':
            return because('jobFailed', {cause: 'tries'}, message)
        case 'DeadlineExceeded':
            return because('jobFailed', {cause: 'deadline'}, message)
        //Kubernetes writes it on the pods of the node as well, and their name is not that of the node
        case 'NodeNotReady':
            if (warning.involvedObject?.kind === 'Node') return because('nodeLost', {node: warning.involvedObject.name}, message)
    }
    return because('event', {reason: warning.reason ?? ''}, message)
}

/**
 * Whether a reason says more than another with the same code: why, or of which image
 */
function tellsMore({params}: Reason, than: Reason): boolean {
    return (than.params?.cause === 'other' && params?.cause !== 'other') || (than.params?.image === undefined && params?.image !== undefined)
}

/**
 * The warnings of a namespace, put together where they say the same of the same thing, the newest first. Kubernetes keeps
 * them for about an hour
 * @param warnings
 * @param workloadFor the workload a pod, a ReplicaSet or a run belongs to, when it is known
 */
export function warningViews(warnings: readonly KubeObject[], workloadFor: (kind: string, name: string) => Owner | undefined): WarningView[] {
    const views: Map<string, WarningView> = new Map()
    const sorted: KubeObject[] = warnings.filter((warning: KubeObject): boolean => (!warning.type || warning.type === 'Warning') && !isMoot(warning))
        .sort((a: KubeObject, b: KubeObject): number => ((timeOf(seenAt(b)) || 0) - (timeOf(seenAt(a)) || 0)) || byName(a.metadata.name, b.metadata.name))
    for (const warning of sorted) {
        const about: Owner = warning.involvedObject ?? {kind: '', name: ''}
        const object: Owner = workloadFor(about.kind, about.name) ?? {kind: about.kind, name: about.name}
        const reason: Reason = reasonOfWarning(warning)
        const at: string = seenAt(warning) ?? ''
        const count: number = warning.series?.count ?? warning.count ?? 1
        const key: string = `${object.kind}/${object.name}/${reason.code}/${reason.code === 'event' ? warning.reason : ''}`
        const known: WarningView | undefined = views.get(key)
        if (!known) {
            views.set(key, {at: at, object: object, reason: reason, count: count})
            continue
        }
        known.count += count
        //The newest tells, unless it is one like "Error: ImagePullBackOff"
        if (tellsMore(reason, known.reason)) known.reason = reason
    }
    return [...views.values()]
}
