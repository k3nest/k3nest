import {LAYER_LABEL, type KubeObject} from 'shared/health'

/**
 * An application as a person describes it, all as it was typed
 */
export interface AppDraft {
    namespace: string
    name: string
    image: string
    replicas: number
    port: string
    /**
     * Who can reach it: nobody, what runs in the cluster, or everybody who asks for a host name
     */
    access: 'none' | 'cluster' | 'host'
    host: string
    path: string
    env: { name: string, value: string }[]
    cpuRequest: string
    cpuLimit: string
    memoryRequest: string
    memoryLimit: string
    /**
     * Where the container keeps data that has to stay, and how much of it, in GiB
     */
    mount: string
    size: number
    layer: string
}

export const newApp = (namespace: string): AppDraft => ({
    namespace, name: '', image: '', replicas: 1, port: '', access: 'none', host: '', path: '/', env: [], cpuRequest: '', cpuLimit: '', memoryRequest: '', memoryLimit: '', mount: '', size: 10, layer: ''
})

export type Problem = 'required' | 'name' | 'image' | 'port' | 'host' | 'path' | 'quantity' | 'order' | 'variable' | 'twice' | 'mount'

/**
 * A name that a Service can have too, and a label
 */
const NAME: RegExp = /^[a-z]([a-z0-9-]{0,61}[a-z0-9])?$/

/**
 * Of a namespace: it may begin with a digit
 */
export const NAMESPACE: RegExp = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/

const HOST: RegExp = /^(\*\.)?[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/

export const QUANTITY: RegExp = /^(\d+(?:\.\d+)?)(m|k|M|G|T|Ki|Mi|Gi|Ti)?$/

/**
 * The name of an environment variable
 */
export const VARIABLE: RegExp = /^[A-Za-z_][\w.-]*$/

const UNITS: Record<string, number> = {m: 1e-3, k: 1e3, M: 1e6, G: 1e9, T: 1e12, Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30, Ti: 2 ** 40}

const amount = (text: string): number => {
    const [, value, unit] = QUANTITY.exec(text)!
    return Number(value) * (unit ? UNITS[unit] : 1)
}

/**
 * What is wrong with a draft, by field; the variables by env.<number>. Kubernetes judges the rest
 */
export function problemsOf(draft: AppDraft): Record<string, Problem> {
    const found: Record<string, Problem> = {}
    const check = (field: string, value: string, rule: RegExp | ((value: string) => boolean), problem: Problem, needed: boolean = true): void => {
        if (!value.trim()) {
            if (needed) found[field] = 'required'
        } else if (rule instanceof RegExp ? !rule.test(value.trim()) : !rule(value.trim())) found[field] = problem
    }
    check('namespace', draft.namespace, NAMESPACE, 'name')
    check('name', draft.name, NAME, 'name')
    check('image', draft.image, /^[^\s]+$/, 'image')
    check('port', draft.port, (value: string) => /^\d{1,5}$/.test(value) && Number(value) >= 1 && Number(value) <= 65535, 'port', draft.access !== 'none')
    if (draft.access === 'host') {
        check('host', draft.host, HOST, 'host')
        check('path', draft.path, /^\/[^\s?#]*$/, 'path')
    }
    for (const field of ['cpuRequest', 'cpuLimit', 'memoryRequest', 'memoryLimit'] as const) check(field, draft[field], QUANTITY, 'quantity', false)
    for (const [request, limit] of [['cpuRequest', 'cpuLimit'], ['memoryRequest', 'memoryLimit']] as const) {
        if (draft[request].trim() && draft[limit].trim() && !found[request] && !found[limit] && amount(draft[request].trim()) > amount(draft[limit].trim())) found[request] = 'order'
    }
    check('mount', draft.mount, /^\/[^\s:]+$/, 'mount', false)
    const names: string[] = draft.env.map(({name}) => name.trim())
    draft.env.forEach(({value}, i: number) => {
        if (!names[i]) {
            if (value) found[`env.${i}`] = 'required'
        } else if (!VARIABLE.test(names[i])) found[`env.${i}`] = 'variable'
        else if (names.indexOf(names[i]) !== i) found[`env.${i}`] = 'twice'
    })
    return found
}

const without = <T extends object>(object: T): T => Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined)) as T

/**
 * The objects an application is made of, in the order in which they are made
 */
export function objectsOf(draft: AppDraft): KubeObject[] {
    const [name, namespace] = [draft.name.trim(), draft.namespace.trim()]
    const selector: Record<string, string> = {'app.kubernetes.io/name': name}
    const metadata = {name, namespace, labels: selector}
    const port: number | undefined = draft.port.trim() ? Number(draft.port) : undefined
    const keeps: boolean = !!draft.mount.trim()
    const pair = (cpu: string, memory: string): object | undefined => cpu.trim() || memory.trim() ? {...cpu.trim() ? {cpu: cpu.trim()} : {}, ...memory.trim() ? {memory: memory.trim()} : {}} : undefined
    const [requests, limits] = [pair(draft.cpuRequest, draft.memoryRequest), pair(draft.cpuLimit, draft.memoryLimit)]
    const env = draft.env.filter((each) => each.name.trim()).map((each) => ({name: each.name.trim(), value: each.value}))
    const objects: object[] = []
    if (keeps) objects.push({
        apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: {...metadata, name: `${name}-data`},
        spec: {accessModes: ['ReadWriteOnce'], resources: {requests: {storage: `${draft.size}Gi`}}}
    })
    objects.push({
        apiVersion: 'apps/v1', kind: 'Deployment', metadata: {...metadata, labels: {...selector, ...draft.layer ? {[LAYER_LABEL]: draft.layer} : {}}},
        spec: without({
            //The volume is there once: two pods, also an old one and a new one, would wait for each other
            replicas: keeps ? Math.min(1, draft.replicas) : draft.replicas,
            strategy: keeps ? {type: 'Recreate'} : undefined,
            selector: {matchLabels: selector},
            template: {
                metadata: {labels: selector},
                spec: without({
                    containers: [without({
                        name, image: draft.image.trim(),
                        ports: port ? [{containerPort: port}] : undefined,
                        env: env.length ? env : undefined,
                        resources: requests || limits ? without({requests, limits}) : undefined,
                        volumeMounts: keeps ? [{name: 'data', mountPath: draft.mount.trim()}] : undefined
                    })],
                    volumes: keeps ? [{name: 'data', persistentVolumeClaim: {claimName: `${name}-data`}}] : undefined
                })
            }
        })
    })
    if (port && draft.access !== 'none') objects.push({apiVersion: 'v1', kind: 'Service', metadata, spec: {selector, ports: [{port, targetPort: port}]}})
    if (port && draft.access === 'host') objects.push({
        apiVersion: 'networking.k8s.io/v1', kind: 'Ingress', metadata,
        spec: {rules: [{host: draft.host.trim(), http: {paths: [{path: draft.path.trim(), pathType: 'Prefix', backend: {service: {name, port: {number: port}}}}]}}]}
    })
    return objects as KubeObject[]
}

export const namespaceObject = (name: string): KubeObject => ({apiVersion: 'v1', kind: 'Namespace', metadata: {name}}) as KubeObject
