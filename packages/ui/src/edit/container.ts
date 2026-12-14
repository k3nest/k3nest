import {same} from '../change/patch.ts'

/*
 * The form for one container. A draft holds what the form shows, as it was typed; what the form does not know
 * stays in the container it was read from. A part is sent only when its part of the draft is another one than at the beginning
 */

/**
 * Where a variable gets its value. other: from a field of the pod or its resources, which is kept as it is
 */
export type VariableKind = 'value' | 'configMap' | 'secret' | 'other'

export interface Variable {
    name: string
    kind: VariableKind
    value: string
    /**
     * The ConfigMap or the Secret, and the key in it
     */
    from: string
    key: string
    origin?: RawVariable
}

interface RawVariable {
    name: string
    value?: string
    valueFrom?: { configMapKeyRef?: Reference, secretKeyRef?: Reference, fieldRef?: { fieldPath?: string }, resourceFieldRef?: { resource?: string } }
}

interface Reference {
    name?: string
    key?: string
    optional?: boolean
}

/**
 * All keys of a ConfigMap or a Secret as variables
 */
export interface VariableSource {
    kind: 'configMap' | 'secret'
    name: string
    prefix: string
    origin?: { prefix?: string, configMapRef?: Reference, secretRef?: Reference }
}

export interface Port {
    port: string
    protocol: string
    name: string
    origin?: object
}

export type ProbeKind = 'none' | 'http' | 'tcp' | 'exec' | 'other'

export interface ProbeDraft {
    /**
     * other: a way the form does not know, which is kept
     */
    kind: ProbeKind
    path: string
    port: string
    command: string[]
    delay: number
    period: number
    timeout: number
    failures: number
    successes: number
}

export const PROBES = ['livenessProbe', 'readinessProbe', 'startupProbe'] as const

export type ProbeName = typeof PROBES[number]

export interface ContainerDraft {
    image: string
    pull: string
    command: string[]
    args: string[]
    directory: string
    env: Variable[]
    sources: VariableSource[]
    ports: Port[]
    cpuRequest: string
    cpuLimit: string
    memoryRequest: string
    memoryLimit: string
    probes: Record<ProbeName, ProbeDraft>
    /**
     * The number of the user it runs as
     */
    user: string
    privileged: boolean
    fixedRoot: boolean
}

interface Probe {
    httpGet?: { path?: string, port?: string | number }
    tcpSocket?: { port?: string | number }
    exec?: { command?: string[] }
    grpc?: object
    initialDelaySeconds?: number
    periodSeconds?: number
    timeoutSeconds?: number
    failureThreshold?: number
    successThreshold?: number
}

interface Resources {
    requests?: Record<string, string>
    limits?: Record<string, string>
}

/**
 * A container as it is written in a template
 */
export interface RawContainer {
    name: string
    image?: string
    imagePullPolicy?: string
    command?: string[]
    args?: string[]
    workingDir?: string
    env?: RawVariable[]
    envFrom?: { prefix?: string, configMapRef?: Reference, secretRef?: Reference }[]
    ports?: { name?: string, containerPort: number, protocol?: string }[]
    resources?: Resources
    livenessProbe?: Probe
    readinessProbe?: Probe
    startupProbe?: Probe
    securityContext?: { runAsUser?: number, privileged?: boolean, readOnlyRootFilesystem?: boolean }
    volumeMounts?: RawMount[]
}

export interface RawMount {
    name: string
    mountPath: string
    subPath?: string
    readOnly?: boolean
}

function probeDraft(probe: Probe | undefined): ProbeDraft {
    const kind: ProbeKind = !probe ? 'none' : probe.httpGet ? 'http' : probe.tcpSocket ? 'tcp' : probe.exec ? 'exec' : 'other'
    return {
        kind, path: probe?.httpGet?.path ?? '/', port: String(probe?.httpGet?.port ?? probe?.tcpSocket?.port ?? ''), command: probe?.exec?.command ?? [],
        delay: probe?.initialDelaySeconds ?? 0, period: probe?.periodSeconds ?? 10, timeout: probe?.timeoutSeconds ?? 1, failures: probe?.failureThreshold ?? 3, successes: probe?.successThreshold ?? 1
    }
}

