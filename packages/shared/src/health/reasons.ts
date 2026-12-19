import type {Reason} from '../index.js'
import type {Attention, Mark} from './types.js'

/**
 * What is found when something is judged
 */
export interface Judgement {
    mark: Mark
    reason?: Reason
    /**
     * Since when, when it is known
     */
    since?: string
}

/**
 * A code a Reason can have, for those who write the words for it
 */
export interface ReasonInfo {
    code: string
    /**
     * What it is said of. event: only in the list of warnings. An entry also has any reason of the workload behind it, when
     * nothing of that runs
     */
    of: readonly ('pod' | 'workload' | 'job' | 'claim' | 'entry' | 'service' | 'node' | 'event')[]
    /**
     * The marks it comes with. What is a warning of a pod has failed the workload when no other pod of it serves
     */
    marks: readonly Mark[]
    /**
     * The parameters, and what they hold. One with a ? may be missing. Said of a workload, every reason has ready and wanted
     * as well: how many of its pods are ready, and how many there should be
     */
    params: Readonly<Record<string, string>>
    /**
     * What it means
     */
    means: string
    /**
     * What helps, the most useful first. rollback is offered only where there is something to go back to
     */
    actions?: readonly Attention['actions'][number][]
}

/**
 * Every reason there is. When the pods of a workload are in trouble for several reasons, the one that stands first here is
 * the one that is told
 */
