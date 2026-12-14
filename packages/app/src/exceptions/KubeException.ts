import {Exception} from 'lakutata'
import type {KubeStatus} from 'shared/live'

/**
 * Kubernetes refused something that the supervisor asked for
 */
export class KubeException extends Exception {
    public errno: string = 'E_KUBE'

    //Not the one of Kubernetes: to who asked the supervisor, its 401 or 404 would mean something else
    public readonly statusCode: number = 502

    /**
     * What Kubernetes said
     */
    public readonly status: KubeStatus

    constructor(status: KubeStatus) {
        super(status.message || `Kubernetes answered ${status.code}`)
        this.status = status
    }

    /**
     * The HTTP status of Kubernetes
     */
    public get code(): number {
        return this.status.code
    }
}
