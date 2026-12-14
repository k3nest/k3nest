import type {NodeView, Operation, Reason} from '../index.js'

/**
 * The Kubernetes API, seen from the supervisor.
 *  starting  it has not answered since the supervisor started
 *  ready     it answers, and takes requests of persons
 *  down      it did, and does not any more
 */
export interface ApiState {
    state: 'starting' | 'ready' | 'down'
    /**
     * When it came into this state, ISO 8601
     */
    since: string
    /**
     * Why it is not ready: what went wrong the last time it was tried
     */
    reason?: Reason & { code: ApiReasonCode }
}

// ----------------------------------------------------------------------------------------------------- live channel

/**
 * What a browser sends on its live channel, as JSON, one object for each message. The id is the choice of the browser, and
 * is in everything that answers the request
 */
export type LiveRequest =
    | LiveWatch
    | { op: 'topic', id: number, topic: LiveTopic }
    | { op: 'stop', id: number }

/**
 * Follow a list of Kubernetes from the version it was read at
 */
export interface LiveWatch {
    op: 'watch'
    id: number
    /**
     * The path of the list, without a query: /apis/apps/v1/namespaces/shop/deployments
     */
    path: string
    /**
     * metadata.resourceVersion of the list, or of the last event received
     */
    from: string
    /**
     * Whole objects, the columns of kubectl, or the metadata alone
     */
    as?: 'object' | 'table' | 'metadata'
    /**
     * What the rows of a table carry beside the cells. Nothing, whatever is asked for, when it is a table of Secrets
     */
    includeObject?: 'None' | 'Metadata' | 'Object'
    labelSelector?: string
    fieldSelector?: string
}

/**
 * What k3nest itself tells about
 */
export type LiveTopic = 'cluster' | 'nodes' | 'operations'

/**
 * Why something followed has ended.
 *  closed   the API server ends every watch after a while, and the ones that do not keep up: go on from the last version
 *  gone     the version is too old: read the list again
 *  denied   Kubernetes refuses it to this person
 *  refused  the request is wrong; the status says how
 *  down     the API does not answer: go on from the last version once the topic cluster says ready, or after a while when it
 *           never said anything else
 *  limit    too many are followed, or an event is too large
 */
export type LiveEnd = 'closed' | 'gone' | 'denied' | 'refused' | 'down' | 'limit'

/**
 * What the supervisor sends. event is what Kubernetes sent, unchanged, or a TopicEvent.
 *  ping    every 15 seconds
 *  resync  this browser was too slow, and everything it followed has ended: read the lists again and follow them again
 */
export type LiveMessage =
    | { id: number, event: unknown }
    | { id: number, end: { reason: LiveEnd, status?: KubeStatus } }
    | { op: 'ping' }
    | { op: 'resync' }

/**
 * An event of a topic: everything first, then what changed. Everything comes again when the browser was too slow for the
 * changes: it replaces what was there
 */
export type TopicEvent<All, Change = never> = { all: All } | { changed: Change }

/**
 * A namespace in which the operators have other rights than an administrator wants. k3nest goes on trying
 */
export interface PendingRight {
    /**
     * '*' when it is not known which namespaces are concerned
     */
    namespace: string
    /**
     * closed: the operators can still change what is in it, although an administrator has closed it
     */
    wanted: 'open' | 'closed'
    since: string
    raw: string
}

export interface ClusterTopic {
    api: ApiState
    /**
     * Only there while something is pending
     */
    rights?: PendingRight[]
    /**
     * What the supervisor is doing
     */
    phase?: string
}

export interface TopicEvents {
    cluster: TopicEvent<ClusterTopic>
    nodes: TopicEvent<NodeView[], NodeView | { name: string, removed: true }>
    operations: TopicEvent<Operation[], Operation>
}

// ------------------------------------------------------------------------------------------------ errors of the API

/**
 * The errors of k3nest on the way to Kubernetes: the reason of a KubeStatus, and the errno where a ticket is refused. Beside
 * them come the ones of the door, and those of Kubernetes as K8S_ and its reason
 */
