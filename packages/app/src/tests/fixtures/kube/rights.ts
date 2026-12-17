import type {KubeObject, Objects} from './objects.js'

/**
 * Who a request is made by, after impersonation
 */
export interface User {
    name: string
    uid?: string
    groups: string[]
}

export interface Attributes {
    verb: string
    group: string
    /**
     * With the subresource: pods/log
     */
    resource: string
    namespace?: string
    name?: string
}

interface Rule {
    apiGroups: string[]
    resources: string[]
    verbs: string[]
    resourceNames?: string[]
}

const READ: string[] = ['get', 'list', 'watch']

const WRITE: string[] = ['create', 'update', 'patch', 'delete', 'deletecollection']

/**
 * The parts of the roles of Kubernetes that matter here, after bootstrappolicy/policy.go of v1.37.3
 */
const VIEW: Rule[] = [
    {apiGroups: [''], resources: ['pods', 'pods/log', 'services', 'endpoints', 'persistentvolumeclaims', 'configmaps', 'serviceaccounts', 'resourcequotas', 'limitranges', 'namespaces', 'events'], verbs: READ},
    {apiGroups: ['apps'], resources: ['deployments', 'deployments/scale', 'statefulsets', 'statefulsets/scale', 'daemonsets', 'replicasets', 'controllerrevisions'], verbs: READ},
    {apiGroups: ['batch'], resources: ['jobs', 'cronjobs'], verbs: READ},
    {apiGroups: ['autoscaling'], resources: ['horizontalpodautoscalers'], verbs: READ},
    {apiGroups: ['networking.k8s.io'], resources: ['ingresses', 'networkpolicies'], verbs: READ}
]

const EDIT: Rule[] = [
    ...VIEW,
    {apiGroups: [''], resources: ['secrets', 'pods/exec', 'pods/attach'], verbs: READ},
    {apiGroups: [''], resources: ['pods', 'pods/exec', 'pods/attach', 'pods/eviction', 'services', 'configmaps', 'secrets', 'persistentvolumeclaims', 'serviceaccounts', 'events'], verbs: WRITE},
    {apiGroups: ['apps'], resources: ['deployments', 'deployments/scale', 'statefulsets', 'statefulsets/scale', 'daemonsets', 'replicasets'], verbs: WRITE},
    {apiGroups: ['batch'], resources: ['jobs', 'cronjobs'], verbs: WRITE},
    {apiGroups: ['autoscaling'], resources: ['horizontalpodautoscalers'], verbs: WRITE},
    {apiGroups: ['networking.k8s.io'], resources: ['ingresses', 'networkpolicies'], verbs: WRITE}
]

const BUILT_IN: Record<string, Rule[]> = {'cluster-admin': [{apiGroups: ['*'], resources: ['*'], verbs: ['*']}], view: VIEW, edit: EDIT}

/**
 * What a role allows. One that is gathered has the rules of all roles with one of its labels, of those every Kubernetes has as well
 */
function rulesOf(objects: Objects, name: string): Rule[] {
    const roles: KubeObject[] = objects.list(objects.type('rbac.authorization.k8s.io', 'v1', 'clusterroles')!)
    const role: KubeObject | undefined = roles.find(({metadata}: KubeObject): boolean => metadata.name === name)
    if (!role?.aggregationRule) return role?.rules ?? BUILT_IN[name] ?? []
    return (role.aggregationRule.clusterRoleSelectors as { matchLabels: Record<string, string> }[]).flatMap(({matchLabels}): Rule[] => [
        ...(matchLabels['rbac.authorization.k8s.io/aggregate-to-edit'] ? EDIT : []),
        ...roles.filter(({metadata}: KubeObject): boolean => Object.entries(matchLabels).every(([label, value]: [string, string]): boolean => metadata.labels?.[label] === value)).flatMap(({rules}: KubeObject): Rule[] => rules ?? [])
    ])
}

/**
 * Whether the roles and bindings that are in the cluster allow something: what k3nest puts there is what counts
 */
export function allows(objects: Objects, user: User, wanted: Attributes): boolean {
    //These skip every rule
    if (user.groups.includes('system:masters')) return true
    const groupVersion: [string, string] = ['rbac.authorization.k8s.io', 'v1']
    const has = (list: string[], value: string): boolean => list.includes('*') || list.includes(value)
    const isFor = (binding: KubeObject): boolean => (binding.subjects ?? []).some((subject: { kind: string, name: string, namespace?: string }): boolean =>
        subject.kind === 'Group' ? user.groups.includes(subject.name)
            : subject.kind === 'User' ? user.name === subject.name
                : user.name === `system:serviceaccount:${subject.namespace}:${subject.name}`)
    const bindings: KubeObject[] = [
        ...objects.list(objects.type(...groupVersion, 'clusterrolebindings')!),
        ...(wanted.namespace ? objects.list(objects.type(...groupVersion, 'rolebindings')!, wanted.namespace) : [])
    ]
    return bindings.filter(isFor).some(({roleRef}: KubeObject): boolean => {
        const rules: Rule[] = rulesOf(objects, roleRef.name)
        return rules.some((rule: Rule): boolean => has(rule.apiGroups, wanted.group) && has(rule.resources, wanted.resource) && has(rule.verbs, wanted.verb)
            && (!rule.resourceNames || rule.resourceNames.includes(wanted.name ?? '')))
    })
}
