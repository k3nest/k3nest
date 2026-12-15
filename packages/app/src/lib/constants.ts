/**
 * The bridge the nodes are attached to, inside the network namespace of the container
 */
export const BRIDGE: string = 'k3br0'

/**
 * The volatile files of the supervisor: the sockets, the process ids, the seeds
 */
export const RUN_DIRECTORY: string = '/run/k3nest'

/**
 * The ports of the container that lead to the ingress controller of the cluster. 80 and 443 belong to the management UI (the user's decision)
 */
export const INGRESS_PORTS: Readonly<{ http: number, https: number }> = {http: 8080, https: 8443}
