import {type Credential, CREDENTIAL_RIGHTS, type CredentialRight, isOfNamespace} from 'shared/credentials'
import type {KubeObject} from 'shared/health'
import {type Manifest, MANAGED, OPERATOR} from './roles.js'

/**
 * Where the accounts are: who may make pods in a namespace can take every account of it, so it is one that only administrators
 * work in
 */
export const CREDENTIALS_NAMESPACE: string = 'kube-system'

/**
 * Marks the accounts of the credentials
 */
export const CREDENTIAL_LABEL: string = 'k3nest.dev/credential'

const ANNOTATION: Readonly<Record<'purpose' | 'right' | 'namespace' | 'by' | 'created' | 'expires', string>> = {
    purpose: 'k3nest.dev/purpose', right: 'k3nest.dev/right', namespace: 'k3nest.dev/namespace', by: 'k3nest.dev/by', created: 'k3nest.dev/created', expires: 'k3nest.dev/expires'
}

const RBAC: string = 'rbac.authorization.k8s.io'

/**
 * The roles of each right: those that every Kubernetes has, and those k3nest puts into the cluster beside them
 */
const ROLES: Readonly<Record<CredentialRight, readonly string[]>> = {
    administrator: ['cluster-admin'],
    //What view leaves out and the programs show, such as the nodes
    viewer: ['view', 'k3nest:cluster-reader'],
    namespaceEditor: [OPERATOR],
    //Bound within the namespace it gives nothing beyond that, but also what view does not know, such as the routes
    namespaceViewer: ['view', 'k3nest:cluster-reader']
}

/**
 * What a credential is made of in the cluster: its account, then what it may do
 * @param credential
 */
export function credentialManifests({id, purpose, right, namespace, by, createdAt, expiresAt}: Credential): Manifest[] {
    const account: { namespace: string, name: string } = {namespace: CREDENTIALS_NAMESPACE, name: `k3nest-credential-${id}`}
    const labels: Record<string, string> = {...MANAGED, [CREDENTIAL_LABEL]: id}
    const within: boolean = isOfNamespace(right)
    return [
        {
            path: `/api/v1/namespaces/${account.namespace}/serviceaccounts/${account.name}`,
            object: {
                apiVersion: 'v1',
                kind: 'ServiceAccount',
                metadata: {
                    ...account,
                    labels: labels,
                    annotations: {
                        [ANNOTATION.purpose]: purpose, [ANNOTATION.right]: right, [ANNOTATION.by]: by, [ANNOTATION.created]: createdAt, ...expiresAt ? {[ANNOTATION.expires]: expiresAt} : {},
                        ...within ? {[ANNOTATION.namespace]: namespace!} : {}
                    }
                },
                automountServiceAccountToken: false
            }
        },
        ...ROLES[right].map((role: string, index: number): Manifest => {
            const name: string = `k3nest:credential:${id}${index ? `:${index}` : ''}`
            return {
                path: `/apis/${RBAC}/v1/${within ? `namespaces/${encodeURIComponent(namespace!)}/rolebindings` : 'clusterrolebindings'}/${encodeURIComponent(name)}`,
                object: {
                    apiVersion: `${RBAC}/v1`,
                    kind: within ? 'RoleBinding' : 'ClusterRoleBinding',
                    metadata: {name: name, ...within ? {namespace: namespace} : {}, labels: labels},
                    roleRef: {apiGroup: RBAC, kind: 'ClusterRole', name: role},
                    subjects: [{kind: 'ServiceAccount', ...account}]
                }
            }
        })
    ]
}

/**
 * Where Kubernetes puts a token that does not end, once this is there. It is deleted with the account
 * @param id
 */
export function lastingToken(id: string): Manifest {
    const name: string = `k3nest-credential-${id}`
    return {
        path: `/api/v1/namespaces/${CREDENTIALS_NAMESPACE}/secrets/${name}`,
        object: {
            apiVersion: 'v1',
            kind: 'Secret',
            type: 'kubernetes.io/service-account-token',
            metadata: {name: name, namespace: CREDENTIALS_NAMESPACE, labels: {...MANAGED, [CREDENTIAL_LABEL]: id}, annotations: {'kubernetes.io/service-account.name': name}}
        }
    }
}

/**
 * The credential an account stands for; undefined when somebody has changed it so that it says no more what it is
 * @param account
 */
export function credentialOf({metadata}: KubeObject): Credential | undefined {
    const {labels = {}, annotations = {}} = metadata
    const of = (name: keyof typeof ANNOTATION): string => annotations[ANNOTATION[name]] ?? ''
    const id: string | undefined = labels[CREDENTIAL_LABEL]
    const right = of('right') as CredentialRight
    if (!id || !CREDENTIAL_RIGHTS.includes(right) || isOfNamespace(right) !== !!of('namespace')) return undefined
    return {id: id, purpose: of('purpose'), right: right, ...of('namespace') ? {namespace: of('namespace')} : {}, by: of('by'), createdAt: of('created'), ...of('expires') ? {expiresAt: of('expires')} : {}}
}

/**
 * Whom the programs have to trust: the authority of the cluster, and the name its certificate is checked for, which is not the
 * address they reach it at. Nothing where the certificate is one that every system knows
 */
export interface ClusterTrust {
    authority?: string
    serverName?: string
}

/**
 * What kubectl and other programs read. Each value is of a kind that needs no quotes in YAML, or is written as JSON, which is YAML
 * @param credential
 * @param token
 * @param address with the port
 * @param trust
 */
export function kubeconfigOf({id, namespace}: Credential, token: string, address: string, {authority, serverName}: ClusterTrust): string {
    return [
        'apiVersion: v1',
        'kind: Config',
        'clusters:',
        '- name: k3nest',
        '  cluster:',
        `    server: ${JSON.stringify(`https://${address}`)}`,
        ...serverName ? [`    tls-server-name: ${JSON.stringify(serverName)}`] : [],
        ...authority ? [`    certificate-authority-data: ${Buffer.from(authority).toString('base64')}`] : [],
        'users:',
        `- name: k3nest-${id}`,
        '  user:',
        `    token: ${JSON.stringify(token)}`,
        'contexts:',
        '- name: k3nest',
        '  context:',
        '    cluster: k3nest',
        `    user: k3nest-${id}`,
        ...namespace ? [`    namespace: ${JSON.stringify(namespace)}`] : [],
        'current-context: k3nest',
        ''
    ].join('\n')
}
