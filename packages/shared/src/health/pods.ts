import {conditionOf, createdOf, MINUTE, quantityOf, timeOf, type Condition} from './kube.js'
import {because, type Judgement} from './reasons.js'
import type {Reason} from '../index.js'
import {seenAt, type Surroundings} from './surroundings.js'
import type {KubeObject, Mark, PodView} from './types.js'

/**
 * How long a pod may wait for a node, and run without being ready, before it is worth a look
 */
export const PATIENCE: number = MINUTE

/**
 * How long the volumes and the images may take. A large image over a home line takes minutes, and a page that cries wolf at
 * each deployment is not read at night
 */
const PULL_PATIENCE: number = 5 * MINUTE

/**
 * For how long it is told that a container ended. One that runs this long is not held back any more by Kubernetes when it ends
 * again
 */
const RESTART_MEMORY: number = 10 * MINUTE

/**
 * How a container ends that Kubernetes ends: well, or by one of two signals. One that fails by itself says another number
 */
const ENDED_FROM_OUTSIDE: ReadonlySet<number> = new Set([0, 137, 143])

/**
 * Kubernetes puts it into each new namespace by itself, a moment after it was made
 */
const COMES_BY_ITSELF: string = 'kube-root-ca.crt'

/**
 * The share of its memory limit a container may use
 */
const MEMORY_SHARE: number = 0.9

const IMAGE_TROUBLE: ReadonlySet<string> = new Set([
    'ErrImagePull', 'ImagePullBackOff', 'ErrImageNeverPull', 'RegistryUnavailable', 'ImageInspectError', 'SignatureValidationFailed'
])

const IMAGE_CAUSES: [string, RegExp][] = [
    ['rateLimited', /toomanyrequests|too many requests|rate limit/i],
    ['certificate', /x509|certificate/i],
    ['platform', /no match for platform|no matching manifest/i],
    ['unreachable', /no such host|time-?out|timed out|refused: connect|connection refused|connection reset|dial tcp|unreachable|unexpected EOF/i],
    //A registry says the same for an image that does not exist and for one that is not for everybody
    ['denied', /denied|unauthorized|forbidden|authorization failed|authentication required/i],
    ['notFound', /not found|manifest unknown/i]
]

