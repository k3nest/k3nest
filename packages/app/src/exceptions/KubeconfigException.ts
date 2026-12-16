import {RefusedException} from './RefusedException.js'

/**
 * A kubeconfig that k3nest cannot connect with. What is in it is never said
 */
export class KubeconfigException extends RefusedException {
    public errno: string = 'E_KUBECONFIG'

    public readonly statusCode: number = 400
}

/**
 * The cluster is reached, but not with the rights of an administrator
 */
export class ClusterRightsException extends RefusedException {
    public errno: string = 'E_CLUSTER_RIGHTS'

    public readonly statusCode: number = 403
}