export type GatewayCode =
    /** 400: a path that is not passed on */
    | 'E_KUBE_PATH'
    /** 400: a parameter that is not passed on {name} */
    | 'E_KUBE_QUERY'
    /** 405: a method that is not passed on {method?} */
    | 'E_KUBE_METHOD'
    /** 415: a body of a type that is not passed on */
    | 'E_KUBE_TYPE'
    /** 400: terminals, followed logs and watches do not go this way {what: exec | attach | portforward | watch | follow} */
    | 'E_KUBE_TICKET'
    /** 403: no ticket, as Kubernetes does not let the person do it {verb, resource, namespace} */
    | 'E_KUBE_DENIED'
    /** 400: Secrets are listed by namespace */
    | 'E_SECRETS_NAMESPACE'
    /** 413: a body or an event is too long {limit} in bytes */
    | 'E_TOO_LARGE'
    /** 429: {what: requests | channels | followed | watches | terminals | logs, limit} */
    | 'E_LIMIT'
    /** 404: k3nest does not tell about this */
    | 'E_TOPIC_UNKNOWN'
    /** 500: see the log of the container {number} */
    | 'E_INTERNAL'
    /** 500: it is not done, as it could not be written down. {done: 1}: a Secret was changed, only the answer is missing */
    | 'E_AUDIT'
    /** 502: Kubernetes refuses the account of k3nest. It gets another one by itself */
    | 'E_CLUSTER_CREDENTIAL'
    /** 502: something behind the Kubernetes API refuses it: the node of a pod, or an API that was added. k3nest is not refused */
    | 'E_CLUSTER_BEHIND'
    /** 502: Kubernetes answered with something unexpected */
    | 'E_CLUSTER_ANSWER'
    /** 503: {cause: an ApiReasonCode or a code of the system, since?} */
    | 'E_CLUSTER_DOWN'
    /** 503: {since, cause?} */
    | 'E_CLUSTER_STARTING'

/**
 * Why the API is not ready: the code of the reason in ApiState
 */
export type ApiReasonCode =
    /** Node 1 has not made the kubeconfig yet */
    | 'E_API_NO_KUBECONFIG'
    /** Nothing answers at its address */
    | 'E_API_UNREACHABLE'
    /** It answers, but is not ready {status}; raw: the parts of it that are not */
    | 'E_API_NOT_READY'
    /** The kubeconfig cannot be used */
    | 'E_API_UNUSABLE'
    /** It refuses the certificate of the administrator */
    | 'E_CLUSTER_CREDENTIAL'
    /** k3nest is stopping, and the nodes are powered off */
    | 'E_STOPPING'

/**
 * An error as Kubernetes tells it. The errors of k3nest on /api/k8s have the same form, with a reason that starts with E_
 */
export interface KubeStatus {
    kind: 'Status'
    apiVersion: 'v1'
    status: 'Success' | 'Failure'
    code: number
    reason?: string
    message?: string
    details?: {
        name?: string
        group?: string
        kind?: string
        retryAfterSeconds?: number
        causes?: { reason?: string, message?: string, field?: string }[]
        /**
         * The parameters of an error of k3nest
         */
        params?: Record<string, string | number>
    }
}

/**
 * What a refused patch is told with: the whole object it was for, and why it was refused behind that
 */
const OF_PATCH: RegExp = /^\s*"" is invalid: patch: Invalid value: ".*": /s

/**
 * The reason to show for an error on /api/k8s: the code of k3nest, or K8S_ and the reason of Kubernetes. An apply with a field
 * that is not known has none of these: it comes as K8S_Unknown, with the original text
 * @param status
 */
export function reasonOfStatus(status: KubeStatus): Reason {
    if (status.reason?.startsWith('E_')) return {code: status.reason, params: status.details?.params, raw: status.message}
    const params: Record<string, string | number> = {code: status.code}
    if (status.details?.name) params.name = status.details.name
    if (status.details?.kind) params.kind = status.details.kind
    return {code: `K8S_${status.reason || 'Unknown'}`, params: params, raw: status.message?.replace(OF_PATCH, '')}
}

const ESCAPED_BY_GO: RegExp = /[&<>\u2028\u2029]/g

/**
 * JSON as Kubernetes writes it itself. A JSON patch that tests a text with one of these characters has to be sent like this:
 * the API compares the bytes of the two, not what they mean, and every && in a command would differ
 * @param value
 */
export function goJson(value: unknown): string {
    //They are only ever inside of a text
    return JSON.stringify(value).replace(ESCAPED_BY_GO, (character: string): string => `\\u${character.charCodeAt(0).toString(16).padStart(4, '0')}`)
}