export const REASONS = [
    //What keeps a pod from running: the cause
    {
        code: 'imagePullFailed', of: ['pod', 'workload', 'job', 'event'], marks: ['failed'],
        params: {
            'image?': 'the image, as written. Only some warnings do not tell it',
            'container?': 'its name',
            cause: 'notFound, denied, unreachable (the registry), certificate, rateLimited, platform (none for this architecture), '
                + 'notPresent (the image is never pulled, and not there), or other'
        },
        means: 'An image cannot be pulled',
        actions: ['rollback', 'events']
    },
    {
        code: 'imageNameInvalid', of: ['pod', 'workload', 'job', 'event'], marks: ['failed'],
        params: {'image?': 'the image, as written. Only some warnings do not tell it', 'container?': 'its name'},
        means: 'The name of an image is not a valid one',
        actions: ['rollback', 'events']
    },
    {
        code: 'configMissing', of: ['pod', 'workload', 'job', 'event'], marks: ['failed'],
        params: {
            kind: 'ConfigMap, Secret or PersistentVolumeClaim', name: 'its name; empty when Kubernetes does not tell it',
            'key?': 'the key that is missing in it', 'container?': 'the container that needs it'
        },
        means: 'A pod needs a ConfigMap, a Secret, a key in one of them, or a claim, and it does not exist',
        actions: ['events', 'rollback']
    },
    {
        code: 'outOfMemory', of: ['pod', 'workload', 'job'], marks: ['failed', 'warning', 'ok'],
        params: {
            container: 'its name', 'limit?': 'its memory limit, as written, when it has one',
            restarts: 'how often the containers of the pod were started again, altogether', at: 'when it was killed the last time'
        },
        means: 'A container was killed because it used more memory than it may. warning: it is started again. ok: it runs and is ready again',
        actions: ['logs', 'rollback']
    },
    {
        code: 'crashLoop', of: ['pod', 'workload', 'job', 'event'], marks: ['failed'],
        params: {
            'container?': 'its name', 'exitCode?': 'of the last time', 'restarts?': 'altogether', 'at?': 'when it ended the last time'
        },
        means: 'A container ends again and again after it was started',
        actions: ['logs', 'rollback']
    },
    {
        code: 'initFailed', of: ['pod', 'workload', 'job'], marks: ['failed', 'warning'],
        params: {container: 'its name', exitCode: 'of the last time', restarts: 'of this container', 'at?': 'when it ended the last time'},
        means: 'A container that prepares the pod fails, so the others are not started. warning: it is tried again at once',
        actions: ['logs', 'rollback']
    },
    {
        code: 'containerNotCreated', of: ['pod', 'workload', 'job'], marks: ['failed'],
        params: {container: 'its name'},
        means: 'A container cannot be created. Why is in the original text',
        actions: ['events', 'rollback']
    },
    {
        code: 'containerNotStarted', of: ['pod', 'workload', 'job', 'event'], marks: ['failed', 'warning'],
        params: {'container?': 'its name'},
        means: 'A container cannot be started, for example because its command does not exist. Why is in the original text',
        actions: ['events', 'rollback']
    },
    {
        code: 'claimNotBound', of: ['pod', 'workload', 'job', 'event'], marks: ['failed'],
        params: {},
        means: 'A pod cannot be given a node because the volume of a claim it uses is not there',
        actions: ['storage', 'events']
    },
    {
        code: 'unschedulable', of: ['pod', 'workload', 'job', 'event'], marks: ['failed'],
        params: {
            cause: 'what most of the nodes lack: cpu, memory, pods (the node has as many as it may), ports (taken), selector (or '
                + 'affinity), taint, cordoned, volume (it is on another node), or other',
            'nodes?': 'how many nodes were looked at'
        },
        means: 'No node takes the pod',
        actions: ['events', 'node']
    },
    {
        code: 'mountFailed', of: ['pod', 'workload', 'job', 'event'], marks: ['progress', 'warning', 'failed'],
        params: {'volume?': 'its name in the pod'},
        means: 'A volume cannot be made ready for the pod. It is tried again',
        actions: ['events', 'storage']
    },
    {
        code: 'sandboxFailed', of: ['event'], marks: ['warning'],
        params: {},
        means: 'The surroundings of a pod, its network most of all, could not be made. It is tried again: just after a node came up '
            + 'this is usual',
        actions: ['events', 'node']
    },
    {
        code: 'probeFailing', of: ['pod', 'workload', 'job', 'event'], marks: ['progress', 'warning', 'failed'],
        params: {
            'container?': 'its name', 'probe?': 'readiness, liveness or startup, when it is known',
            'restarts?': 'altogether, of a container that Kubernetes has ended because of it'
        },
        means: 'The health check of a container does not pass. readiness: it runs, and gets no requests. liveness, startup: '
            + 'Kubernetes ends it and starts it again',
        actions: ['logs', 'rollback']
    },
    {
        code: 'cannotEnd', of: ['pod', 'workload', 'job'], marks: ['warning', 'failed'],
        params: {'node?': 'where it is'},
        means: 'A pod should have ended, and is still there more than a minute after the time it was given',
        actions: ['events', 'node']
    },
    {
        code: 'restarted', of: ['pod', 'workload', 'job'], marks: ['warning', 'failed', 'ok'],
        params: {
            container: 'its name', 'exitCode?': 'of the last time', restarts: 'of all containers of the pod, altogether',
            at: 'when it ended the last time'
        },
        means: 'A container ended in the last 10 minutes and was started again. Kubernetes keeps only the total and the last time. ok: it runs and is ready again',
        actions: ['logs', 'rollback']
    },
    {
        code: 'memoryNearLimit', of: ['pod', 'workload', 'job'], marks: ['warning'],
        params: {container: 'its name', percent: 'of the limit, 90 or more', limit: 'the limit, as written'},
        means: 'A container uses nearly all the memory it may, and will be killed when it wants more',
        actions: ['logs', 'restart']
    },

    //What the controllers say of a workload
    {
        code: 'quotaReached', of: ['workload', 'job', 'event'], marks: ['failed'],
        params: {quota: 'the name of the ResourceQuota', 'resource?': 'what there is not enough of, such as limits.memory'},
        means: 'Pods are refused because the namespace may not use more',
        actions: ['events']
    },
    {
        code: 'podsForbidden', of: ['workload', 'job', 'event'], marks: ['failed'],
        params: {what: 'what they ask for, in the words of Kubernetes, with commas between'},
        means: 'Pods are refused because they ask for more of their node than the namespace allows (its Pod Security level)',
        actions: ['events', 'rollback']
    },
    {
        code: 'podsRefused', of: ['workload', 'job', 'event'], marks: ['failed'],
        params: {},
        means: 'Pods are refused for another reason, such as a missing service account. It is in the original text',
        actions: ['events', 'rollback']
    },
    {
        code: 'rolloutStuck', of: ['workload'], marks: ['failed'],
        params: {updated: 'how many pods have the new version'},
        means: 'A rollout made no progress for longer than it may, and its pods do not tell why',
        actions: ['rollback', 'events']
    },
    {
        code: 'noneRunning', of: ['workload'], marks: ['failed'],
        params: {},
        means: 'Not one pod serves, and the reason is not known (yet)',
        actions: ['logs', 'events']
    },
    {
        code: 'partlyRunning', of: ['workload'], marks: ['warning'],
        params: {},
        means: 'Fewer pods serve than there should, and the reason is not known (yet)',
        actions: ['events']
    },
    {
        code: 'noStatus', of: ['workload'], marks: ['unknown'],
        params: {},
        means: 'Kubernetes has not looked at it for more than a minute after it was made, so nobody can tell how it is',
        actions: ['events']
    },

    //Jobs
    {
        code: 'jobFailed', of: ['job', 'event'], marks: ['failed'],
        params: {'failed?': 'how many of its pods failed', cause: 'tries (too many), deadline (it took too long), or other'},
        means: 'The job was given up',
        actions: ['logs', 'events']
    },
    {
        code: 'lastRunFailed', of: ['job'], marks: ['failed'],
        params: {at: 'when that run was due'},
        means: 'The last run of a CronJob did not succeed. The next one that does clears it',
        actions: ['logs', 'events']
    },
    {
        code: 'retrying', of: ['job'], marks: ['warning'],
        params: {failed: 'how many tries failed: the one that runs is the next'},
        means: 'A pod of the job failed, and the next one tries again',
        actions: ['logs']
    },

    //Nodes
    {
        code: 'nodeLost', of: ['node', 'pod', 'workload', 'job', 'event'], marks: ['failed', 'warning', 'unknown'],
        params: {node: 'its name'},
        means: 'A node does not answer. Of a pod: nobody can tell how it is. Of a workload: a pod of it is there',
        actions: ['node']
    },
    {
        code: 'nodeNotReady', of: ['node', 'pod', 'workload', 'job'], marks: ['failed', 'warning', 'unknown'],
        params: {node: 'its name'},
        means: 'A node answers, and says that it cannot run pods',
        actions: ['node']
    },
    {
        code: 'nodePressure', of: ['node'], marks: ['warning'],
        params: {node: 'its name', resource: 'memory, disk or processes'},
        means: 'A node runs short of something, and will end pods to get it back',
        actions: ['node']
    },

    //Claims and entries
    {
        code: 'claimLost', of: ['claim'], marks: ['failed'],
        params: {},
        means: 'The volume of the claim is gone, and the data with it',
        actions: ['storage']
    },
    {
        code: 'provisioningFailed', of: ['claim', 'event'], marks: ['failed'],
        params: {},
        means: 'The volume of a claim cannot be made. Why is in the original text',
        actions: ['storage', 'events']
    },
    {
        code: 'claimPending', of: ['claim'], marks: ['progress', 'warning'],
        params: {},
        means: 'The volume of the claim is being made. warning: for more than a minute',
        actions: ['storage', 'events']
    },
    {
        code: 'waitingForConsumer', of: ['claim'], marks: ['idle'],
        params: {},
        means: 'The volume will be made when the first pod uses the claim',
    },
    {
        code: 'serviceMissing', of: ['entry'], marks: ['failed'],
        params: {service: 'its name'},
        means: 'An Ingress or a route leads to a Service that does not exist',
    },
    {
        code: 'portMissing', of: ['entry'], marks: ['failed'],
        params: {service: 'its name', port: 'the port, its number or its name'},
        means: 'An Ingress or a route leads to a port that the Service does not have',
    },
    {
        code: 'noIngressClass', of: ['entry'], marks: ['warning'],
        params: {'class?': 'the IngressClass it asks for. Without: it asks for none, and none is the default'},
        means: 'No ingress controller takes the Ingress. Kubernetes accepts it all the same, and says nothing',
    },
    {
        code: 'redirectMissing', of: ['entry'], marks: ['failed'],
        params: {name: 'of the Middleware', namespace: 'where it should be'},
        means: 'The Ingress is redirected to HTTPS by a Middleware of Traefik that is not there. Traefik answers nothing for it then, also not over HTTPS',
    },
    {
        code: 'routeRefused', of: ['entry'], marks: ['failed'],
        params: {cause: 'notAllowed (the Gateway does not take routes of this namespace), host (none of its listeners is for this host), listener (it has no such listener), or other'},
        means: 'The Gateway a route names does not take it',
    },
    {
        code: 'routeUntaken', of: ['entry'], marks: ['warning'],
        params: {'gateway?': 'the Gateway it names'},
        means: 'No controller has looked at the route: its Gateway does not exist, or nobody looks after that',
    },
    {
        code: 'routeKindUntaken', of: ['entry'], marks: ['warning'],
        params: {kind: 'the kind of the route', gateway: 'the Gateway it names'},
        means: 'The Gateway has no listener for routes of this kind: it was not given one, or its controller knows none. Nothing is written into such a route',
    },
    {
        code: 'serviceMatchesNothing', of: ['entry', 'service'], marks: ['warning'],
        params: {service: 'its name'},
        means: 'The selector of a Service fits no pod and no workload',
    },
    {
        code: 'backendsUnknown', of: ['entry'], marks: ['unknown'],
        params: {'service?': 'its name'},
        means: 'What stands behind the entry is not known here: the Service has no selector, or not everything is loaded',
    },
    {
        code: 'balancerDown', of: ['entry', 'service'], marks: ['failed', 'warning'],
        params: {service: 'its name', ready: 'how many nodes take connections for it', wanted: 'how many should'},
        means: 'k3s cannot open the port of a LoadBalancer Service on the nodes, mostly because another Service has it already. '
            + 'warning: on some of them',
        actions: ['events']
    },

    //On its way
    {
        code: 'scheduling', of: ['pod', 'workload', 'job'], marks: ['progress', 'warning', 'failed'],
        params: {},
        means: 'A pod waits for a node. warning: for more than a minute, and Kubernetes does not say why',
        actions: ['events']
    },
    {
        code: 'preparing', of: ['pod', 'workload', 'job'], marks: ['progress', 'warning', 'failed'],
        params: {},
        means: 'The volumes and the network of a pod are being made ready. warning: for more than 5 minutes',
        actions: ['events']
    },
    {
        code: 'pulling', of: ['pod', 'workload', 'job'], marks: ['progress', 'warning', 'failed'],
        params: {'image?': 'the image, as written', 'container?': 'its name'},
        means: 'An image is being pulled, or its container created. warning: for more than 5 minutes',
        actions: ['events']
    },
    {
        code: 'initializing', of: ['pod', 'workload', 'job'], marks: ['progress', 'warning', 'failed'],
        params: {container: 'the one that runs', step: 'which of them, from 1', steps: 'how many there are'},
        means: 'The containers that prepare the pod run, one after the other. warning: for more than 5 minutes',
        actions: ['logs']
    },
    {
        code: 'starting', of: ['pod', 'workload'], marks: ['progress'],
        params: {},
        means: 'It runs, but is not ready yet',
    },
    {
        code: 'updating', of: ['workload'], marks: ['progress'],
        params: {updated: 'how many pods have the new version'},
        means: 'A rollout is under way',
    },
    {
        code: 'running', of: ['job'], marks: ['progress'],
        params: {},
        means: 'The job runs',
    },
    {
        code: 'terminating', of: ['pod'], marks: ['progress'],
        params: {},
        means: 'The pod is ending',
    },
    {
        code: 'nodeJoining', of: ['node'], marks: ['progress'],
        params: {node: 'its name'},
        means: 'A node joined less than 5 minutes ago and is not ready yet',
    },

    //On purpose, or done
    {
        code: 'stopped', of: ['workload', 'entry'], marks: ['idle'],
        params: {},
        means: 'It was given no pods',
    },
    {
        code: 'fitsNoNode', of: ['workload'], marks: ['idle'],
        params: {},
        means: 'A DaemonSet that is meant for none of the nodes there are',
    },
    {
        code: 'suspended', of: ['job'], marks: ['idle'],
        params: {},
        means: 'A CronJob or Job that does not run until someone lets it',
    },
    {
        code: 'cordoned', of: ['node'], marks: ['idle'],
        params: {node: 'its name'},
        means: 'A node that gets no new pods, because someone wants it so',
    },
    {
        code: 'completed', of: ['pod', 'job'], marks: ['ok'],
        params: {},
        means: 'It has done what it was made for',
    },
    {
        code: 'evicted', of: ['pod', 'event'], marks: ['failed'],
        params: {},
        means: 'The node ended the pod because it ran short of something. What is left of it counts for nothing',
        actions: ['node', 'events']
    },
    {
        code: 'podFailed', of: ['pod'], marks: ['failed'],
        params: {'exitCode?': 'of the container that failed'},
        means: 'The pod ended with an error, and will not be started again',
        actions: ['logs']
    },

    {
        code: 'event', of: ['event'], marks: ['warning'],
        params: {reason: 'the word of Kubernetes for it'},
        means: 'Any other warning. What it says is in the original text',
    }
] as const satisfies readonly ReasonInfo[]

