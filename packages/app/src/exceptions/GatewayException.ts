import {Exception} from 'lakutata'
import type {GatewayCode} from 'shared/live'

/**
 * The errors of the gateway to Kubernetes, with their HTTP status. None is a 401: that one is about the session of a person
 * with k3nest, never about the one of k3nest with Kubernetes
 */
const STATUS: Readonly<Record<GatewayCode, number>> = {
    E_KUBE_PATH: 400,
    E_KUBE_QUERY: 400,
    E_KUBE_METHOD: 405,
    E_KUBE_TYPE: 415,
    E_KUBE_TICKET: 400,
    E_KUBE_DENIED: 403,
    E_SECRETS_NAMESPACE: 400,
    E_TOO_LARGE: 413,
    E_LIMIT: 429,
    E_TOPIC_UNKNOWN: 404,
    E_INTERNAL: 500,
    E_AUDIT: 500,
    E_CLUSTER_CREDENTIAL: 502,
    E_CLUSTER_BEHIND: 502,
    E_CLUSTER_ANSWER: 502,
    E_CLUSTER_DOWN: 503,
    E_CLUSTER_STARTING: 503
}

/**
 * A request to Kubernetes that k3nest does not pass on, or that did not get there
 */
export class GatewayException extends Exception {
    public errno: GatewayCode

    public readonly statusCode: number

    public readonly params: Record<string, string | number>

    /**
     * @param errno
     * @param message for the log; what persons read is made from errno and params
     * @param params
     */
    constructor(errno: GatewayCode, message: string, params: Record<string, string | number> = {}) {
        super(message, params)
        this.errno = errno
        this.statusCode = STATUS[errno]
        this.params = params
    }
}