const SCHEDULING_CAUSES: [string, RegExp][] = [
    ['cpu', /insufficient cpu/i],
    ['memory', /insufficient memory/i],
    ['pods', /too many pods/i],
    ['ports', /free ports/i],
    ['volume', /volume node affinity|persistentvolume|available volume zone|max volume count/i],
    ['cordoned', /were unschedulable|taint \{node\.kubernetes\.io\/unschedulable/i],
    ['taint', /taint/i],
    ['selector', /node affinity|node selector|affinity|topology spread/i]
]

interface ContainerState {
    waiting?: { reason?: string, message?: string }
    running?: { startedAt?: string }
    terminated?: { exitCode: number, signal?: number, reason?: string, message?: string, startedAt?: string, finishedAt?: string }
}

interface ContainerStatus {
    name: string
    image?: string
    ready: boolean
    started?: boolean
    restartCount: number
    state?: ContainerState
    lastState?: ContainerState
}

interface Container {
    name: string
    image: string
    restartPolicy?: string
    startupProbe?: object
    readinessProbe?: object
    resources?: { limits?: Record<string, string> }
}

/**
 * A container of a pod as it is, and as it should be
 */
interface Inside {
    status: ContainerStatus
    container: Container | undefined
}

/**
 * How a container ended
 */
interface End extends Inside {
    at: string
    last: NonNullable<ContainerState['terminated']>
}

/**
 * Why an image was not pulled, as one word
 * @param text what the kubelet says
 */
export function imageCauseOf(text: string): string {
    return IMAGE_CAUSES.find(([, pattern]: [string, RegExp]): boolean => pattern.test(text))?.[0] ?? 'other'
}

/**
 * Find in a message of the kubelet which ConfigMap, Secret or claim is missing, or which key in it
 * @param text
 */
export function missingIn(text: string): { kind: string, name: string, key?: string } | undefined {
    const [, what, name] = text.match(/(configmap|secret|persistentvolumeclaim)s? "([^"]+)" not found/i) ?? []
    if (what && name) {
        const kind: string = {configmap: 'ConfigMap', secret: 'Secret'}[what.toLowerCase()] ?? 'PersistentVolumeClaim'
        return {kind: kind, name: name.split('/').pop()!}
    }
    const [, key, kind, path] = text.match(/couldn't find key (\S+) in (ConfigMap|Secret) (\S+)/i) ?? []
    if (key && kind && path) return {kind: /secret/i.test(kind) ? 'Secret' : 'ConfigMap', name: path.split('/').pop()!, key: key}
    const [, type, lacking] = text.match(/references non-existent (secret|config) key: (\S+)/i) ?? []
    if (type && lacking) return {kind: /secret/i.test(type) ? 'Secret' : 'ConfigMap', name: '', key: lacking}
    return undefined
}

/**
 * Why the scheduler finds no node, from its message: "0/3 nodes are available: 1 node(s) had ..., 2 Insufficient memory."
 * @param text
 */
function schedulingCauseOf(text: string): { cause: string, nodes?: number } {
    const nodes: string | undefined = text.match(/\d+\/(\d+) nodes are available/)?.[1]
    let cause: string = 'other'
    let most: number = -1
    //What follows "preemption:" counts the same nodes again
    for (const part of text.split('preemption:')[0].split(/[:,] (?=\d)/)) {
        const count: number = Number(part.match(/^(\d+) /)?.[1] ?? 0)
        const found: string | undefined = SCHEDULING_CAUSES.find(([, pattern]: [string, RegExp]): boolean => pattern.test(part))?.[0]
        if (found && count > most) [cause, most] = [found, count]
    }
    return nodes ? {cause: cause, nodes: Number(nodes)} : {cause: cause}
}

/**
 * The reason for a pod that finds no node, from the message of the scheduler
 * @param message
 */
export function schedulingReasonOf(message: string): Reason {
    const missing: { kind: string, name: string } | undefined = missingIn(message)
    if (missing) return because('configMissing', missing, message)
    if (/unbound immediate PersistentVolumeClaims|binding volumes/i.test(message)) return because('claimNotBound', {}, message)
    return because('unschedulable', schedulingCauseOf(message), message)
}

/**
 * The reason for a volume that cannot be mounted, from the message of the kubelet
 * @param message
 */
export function mountReasonOf(message: string): Reason {
    const missing: { kind: string, name: string, key?: string } | undefined = missingIn(message)
    return missing ? because('configMissing', missing, message) : because('mountFailed', {volume: message.match(/for volume "([^"]+)"/)?.[1]}, message)
}

/**
 * The container a warning is about, as far as it says
 * @param warning
 */
export function containerIn(warning: KubeObject): string | undefined {
    return warning.involvedObject?.fieldPath?.match(/^spec\.\w*[cC]ontainers\{(.+)}$/)?.[1]
}

/**
 * The ConfigMap or Secret in which a key is missing that a volume asks for: the message does not tell it
 */
function holderOf(pod: KubeObject, kind: string, key: string): string {
    type Source = { name?: string, secretName?: string, items?: { key: string }[] }
    type Sources = { configMap?: Source, secret?: Source }
    const holder: Source | undefined = (pod.spec?.volumes ?? [])
        .flatMap((volume: Sources & { projected?: { sources?: Sources[] } }): Sources[] => [volume, ...volume.projected?.sources ?? []])
        .map(({configMap, secret}: Sources): Source | undefined => kind === 'Secret' ? secret : configMap)
        .find((source: Source | undefined): boolean => !!source?.items?.some((item: { key: string }): boolean => item.key === key))
    return holder?.secretName ?? holder?.name ?? ''
}

/**
 * Whether a container that has ended does so again and again. Kubernetes says CrashLoopBackOff only a moment later
 */
function endsAgain({restartCount}: ContainerStatus, {startedAt, finishedAt}: NonNullable<ContainerState['terminated']>): boolean {
    return restartCount > 0 && !(timeOf(finishedAt) - timeOf(startedAt) >= RESTART_MEMORY)
}

/**
 * The health check because of which Kubernetes ended a container. Of warnings that come again and again it keeps only one
 * every few minutes: the times need not agree
 */
function probeBehind(pod: KubeObject, {name}: ContainerStatus, last: ContainerState['terminated'], around: Surroundings): KubeObject | undefined {
    if (!last || !ENDED_FROM_OUTSIDE.has(last.exitCode)) return undefined
    return around.warningsOf('Pod', pod.metadata.namespace, pod.metadata.name).find((warning: KubeObject): boolean => warning.reason === 'Unhealthy'
        && /^(liveness|startup) probe/i.test(warning.message ?? '')
        && (containerIn(warning) ?? name) === name
        && Math.abs(timeOf(last.finishedAt) - timeOf(seenAt(warning))) < RESTART_MEMORY)
}

/**
 * Which health check a warning is about
 * @param message
 */
export function probeIn(message: string | undefined): string | undefined {
    return message?.match(/^(readiness|liveness|startup) probe/i)?.[1].toLowerCase()
}

/**
 * Judge a container that waits for something that will not come by itself. Nothing when it does not
 */
function judgeWaiting(pod: KubeObject, {status, container}: Inside, init: boolean, around: Surroundings): Judgement | undefined {
    const waiting: { reason?: string, message?: string } | undefined = status.state?.waiting
    if (!waiting?.reason) return undefined
    const image: string = container?.image ?? status.image ?? ''
    const failed = (reason: Judgement['reason'], since?: string): Judgement => ({mark: 'failed', reason: reason, since: since ?? sinceScheduled(pod)})
    if (IMAGE_TROUBLE.has(waiting.reason)) {
        //Older versions only say "Back-off pulling image", and leave the cause to the events
        const texts: string[] = [waiting.message ?? '', ...warningsFor(pod, 'Failed', around)]
        const text: string = texts.find((some: string): boolean => imageCauseOf(some) !== 'other') ?? texts[0]
        const cause: string = waiting.reason === 'ErrImageNeverPull' ? 'notPresent' : imageCauseOf(text)
        return failed(because('imagePullFailed', {image: image, container: status.name, cause: cause}, text))
    }
    switch (waiting.reason) {
        case 'InvalidImageName':
            return failed(because('imageNameInvalid', {image: image, container: status.name}, waiting.message))
        case 'CreateContainerConfigError': {
            const missing: { kind: string, name: string, key?: string } | undefined = missingIn(waiting.message ?? '')
            return failed(missing
                ? because('configMissing', {...missing, container: status.name}, waiting.message)
                : because('containerNotCreated', {container: status.name}, waiting.message))
        }
        case 'CreateContainerError':
            return failed(because('containerNotCreated', {container: status.name}, waiting.message))
        case 'RunContainerError':
            return failed(because('containerNotStarted', {container: status.name}, waiting.message))
        case 'CrashLoopBackOff': {
            const last: ContainerState['terminated'] = status.lastState?.terminated
            //How long it has been so is not known: its first end is not kept
            return {mark: 'failed', reason: endedReason(pod, {status: status, container: container}, last, init, 'crashLoop', around), since: last?.finishedAt}
        }
    }
    return undefined
}

/**
 * The reason for a container that ended
 */
function endedReason(pod: KubeObject, {status, container}: Inside, last: ContainerState['terminated'], init: boolean, otherwise: 'crashLoop' | 'restarted', around: Surroundings): Reason {
    const raw: string | undefined = last?.message || undefined
    const name: string = status.name
    const restarts: number = restartsOf(pod)
    if (last?.reason === 'OOMKilled') {
        const limit: string | undefined = container?.resources?.limits?.memory
        return because('outOfMemory', {container: name, limit: limit, restarts: Math.max(restarts, status.restartCount), at: last.finishedAt}, raw)
    }
    if (last?.reason === 'StartError') return because('containerNotStarted', {container: name}, raw)
    if (init) return because('initFailed', {container: name, exitCode: last?.exitCode ?? 1, restarts: status.restartCount, at: last?.finishedAt}, raw)
    const check: KubeObject | undefined = probeBehind(pod, status, last, around)
    if (check) return because('probeFailing', {container: name, probe: probeIn(check.message), restarts: restarts}, check.message)
    return because(otherwise, {container: name, exitCode: last?.exitCode, restarts: restarts, at: last?.finishedAt}, raw)
}

/**
 * What is told of a container that ended and is well again: how often, or that it was the memory. Not the health check, which passes
 * now
 */
function pastReason(pod: KubeObject, {status, container, last}: End): Reason {
    return last?.reason === 'OOMKilled'
        ? because('outOfMemory', {container: status.name, limit: container?.resources?.limits?.memory, restarts: restartsOf(pod), at: last.finishedAt}, last.message || undefined)
        : because('restarted', {container: status.name, exitCode: last?.exitCode, restarts: restartsOf(pod), at: last?.finishedAt}, last?.message || undefined)
}

/**
 * The messages of the warnings with a reason about a pod, the newest first
 */
function warningsFor(pod: KubeObject, reason: string, around: Surroundings): string[] {
    return around.warningsOf('Pod', pod.metadata.namespace, pod.metadata.name)
        .filter((warning: KubeObject): boolean => warning.reason === reason)
        .map((warning: KubeObject): string => warning.message ?? '')
}

/**
 * When the pod was given its node. Until then, when it was made
 */
function sinceScheduled(pod: KubeObject): string | undefined {
    return conditionOf(pod, 'PodScheduled')?.lastTransitionTime ?? pod.status?.startTime ?? createdOf(pod)
}

function specsOf(pod: KubeObject): { init: Container[], main: Container[] } {
    return {init: pod.spec?.initContainers ?? [], main: pod.spec?.containers ?? []}
}

/**
 * The containers that run as long as the pod does: the init containers that are started and stay (sidecars), and the others
 */
function lastingOf(pod: KubeObject): Inside[] {
    const {init, main} = specsOf(pod)
    const statuses: ContainerStatus[] = pod.status?.containerStatuses ?? []
    const find = (some: Container[], name: string): Container | undefined => some.find((container: Container): boolean => container.name === name)
    const sidecars: ContainerStatus[] = (pod.status?.initContainerStatuses ?? [])
        .filter((status: ContainerStatus): boolean => find(init, status.name)?.restartPolicy === 'Always')
    return [...statuses, ...sidecars].map((status: ContainerStatus): Inside => ({
        status: status,
        container: find(main, status.name) ?? find(init, status.name)
    }))
}

/**
 * How many of the lasting containers are ready, as kubectl counts them. Those that were not created yet count as well
 */
function readyOf(pod: KubeObject): PodView['containers'] {
    const {init, main} = specsOf(pod)
    return {
        ready: lastingOf(pod).filter(({status}: Inside): boolean => !!status.ready && !!status.state?.running).length,
        total: main.length + init.filter(({restartPolicy}: Container): boolean => restartPolicy === 'Always').length
    }
}

/**
 * How often the containers of a pod were started again, altogether
 * @param pod
 */
export function restartsOf(pod: KubeObject): number {
    return lastingOf(pod).reduce((sum: number, {status}: Inside): number => sum + (status.restartCount ?? 0), 0)
}

/**
 * When a container of the pod last ended, unless it ended as it should
 */
function lastEnd(pod: KubeObject): End | undefined {
    const forever: boolean = (pod.spec?.restartPolicy ?? 'Always') === 'Always'
    let latest: End | undefined
    for (const {status, container} of lastingOf(pod)) {
        const ended: ContainerState['terminated'] = status.state?.terminated
        const last: ContainerState['terminated'] = ended && (ended.exitCode !== 0 || forever) ? ended : status.lastState?.terminated
        if (!last?.finishedAt || (latest && timeOf(last.finishedAt) <= timeOf(latest.at))) continue
        latest = {at: last.finishedAt, status: status, container: container, last: last}
    }
    return latest
}

/**
 * Whether a container ended together with everything around it, because its node was started again: all pods get a new sandbox
 * then. A container that ends by itself is started again in the sandbox it had
 */
function endedWithItsNode(pod: KubeObject, {at}: End): boolean {
    const sandbox: Condition | undefined = conditionOf(pod, 'PodReadyToStartContainers')
    return sandbox?.status === 'True' && timeOf(at) < timeOf(sandbox.lastTransitionTime)
}

/**
 * Whether a pod has ended, well or not, and is only left to be looked at
 * @param pod
 */
export function hasEnded(pod: KubeObject): boolean {
    return pod.status?.phase === 'Succeeded' || pod.status?.phase === 'Failed'
}

function judgeEnded(pod: KubeObject): Judgement {
    if (pod.status.phase === 'Succeeded') return {mark: 'ok', reason: because('completed')}
    const statuses: ContainerStatus[] = [...pod.status.initContainerStatuses ?? [], ...pod.status.containerStatuses ?? []]
    const last: ContainerState['terminated'] = statuses.map((status: ContainerStatus): ContainerState['terminated'] => status.state?.terminated)
        .find((ended: ContainerState['terminated']): boolean => !!ended && ended.exitCode !== 0)
    const raw: string | undefined = pod.status.message ?? last?.message
    return {
        mark: 'failed',
        reason: pod.status.reason === 'Evicted' ? because('evicted', {}, raw) : because('podFailed', {exitCode: last?.exitCode}, raw),
        since: last?.finishedAt ?? conditionOf(pod, 'DisruptionTarget')?.lastTransitionTime ?? pod.status.startTime
    }
}

function judgeUnscheduled(pod: KubeObject, around: Surroundings): Judgement {
    const scheduled: Condition | undefined = conditionOf(pod, 'PodScheduled')
    const since: string | undefined = scheduled?.lastTransitionTime ?? createdOf(pod)
    const message: string = scheduled?.message ?? ''
    if (around.now - timeOf(since) < PATIENCE) return {mark: 'progress', reason: because('scheduling', {}, message), since: since}
    if (scheduled?.reason !== 'Unschedulable') return {mark: 'warning', reason: because('scheduling', {}, message), since: since}
    return {mark: 'failed', reason: schedulingReasonOf(message), since: since}
}

/**
 * Judge a pod that has its node, while not all of its containers have been started
 */
function judgePreparing(pod: KubeObject, around: Surroundings): Judgement {
    const since: string | undefined = sinceScheduled(pod)
    const late: Mark = around.now - timeOf(since) < PULL_PATIENCE ? 'progress' : 'warning'
    const {init, main} = specsOf(pod)
    const initStatuses: ContainerStatus[] = pod.status?.initContainerStatuses ?? []
    const running: number = initStatuses.findIndex((status: ContainerStatus): boolean =>
        !!status.state?.running && init.find((container: Container): boolean => container.name === status.name)?.restartPolicy !== 'Always')
    if (running >= 0) {
        return {mark: late, reason: because('initializing', {container: initStatuses[running].name, step: running + 1, steps: init.length}), since: since}
    }
    //The sandbox is made after the volumes are there: from then on it is the image
    if (conditionOf(pod, 'PodReadyToStartContainers')?.status === 'True') {
        const next: ContainerStatus | undefined = [...initStatuses, ...pod.status?.containerStatuses ?? []]
            .find((status: ContainerStatus): boolean => !!status.state?.waiting)
        const container: Container | undefined = [...init, ...main].find((some: Container): boolean => some.name === next?.name)
        return {mark: late, reason: because('pulling', {image: container?.image ?? next?.image, container: next?.name}), since: since}
    }
    const mount: KubeObject | undefined = around.warningsOf('Pod', pod.metadata.namespace, pod.metadata.name)
        .find((warning: KubeObject): boolean => warning.reason === 'FailedMount' || warning.reason === 'FailedAttachVolume')
    if (mount) {
        const reason: Reason = mountReasonOf(mount.message ?? '')
        const {kind, name, key} = reason.params ?? {}
        if (key && !name) reason.params!.name = holderOf(pod, String(kind), String(key))
        //Seen at many a start, as when a volume still hangs on another node: only worth a look when it lasts
        const mark: Mark = reason.code === 'configMissing' && name !== COMES_BY_ITSELF ? 'failed' : around.now - timeOf(since) < PATIENCE ? 'progress' : 'warning'
        return {mark: mark, reason: reason, since: since}
    }
    return {mark: late, reason: because('preparing', {}, warningsFor(pod, 'FailedCreatePodSandBox', around)[0]), since: since}
}

/**
 * Judge a pod whose containers were all started, but which is not ready
 */
function judgeNotReady(pod: KubeObject, around: Surroundings): Judgement {
    const since: string | undefined = conditionOf(pod, 'Ready')?.lastTransitionTime ?? pod.status?.startTime ?? createdOf(pod)
    const behind: Inside | undefined = lastingOf(pod).find(({status}: Inside): boolean => !status.ready)
    if (behind?.status.started === false && behind.container?.startupProbe) return {mark: 'progress', reason: because('starting'), since: since}
    const patient: boolean = around.now - timeOf(since) < PATIENCE
    const started: number = timeOf(behind?.status.state?.running?.startedAt)
    if (patient && !(timeOf(since) - started > PATIENCE)) return {mark: 'progress', reason: because('starting'), since: since}
    const message: string | undefined = warningsFor(pod, 'Unhealthy', around)[0]
    return {mark: patient ? 'progress' : 'warning', reason: because('probeFailing', {container: behind?.status.name, probe: probeIn(message)}, message), since: since}
}

function judgeMemory(pod: KubeObject, around: Surroundings): Judgement | undefined {
    const sample: KubeObject | undefined = around.metricsOf(pod.metadata.namespace, pod.metadata.name)
    if (!sample) return undefined
    let worst: { name: string, share: number, limit: string } | undefined
    for (const {name, resources} of specsOf(pod).main) {
        const limit: string | undefined = resources?.limits?.memory
        const usage: { memory?: string } | undefined = sample.containers?.find((container: { name: string }): boolean => container.name === name)?.usage
        const share: number = (quantityOf(usage?.memory) ?? 0) / (quantityOf(limit) ?? Infinity)
        if (limit && share >= MEMORY_SHARE && share > (worst?.share ?? 0)) worst = {name: name, share: share, limit: limit}
    }
    return worst && {mark: 'warning', reason: because('memoryNearLimit', {container: worst.name, percent: Math.floor(worst.share * 100), limit: worst.limit})}
}

/**
 * Judge a pod. The first that is true is told:
 *  it has ended; its node is gone, whatever else it says; it is ending; it waits for a node; a container cannot run; it is
 *  being prepared; it is ready: it needs too much memory, or it is all right, also when a container ended a short while ago; a
 *  container ended a short while ago; it is not ready
 * @param pod
 * @param around
 */
export function judgePod(pod: KubeObject, around: Surroundings): Judgement {
    if (hasEnded(pod)) return judgeEnded(pod)
    const lost: Judgement | undefined = around.lost.get(pod.spec?.nodeName ?? '')
    //What such a pod says of itself is from before: it still looks well
    if (lost) return {mark: 'unknown', reason: lost.reason, since: lost.since}
    if (pod.metadata.deletionTimestamp) {
        //This is the time it should be gone by: the time it is given to end is already in it
        const late: boolean = around.now - timeOf(pod.metadata.deletionTimestamp) >= PATIENCE
        return late
            ? {mark: 'warning', reason: because('cannotEnd', {node: pod.spec?.nodeName}), since: pod.metadata.deletionTimestamp}
            : {mark: 'progress', reason: because('terminating')}
    }
    if (!pod.spec?.nodeName) return judgeUnscheduled(pod, around)
    const {init, main} = specsOf(pod)
    const initStatuses: ContainerStatus[] = pod.status?.initContainerStatuses ?? []
    const statuses: ContainerStatus[] = pod.status?.containerStatuses ?? []
    for (const status of initStatuses) {
        const container: Container | undefined = init.find((some: Container): boolean => some.name === status.name)
        const found: Judgement | undefined = judgeWaiting(pod, {status: status, container: container}, container?.restartPolicy !== 'Always', around)
        if (found) return found
        //Between two tries. Once one succeeds, the failures before it are of no interest any more
        const ended: ContainerState['terminated'] = status.state?.terminated
        if (ended && ended.exitCode !== 0 && container?.restartPolicy !== 'Always') {
            return {mark: endsAgain(status, ended) ? 'failed' : 'warning', reason: endedReason(pod, {status: status, container: container}, ended, true, 'restarted', around), since: ended.finishedAt}
        }
    }
    for (const status of statuses) {
        const container: Container | undefined = main.find((some: Container): boolean => some.name === status.name)
        const found: Judgement | undefined = judgeWaiting(pod, {status: status, container: container}, false, around)
        if (found) return found
    }
    if (statuses.length < main.length || statuses.some((status: ContainerStatus): boolean => !!status.state?.waiting)) return judgePreparing(pod, around)
    const ready: boolean = conditionOf(pod, 'Ready')?.status === 'True'
    const latest: End | undefined = lastEnd(pod)
    const end: End | undefined = latest && around.now - timeOf(latest.at) < RESTART_MEMORY && !endedWithItsNode(pod, latest) ? latest : undefined
    //What is well again needs nobody, whatever it ended of (the user's decision, 2026-12-20). It is told, and no more
    if (ready && !end?.status.state?.terminated) return judgeMemory(pod, around) ?? {mark: 'ok', ...end ? {reason: pastReason(pod, end)} : {}}
    if (end) {
        const again: boolean = !!end.status.state?.terminated && endsAgain(end.status, end.last)
        return {mark: again ? 'failed' : 'warning', reason: endedReason(pod, end, end.last, false, again ? 'crashLoop' : 'restarted', around), since: end.at}
    }
    return judgeNotReady(pod, around)
}

/**
 * A pod as the pages show it
 * @param pod
 * @param around
 * @param judgement when it is known already
 */
export function podView(pod: KubeObject, around: Surroundings, judgement: Judgement = judgePod(pod, around)): PodView {
    const view: PodView = {
        name: pod.metadata.name,
        mark: judgement.mark,
        ready: conditionOf(pod, 'Ready')?.status === 'True' && judgement.mark !== 'unknown' && !pod.metadata.deletionTimestamp,
        containers: readyOf(pod),
        restarts: restartsOf(pod),
        created: createdOf(pod) ?? ''
    }
    const ended: string | undefined = lastEnd(pod)?.at
    if (pod.metadata.uid) view.uid = pod.metadata.uid
    if (pod.metadata.labels && Object.keys(pod.metadata.labels).length) view.labels = pod.metadata.labels
    if (pod.spec?.nodeName) view.node = pod.spec.nodeName
    if (pod.status?.podIP) view.address = pod.status.podIP
    if (judgement.reason) view.reason = judgement.reason
    if (ended) view.lastRestart = ended
    if (judgement.since) view.since = judgement.since
    return view
}