function variableDraft(origin: RawVariable): Variable {
    const {name, value = '', valueFrom} = origin
    const reference: Reference | undefined = valueFrom?.configMapKeyRef ?? valueFrom?.secretKeyRef
    return {name, value, kind: !valueFrom ? 'value' : valueFrom.configMapKeyRef ? 'configMap' : valueFrom.secretKeyRef ? 'secret' : 'other', from: reference?.name ?? '', key: reference?.key ?? '', origin}
}

export function draftOf({image = '', imagePullPolicy = '', command = [], args = [], workingDir = '', env = [], envFrom = [], ports = [], resources, securityContext, ...rest}: RawContainer): ContainerDraft {
    return {
        image, pull: imagePullPolicy, command, args, directory: workingDir,
        env: env.map(variableDraft),
        sources: envFrom.map((origin) => ({kind: origin.secretRef ? 'secret' : 'configMap', name: (origin.secretRef ?? origin.configMapRef)?.name ?? '', prefix: origin.prefix ?? '', origin})),
        user: String(securityContext?.runAsUser ?? ''), privileged: !!securityContext?.privileged, fixedRoot: !!securityContext?.readOnlyRootFilesystem,
        ports: ports.map((origin) => ({port: String(origin.containerPort), protocol: origin.protocol ?? 'TCP', name: origin.name ?? '', origin})),
        cpuRequest: resources?.requests?.cpu ?? '', cpuLimit: resources?.limits?.cpu ?? '', memoryRequest: resources?.requests?.memory ?? '', memoryLimit: resources?.limits?.memory ?? '',
        probes: {livenessProbe: probeDraft(rest.livenessProbe), readinessProbe: probeDraft(rest.readinessProbe), startupProbe: probeDraft(rest.startupProbe)}
    }
}

const typed = (words: string[]): string[] | undefined => words.some((word: string) => word !== '') ? words : undefined

/**
 * Put a value under a name, or take the name away, and leave everything else
 */
export function having<T extends object>(object: T | undefined, changes: Record<string, unknown>): T | undefined {
    const next: Record<string, unknown> = {...object}
    for (const [key, value] of Object.entries(changes)) {
        if (value === undefined || value === '') delete next[key]
        else next[key] = value
    }
    return Object.keys(next).length ? next as T : undefined
}

const portOf = (text: string): string | number => /^\d+$/.test(text.trim()) ? Number(text) : text.trim()

function probeOf(before: Probe | undefined, {kind, path, port, command, delay, period, timeout, failures, successes}: ProbeDraft): Probe | undefined {
    if (kind === 'none') return undefined
    const was: ProbeDraft = probeDraft(before)
    const {httpGet, tcpSocket, exec, grpc, ...timing} = before ?? {}
    const way: Probe = kind === 'http' ? {httpGet: {...httpGet, path: path.trim() || '/', port: portOf(port)}} : kind === 'tcp' ? {tcpSocket: {...tcpSocket, port: portOf(port)}} : kind === 'exec' ? {exec: {...exec, command}} : grpc ? {grpc} : {}
    //A number that nobody touched is not written where there was none: the server has its own
    const number = (name: string, value: number, former: number): object => before && value === former ? {} : {[name]: value}
    return {...timing, ...way, ...number('initialDelaySeconds', delay, was.delay), ...number('periodSeconds', period, was.period), ...number('timeoutSeconds', timeout, was.timeout), ...number('failureThreshold', failures, was.failures), ...number('successThreshold', successes, was.successes)}
}

const filled = ({name, value, from}: Variable): boolean => !!(name.trim() || value || from.trim())

function variableOf({name, kind, value, from, key, origin}: Variable): RawVariable {
    const called: string = name.trim()
    const was: Variable | undefined = origin && variableDraft(origin)
    if (was && same({...was, origin: undefined, name: called}, {name: called, kind, value, from, key, origin: undefined})) return was.name === called ? origin! : {...origin!, name: called}
    if (kind === 'value') return {name: called, value}
    const before: Reference | undefined = kind === 'configMap' ? origin?.valueFrom?.configMapKeyRef : origin?.valueFrom?.secretKeyRef
    const reference: Reference = {...before, name: from.trim(), key: key.trim()}
    return {name: called, valueFrom: kind === 'configMap' ? {configMapKeyRef: reference} : {secretKeyRef: reference}}
}

/**
 * The parts of a container that are changed as one: never a field inside them, so that a part that somebody else has changed
 * is noticed
 */
