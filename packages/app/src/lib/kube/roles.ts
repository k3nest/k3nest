import {operatorsOf, ROLE_GROUPS} from 'shared/access'
import {REDIRECTOR} from 'shared/health'

/**
 * The account k3nest goes to Kubernetes with for a person. It lives where operators can never do more than read: who may
 * make pods in a namespace can take every account of it
 */
export const GATEWAY: { namespace: string, name: string } = {namespace: 'kube-system', name: 'k3nest-gateway'}

/**
 * What k3nest has made in the cluster, and may delete again
 */
export const MANAGED: Record<string, string> = {'app.kubernetes.io/managed-by': 'k3nest'}

export const OPERATORS_BINDING: string = 'k3nest:operators'

const RBAC: string = 'rbac.authorization.k8s.io'

const READ: readonly string[] = ['get', 'list', 'watch']

export interface Manifest {
    path: string
    object: object
}

const GATEWAY_API: string = 'gateway.networking.k8s.io'

/**
 * The routes of the Gateway API. Who may change what runs in a namespace may say how it is reached, as with Ingresses. The Gateways
 * themselves, with the ports and the certificates, are for administrators
 */
const ROUTES: string[] = ['httproutes', 'grpcroutes', 'tlsroutes', 'tcproutes', 'udproutes']

/**
 * The snapshots of claims come with an add-on, which gives the rights on them to nobody. Their classes are of the whole cluster, and for
 * administrators
 */
const SNAPSHOTS: string = 'snapshot.storage.k8s.io'

/**
 * What an operator may do in a namespace: what edit allows, the routes and the snapshots. A role of its own, as edit is also bound by others, who
 * did not ask for more
 */
export const OPERATOR: string = 'k3nest:operator'

const PART_OF_OPERATOR: Record<string, string> = {'k3nest.dev/aggregate-to-operator': 'true'}

interface Rule {
    apiGroups: string[]
    resources: string[]
    /**
     * Only those of these names. Without: all
     */
    resourceNames?: string[]
    verbs: readonly string[]
}

const groups = (...names: string[]): object[] => names.map((name: string): object => ({apiGroup: RBAC, kind: 'Group', name: name}))

function clusterRole(name: string, rules: Rule[], labels: Record<string, string> = {}): Manifest {
    return {
        path: `/apis/${RBAC}/v1/clusterroles/${encodeURIComponent(name)}`,
        object: {apiVersion: `${RBAC}/v1`, kind: 'ClusterRole', metadata: {name: name, labels: {...MANAGED, ...labels}}, rules: rules}
    }
}

/**
 * A role that Kubernetes puts together from others, by their labels, and keeps up to date
 */
function gatheredRole(name: string, ...labels: Record<string, string>[]): Manifest {
    return {
        path: `/apis/${RBAC}/v1/clusterroles/${encodeURIComponent(name)}`,
        object: {apiVersion: `${RBAC}/v1`, kind: 'ClusterRole', metadata: {name: name, labels: MANAGED}, aggregationRule: {clusterRoleSelectors: labels.map((some: Record<string, string>): object => ({matchLabels: some}))}}
    }
}

function clusterBinding(name: string, role: string, subjects: object[]): Manifest {
    return {
        path: `/apis/${RBAC}/v1/clusterrolebindings/${encodeURIComponent(name)}`,
        object: {
            apiVersion: `${RBAC}/v1`,
            kind: 'ClusterRoleBinding',
            metadata: {name: name, labels: MANAGED},
            roleRef: {apiGroup: RBAC, kind: 'ClusterRole', name: role},
            subjects: subjects
        }
    }
}

/**
 * What the three roles and the gateway need in the cluster, in the order it is made
 */