export type ReasonCode = typeof REASONS[number]['code']

const INDEX: ReadonlyMap<string, { info: ReasonInfo, rank: number }> = new Map(
    REASONS.map((info: ReasonInfo, rank: number): [string, { info: ReasonInfo, rank: number }] => [info.code, {info: info, rank: rank}])
)

/**
 * What there is to know of a code
 * @param code
 */
export function reasonInfo(code: string): ReasonInfo | undefined {
    return INDEX.get(code)?.info
}

/**
 * The place of a code in REASONS
 * @param code
 */
export function reasonRank(code: string | undefined): number {
    return INDEX.get(code ?? '')?.rank ?? REASONS.length
}

/**
 * Make a reason. Parameters that are undefined are left out
 * @param code
 * @param params
 * @param raw
 */
export function because(code: ReasonCode, params: Record<string, string | number | undefined> = {}, raw?: string): Reason {
    const reason: Reason = {code: code}
    const known: [string, string | number][] = Object.entries(params)
        .filter((entry: [string, string | number | undefined]): entry is [string, string | number] => entry[1] !== undefined)
    if (known.length) reason.params = Object.fromEntries(known)
    if (raw) reason.raw = raw
    return reason
}

/**
 * Whether a node that is gone is to blame
 * @param judgement
 */
export function isNode(judgement: Pick<Judgement, 'reason'>): boolean {
    return judgement.reason?.code === 'nodeLost' || judgement.reason?.code === 'nodeNotReady'
}

/**
 * Whether a reason tells of something that is over: all is well again, and nobody is needed
 */
export const isPast = ({mark, reason}: { mark: Mark, reason?: { code: string } }): boolean => mark === 'ok' && (reason?.code === 'restarted' || reason?.code === 'outOfMemory')