type Block = Exclude<keyof RawContainer, 'name' | 'volumeMounts'>

/**
 * A container as a draft of it says. What the draft does not know, and what nobody touched, is as it was
 */
export function containerOf(container: RawContainer, draft: ContainerDraft): RawContainer {
    const before: ContainerDraft = draftOf(container)
    const next: RawContainer = {...container}
    const block = <Name extends Block>(name: Name, part: (draft: ContainerDraft) => unknown, to: () => RawContainer[Name]): void => {
        if (same(part(before), part(draft))) return
        const value: RawContainer[Name] = to()
        if (value === undefined) delete next[name]
        else next[name] = value
    }
    block('image', ({image}) => image.trim(), () => draft.image.trim())
    block('imagePullPolicy', ({pull}) => pull, () => draft.pull || undefined)
    block('command', ({command}) => typed(command) ?? [], () => typed(draft.command))
    block('args', ({args}) => typed(args) ?? [], () => typed(draft.args))
    block('workingDir', ({directory}) => directory.trim(), () => draft.directory.trim() || undefined)
    const plain = ({env}: ContainerDraft): unknown => env.filter(filled).map(({origin, ...rest}: Variable) => rest)
    block('env', plain, () => draft.env.some(filled) ? draft.env.filter(filled).map(variableOf) : undefined)
    const sources = ({sources}: ContainerDraft): VariableSource[] => sources.filter(({name}: VariableSource) => name.trim())
    block('envFrom', sources, () => {
        const all = sources(draft).map(({kind, name, prefix, origin}: VariableSource) => having<NonNullable<RawContainer['envFrom']>[number]>(origin, {
            prefix, configMapRef: kind === 'configMap' ? {...origin?.configMapRef, name: name.trim()} : undefined, secretRef: kind === 'secret' ? {...origin?.secretRef, name: name.trim()} : undefined
        })!)
        return all.length ? all : undefined
    })
    const listed = ({ports}: ContainerDraft): Port[] => ports.filter(({port, name}: Port) => port.trim() || name.trim())
    block('ports', listed, () => {
        const ports = listed(draft).map(({port, protocol, name, origin}: Port) => having(origin as NonNullable<RawContainer['ports']>[number] | undefined, {name: name.trim(), containerPort: Number(port), protocol})!)
        return ports.length ? ports : undefined
    })
    block('resources', ({cpuRequest, cpuLimit, memoryRequest, memoryLimit}) => [cpuRequest, cpuLimit, memoryRequest, memoryLimit].map((value: string) => value.trim()), () => having(container.resources, {
        requests: having(container.resources?.requests, {cpu: draft.cpuRequest.trim(), memory: draft.memoryRequest.trim()}),
        limits: having(container.resources?.limits, {cpu: draft.cpuLimit.trim(), memory: draft.memoryLimit.trim()})
    }))
    for (const name of PROBES) block(name, ({probes}) => probes[name].kind === 'none' ? 'none' : probes[name], () => probeOf(container[name], draft.probes[name]))
    block('securityContext', ({user, privileged, fixedRoot}) => [user.trim(), privileged, fixedRoot], () => having(container.securityContext, {
        runAsUser: draft.user.trim() ? Number(draft.user) : undefined,
        //What was written as false stays so
        ...draft.privileged === before.privileged ? {} : {privileged: draft.privileged || undefined}, ...draft.fixedRoot === before.fixedRoot ? {} : {readOnlyRootFilesystem: draft.fixedRoot || undefined}
    }))
    return next
}

const SHOWN: ReadonlySet<string> = new Set(['name', 'image', 'imagePullPolicy', 'command', 'args', 'workingDir', 'env', 'envFrom', 'ports', 'resources', ...PROBES, 'volumeMounts', 'terminationMessagePath', 'terminationMessagePolicy'])

/**
 * What a container has that the form does not show
 */
export function hiddenIn(container: RawContainer | undefined): string[] {
    const security: string[] = Object.keys(container?.securityContext ?? {}).filter((name: string) => !['runAsUser', 'privileged', 'readOnlyRootFilesystem'].includes(name)).map((name: string) => `securityContext.${name}`)
    return [...Object.keys(container ?? {}).filter((name: string) => !SHOWN.has(name) && name !== 'securityContext'), ...security]
}