export function roleManifests(): Manifest[] {
    const {viewer, operator, administrator} = ROLE_GROUPS
    return [
        {
            path: `/api/v1/namespaces/${GATEWAY.namespace}/serviceaccounts/${GATEWAY.name}`,
            object: {apiVersion: 'v1', kind: 'ServiceAccount', metadata: {...GATEWAY, labels: MANAGED}, automountServiceAccountToken: false}
        },
        //It may take any name and any group: neither can be limited to a prefix, so its token is worth as much as the kubeconfig.
        //What it is good for: a request that lost its headers can do nothing. Only headers.ts writes them
        clusterRole('k3nest:gateway', [
            {apiGroups: [''], resources: ['users'], verbs: ['impersonate']},
            {apiGroups: [''], resources: ['groups'], verbs: ['impersonate']},
            {apiGroups: ['authentication.k8s.io'], resources: ['uids'], verbs: ['impersonate']}
        ]),
        clusterBinding('k3nest:gateway', 'k3nest:gateway', [{kind: 'ServiceAccount', ...GATEWAY}]),
        //What view leaves out and the pages show. Not nodes/proxy: it runs commands in pods, past every other rule
        clusterRole('k3nest:cluster-reader', [
            {apiGroups: [''], resources: ['nodes', 'persistentvolumes'], verbs: READ},
            {apiGroups: ['storage.k8s.io'], resources: ['storageclasses', 'volumeattachments', 'csidrivers', 'csinodes'], verbs: READ},
            {apiGroups: ['networking.k8s.io'], resources: ['ingressclasses'], verbs: READ},
            {apiGroups: [GATEWAY_API], resources: ['gatewayclasses', 'gateways', 'listenersets', 'backendtlspolicies', 'referencegrants', ...ROUTES], verbs: READ},
            {apiGroups: [SNAPSHOTS], resources: ['volumesnapshots', 'volumesnapshotclasses'], verbs: READ},
            //The one that sends Ingresses on to HTTPS, and no other: there may be secrets in them
            {apiGroups: ['traefik.io'], resources: ['middlewares'], resourceNames: [REDIRECTOR], verbs: READ},
            {apiGroups: ['scheduling.k8s.io'], resources: ['priorityclasses'], verbs: READ},
            {apiGroups: ['apiextensions.k8s.io'], resources: ['customresourcedefinitions'], verbs: READ},
            {apiGroups: ['metrics.k8s.io'], resources: ['nodes', 'pods'], verbs: READ}
        ]),
        clusterRole('k3nest:routes', [{apiGroups: [GATEWAY_API], resources: ROUTES, verbs: [...READ, 'create', 'update', 'patch', 'delete', 'deletecollection']}], PART_OF_OPERATOR),
        clusterRole('k3nest:snapshots', [{apiGroups: [SNAPSHOTS], resources: ['volumesnapshots'], verbs: [...READ, 'create', 'update', 'patch', 'delete', 'deletecollection']}], PART_OF_OPERATOR),
        gatheredRole(OPERATOR, {[`${RBAC}/aggregate-to-edit`]: 'true'}, PART_OF_OPERATOR),
        clusterBinding('k3nest:view', 'view', groups(viewer, operator)),
        clusterBinding('k3nest:cluster-reader', 'k3nest:cluster-reader', groups(viewer, operator)),
        clusterBinding('k3nest:administrators', 'cluster-admin', groups(administrator))
    ]
}

/**
 * Lets those operators change what is in a namespace who were given it. Who they are is not said here: they come in a group of their
 * own, for as long as they have the right
 * @param namespace
 */
export function operatorsBinding(namespace: string): Manifest {
    return {
        path: `/apis/${RBAC}/v1/namespaces/${encodeURIComponent(namespace)}/rolebindings/${encodeURIComponent(OPERATORS_BINDING)}`,
        object: {
            apiVersion: `${RBAC}/v1`,
            kind: 'RoleBinding',
            metadata: {name: OPERATORS_BINDING, namespace: namespace, labels: MANAGED},
            roleRef: {apiGroup: RBAC, kind: 'ClusterRole', name: OPERATOR},
            subjects: groups(operatorsOf(namespace))
        }
    }
}
