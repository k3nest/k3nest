import {ROLE_GROUPS} from 'shared/access'
import type {KubeObject} from './watch.js'

/**
 * The account k3nest goes to Kubernetes with for a person. It lives where operators can never do more than read: who may
 * make pods in a namespace can take every account of it
 */
export const GATEWAY: { namespace: string, name: string } = {namespace: 'kube-system', name: 'k3nest-gateway'}

/**
 * On a namespace: whether operators may change what is in it. fenced: only while Pod Security keeps pods away from the
 * machine they run on. open: without that, so an operator can take over the whole cluster from there
 */
export const OPERATORS_LABEL: string = 'k3nest.dev/operators'

const ENFORCE_LABEL: string = 'pod-security.kubernetes.io/enforce'

/**
 * What k3nest has made in the cluster, and may delete again
 */
export const MANAGED: Record<string, string> = {'app.kubernetes.io/managed-by': 'k3nest'}

export const OPERATORS_BINDING: string = 'k3nest:operators'

/**
 * The namespaces that cannot be opened to operators, whatever their label says
 */
const SYSTEM_NAMESPACES: readonly string[] = ['kube-system', 'kube-public', 'kube-node-lease']

const RBAC: string = 'rbac.authorization.k8s.io'

const READ: readonly string[] = ['get', 'list', 'watch']

export interface Manifest {
    path: string
    object: object
}

interface Rule {
    apiGroups: string[]
    resources: string[]
    verbs: readonly string[]
    resourceNames?: string[]
}

const groups = (...names: string[]): object[] => names.map((name: string): object => ({apiGroup: RBAC, kind: 'Group', name: name}))

function clusterRole(name: string, rules: Rule[]): Manifest {
    return {
        path: `/apis/${RBAC}/v1/clusterroles/${encodeURIComponent(name)}`,
        object: {apiVersion: `${RBAC}/v1`, kind: 'ClusterRole', metadata: {name: name, labels: MANAGED}, rules: rules}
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
        //It may take the name of anybody, but no group other than the three. Names cannot be limited to a prefix, so its
        //token is worth as much as the kubeconfig. What it is good for: a request that lost its headers can do nothing
        clusterRole('k3nest:gateway', [
            {apiGroups: [''], resources: ['users'], verbs: ['impersonate']},
            {apiGroups: [''], resources: ['groups'], verbs: ['impersonate'], resourceNames: [viewer, operator, administrator]},
            {apiGroups: ['authentication.k8s.io'], resources: ['uids'], verbs: ['impersonate']}
        ]),
        clusterBinding('k3nest:gateway', 'k3nest:gateway', [{kind: 'ServiceAccount', ...GATEWAY}]),
        //What view leaves out and the pages show. Not nodes/proxy: it runs commands in pods, past every other rule
        clusterRole('k3nest:cluster-reader', [
            {apiGroups: [''], resources: ['nodes', 'persistentvolumes'], verbs: READ},
            {apiGroups: ['storage.k8s.io'], resources: ['storageclasses', 'volumeattachments', 'csidrivers', 'csinodes'], verbs: READ},
            {apiGroups: ['networking.k8s.io'], resources: ['ingressclasses'], verbs: READ},
            {apiGroups: ['scheduling.k8s.io'], resources: ['priorityclasses'], verbs: READ},
            {apiGroups: ['apiextensions.k8s.io'], resources: ['customresourcedefinitions'], verbs: READ},
            {apiGroups: ['metrics.k8s.io'], resources: ['nodes', 'pods'], verbs: READ}
        ]),
        clusterBinding('k3nest:view', 'view', groups(viewer, operator)),
        clusterBinding('k3nest:cluster-reader', 'k3nest:cluster-reader', groups(viewer, operator)),
        clusterBinding('k3nest:administrators', 'cluster-admin', groups(administrator))
    ]
}

/**
 * Lets the operators change what is in a namespace
 * @param namespace
 */
export function operatorsBinding(namespace: string): Manifest {
    return {
        path: `/apis/${RBAC}/v1/namespaces/${encodeURIComponent(namespace)}/rolebindings/${encodeURIComponent(OPERATORS_BINDING)}`,
        object: {
            apiVersion: `${RBAC}/v1`,
            kind: 'RoleBinding',
            metadata: {name: OPERATORS_BINDING, namespace: namespace, labels: MANAGED},
            roleRef: {apiGroup: RBAC, kind: 'ClusterRole', name: 'edit'},
            subjects: groups(ROLE_GROUPS.operator)
        }
    }
}

/**
 * Whether operators may change what is in a namespace
 * @param namespace
 */
export function isOpenToOperators(namespace: KubeObject): boolean {
    const {name, labels = {}} = namespace.metadata
    if (SYSTEM_NAMESPACES.includes(name)) return false
    return labels[OPERATORS_LABEL] === 'open' || (labels[OPERATORS_LABEL] === 'fenced' && ['baseline', 'restricted'].includes(labels[ENFORCE_LABEL]))
}
