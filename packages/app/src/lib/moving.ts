import type {Finding, Plan} from 'shared'
import type {KubeObject} from 'shared/health'
import {claimsOf, controllerOf, isFinished, isReady, livesOn, mayRunOn} from './drain.js'
import {finish} from './plan.js'

/**
 * Moving a claim for a local volume to another node: what uses it is stopped, its data is copied into a new volume there, and the claim is
 * made again under its name with that volume (tried by hand on a real cluster, 2026-12-18). These are the rules; components/VolumeMoves.ts
 * does it
 */

/**
 * The provisioner of k3s: a directory on one node
 */
const LOCAL_PATH: string = 'rancher.io/local-path'

/**
 * Where a provisioner writes who made a volume
 */
const MADE_BY: string = 'pv.kubernetes.io/provisioned-by'

/**
 * The node a volume is to be made on, as the scheduler writes it for the provisioner. Written by hand it needs no pod
 */
const CHOSEN_NODE: string = 'volume.kubernetes.io/selected-node'

/**
 * A path that goes into a command line of root: it comes from the API, where others can write it. No part begins with a dot
 */
const PLACE: RegExp = /^(\/[A-Za-z0-9_][A-Za-z0-9_.-]*){2,}$/

/**
 * Where the data of a volume is on its node. undefined: it is none of local-path, or of a place we do not touch
 */
export function placeOf({metadata, spec}: KubeObject): string | undefined {
    const place: unknown = spec?.local?.path ?? spec?.hostPath?.path
    return metadata.annotations?.[MADE_BY] === LOCAL_PATH && typeof place === 'string' && PLACE.test(place) ? place : undefined
}

/**
 * Something that has pods with the claim, and can be stopped and started
 */
export interface Workload {
    kind: 'Deployment' | 'StatefulSet'
    name: string
    replicas: number
}

/**
 * Who uses a claim now
 */
export interface Users {
    workloads: (Workload & { operated: boolean, drops: boolean })[]
    /**
     * Pods of which nothing here says how to stop them and to start them again: alone, or of a Job, a DaemonSet or an operator
     */
    others: KubeObject[]
}

/**
 * @param claim by namespace and name
 * @param pods of its namespace
 * @param owners the ReplicaSets, Deployments and StatefulSets of its namespace, each with its kind
 */
export function usersOf(claim: string, pods: readonly KubeObject[], owners: readonly KubeObject[]): Users {
    const using: KubeObject[] = pods.filter((pod: KubeObject): boolean => !isFinished(pod) && claimsOf(pod).includes(claim))
    const ownerOf = (object: KubeObject, ...kinds: string[]): KubeObject | undefined => {
        const controller = controllerOf(object)
        return controller && kinds.includes(controller.kind) ? owners.find(({kind, metadata}: KubeObject): boolean => kind === controller.kind && metadata.name === controller.name) : undefined
    }
    const workloads: Map<string, Users['workloads'][number]> = new Map()
    const others: KubeObject[] = []
    for (const pod of using) {
        const set: KubeObject | undefined = ownerOf(pod, 'ReplicaSet')
        const workload: KubeObject | undefined = set ? ownerOf(set, 'Deployment') : ownerOf(pod, 'StatefulSet')
        //One that was made for a pod goes with it
        const own: boolean = !((pod.spec?.volumes ?? []) as { persistentVolumeClaim?: { claimName: string } }[]).some(({persistentVolumeClaim}): boolean => `${pod.metadata.namespace}/${persistentVolumeClaim?.claimName}` === claim)
        if (!workload || own) others.push(pod)
        else workloads.set(`${workload.kind}/${workload.metadata.name}`, {
            kind: workload.kind as Workload['kind'],
            name: workload.metadata.name,
            replicas: Number(workload.spec?.replicas ?? 1),
            //Whoever looks after it would start it again at once
            operated: !!controllerOf(workload),
            drops: workload.spec?.persistentVolumeClaimRetentionPolicy?.whenScaled === 'Delete'
        })
    }
    return {workloads: [...workloads.values()], others: others}
}

/**
 * What is known when a claim is to be moved
 */
export interface MoveFacts {
    namespace: string
    name: string
    claim?: KubeObject
    volume?: KubeObject
    /**
     * The node that has it, where it is one of ours
     */
    from?: string
    to: string
    nodes: readonly KubeObject[]
    pods: readonly KubeObject[]
    users: Users
    /**
     * The operations that the two nodes have
     */
    busy: Finding[]
    /**
     * The room its data takes and the room there is, in bytes; undefined where a node could not be asked
     */
    size?: number
    free?: number
    /**
     * Other claims of the same pods whose volumes are on the node as well
     */
    tied: string[]
}

/**
 * What is stopped, so that nobody agrees to something else than what is done
 */
export const namesOf = (workloads: readonly Workload[]): string => workloads.map(({kind, name, replicas}: Workload): string => `${kind}/${name}=${replicas}`).sort().join(' ')

const pathOfItem = ({metadata: {name, namespace}}: KubeObject): { name: string, namespace?: string } => ({name: name, ...namespace ? {namespace: namespace} : {}})

/**
 * What moving a claim would do, and why it cannot be done
 */
export function planMove({namespace, name, claim, volume, from, to, nodes, pods, users, busy, size, free, tied}: MoveFacts): Plan {
    const findings: Finding[] = [...busy]
    const add = (code: string, level: Finding['level'], more: Partial<Finding> = {}): void => void findings.push({code: code, level: level, group: 'volumes', params: {claim: name, node: to}, ...more})
    const target: KubeObject | undefined = nodes.find(({metadata}: KubeObject): boolean => metadata.name === to)
    if (!claim || claim.metadata.deletionTimestamp || claim.status?.phase !== 'Bound' || !volume) add('MOVE_UNBOUND', 'blocker')
    else if (!placeOf(volume) || !from) add('MOVE_NOT_LOCAL', 'blocker')
    else if (from === to) add('MOVE_SAME_NODE', 'blocker')
    for (const node of new Set([...from ? [from] : [], to])) if (!nodes.some((one: KubeObject): boolean => one.metadata.name === node && isReady(one))) add('NODE_NOT_ANSWERING', 'blocker', {params: {node: node}})
    const named = (all: readonly { kind?: string, name: string }[]): Partial<Finding> => ({items: all.map(({name: one}): { name: string, namespace: string } => ({name: one, namespace: namespace})), params: {claim: name, node: to, names: all.map(({name: one}): string => one).join(', ')}})
    if (users.others.length) add('MOVE_OTHER_PODS', 'blocker', {items: users.others.map(pathOfItem), params: {claim: name, node: to, names: users.others.map(({metadata}: KubeObject): string => metadata.name).join(', ')}})
    const operated = users.workloads.filter(({operated: one}): boolean => one)
    if (operated.length) add('MOVE_OPERATED', 'blocker', named(operated))
    //Scaled to nothing, it would delete the claims of all its pods
    const drops = users.workloads.filter(({drops: one}): boolean => one)
    if (drops.length) add('MOVE_DROPS_CLAIMS', 'blocker', named(drops))
    const using: KubeObject[] = pods.filter((pod: KubeObject): boolean => !isFinished(pod) && claimsOf(pod).includes(`${namespace}/${name}`))
    if (target && using.some((pod: KubeObject): boolean => !mayRunOn(pod, target))) add('MOVE_CANNOT_RUN', 'blocker')
    //Its pods would need both nodes at once
    if (from !== to && tied.length) add('MOVE_TIED', 'blocker', {items: tied.map((one: string): { name: string, namespace: string } => ({name: one, namespace: namespace})), params: {claim: name, node: to, from: from ?? '', names: tied.join(', ')}})
    if (size !== undefined && free !== undefined && free < size) add('MOVE_NO_ROOM', 'blocker', {params: {claim: name, node: to, bytes: size, free: free}})
    const architecture = (node: string | undefined): string | undefined => nodes.find(({metadata}: KubeObject): boolean => metadata.name === node)?.status?.nodeInfo?.architecture as string | undefined
    if (from && target && architecture(from) && architecture(to) && architecture(from) !== architecture(to)) add('MOVE_ARCHITECTURE', 'warning', {params: {claim: name, node: to, from: architecture(from)!, to: architecture(to)!}})
    if (users.workloads.length) add('MOVE_STOPS', 'warning', named(users.workloads))
    if (size !== undefined && free !== undefined) add('MOVE_SIZE', 'note', {params: {claim: name, node: to, bytes: size}})
    else if (from && volume && placeOf(volume) && from !== to) add('MOVE_SIZE_UNKNOWN', 'warning')
    return finish('volume.move', `${namespace}/${name} ${volume?.metadata.uid ?? ''} ${to} ${namesOf(users.workloads)}`, findings, [
        'holdVolume', 'stopWorkloads', 'newVolume', 'copyVolume', 'compareVolume', 'bindVolume', 'startWorkloads', 'releaseVolume'
    ])
}

/**
 * The node of ours that has a volume
 */
export const nodeOf = (volume: KubeObject, names: readonly string[]): string | undefined => names.find((name: string): boolean => livesOn(volume, name))

/**
 * What Kubernetes writes on a claim about its volume: it belongs to the volume it had
 */
const OF_THE_VOLUME: RegExp = /^(pv|volume|volume\.beta)\.kubernetes\.io\//

/**
 * The claim for the new volume, until that takes the place of the old one
 * @param operation to know it again after an interruption
 */
export const claimBeside = ({metadata: {namespace}, spec}: KubeObject, name: string, node: string, operation: string): KubeObject => ({
    apiVersion: 'v1', kind: 'PersistentVolumeClaim',
    metadata: {name: name, namespace: namespace, annotations: {[CHOSEN_NODE]: node, 'k3nest.dev/operation': operation}},
    spec: {accessModes: spec!.accessModes, resources: spec!.resources, storageClassName: spec!.storageClassName, ...spec!.volumeMode ? {volumeMode: spec!.volumeMode} : {}}
})

/**
 * The claim as it was, with another volume
 */
export function claimAgain({metadata: {name, namespace, labels, annotations = {}, ownerReferences}, spec}: KubeObject, volume: string): KubeObject {
    const {dataSource, dataSourceRef, ...rest} = spec as Record<string, unknown>
    void [dataSource, dataSourceRef]
    return {
        apiVersion: 'v1', kind: 'PersistentVolumeClaim',
        metadata: {
            name: name, namespace: namespace, ...labels ? {labels: labels} : {},
            annotations: Object.fromEntries(Object.entries(annotations).filter(([key]: [string, string]): boolean => !OF_THE_VOLUME.test(key))),
            ...ownerReferences ? {ownerReferences: ownerReferences} : {}
        },
        spec: {...rest, volumeName: volume}
    } as KubeObject
}

const TAR: string = 'tar --numeric-owner --xattrs "--xattrs-include=*" --acls -S'

/**
 * The shell lines for the nodes, for root. The places are checked before: see placeOf
 * @param packed whether the way between is slow, as it is to a machine elsewhere
 */
export const readLines = (place: string, packed: boolean): string[] => ['sync', `${TAR} -C ${place} -c${packed ? 'z' : ''}f - .`]

export const emptyLines = (place: string): string[] => [`find ${place} -mindepth 1 -delete`]

export const writeLines = (place: string, packed: boolean): string[] => [...emptyLines(place), `${TAR} -C ${place} --same-owner -xp${packed ? 'z' : ''}f -`, 'sync']

/**
 * What takes room there, in bytes
 */
export const sizeLines = (place: string): string[] => [`du -s --block-size=1 ${place}`]

export const freeLines = (): string[] => ['df --block-size=1 --output=avail,size /var/lib/rancher']

/**
 * What may be filled of a disk: Kubernetes drives the pods away from a node whose disk is nearly full, and etcd may be on it
 * @param said what freeLines() print
 */
export function roomOf(said: string): number | undefined {
    const [, available, size] = said.match(/(\d+)\s+(\d+)\s*$/) ?? []
    return size ? Math.max(0, Math.floor(Number(available) - Number(size) * .1)) : undefined
}

/**
 * One line for all that is there but for the contents: kind, mode, owner, size, time, links, target and name of everything. Any write
 * changes it. The size of a directory is the business of its file system, and a socket is nothing that could be copied
 */
export const stateLines = (place: string): string[] => [
    `cd ${place}`, 'export LC_ALL=C',
    '{ find . -mindepth 1 -type d -printf "d %m %U:%G %T@ %p\\n"; find . -mindepth 1 ! -type d ! -type s -printf "%y %m %U:%G %s %T@ %n %l %p\\n"; } | sort | sha256sum'
]

/**
 * The same, with a second line for the contents of the files. It needs nothing that a small system may not have
 */
export const printLines = (place: string): string[] => [...stateLines(place), 'find . -type f -print0 | sort -z | xargs -0 -r sha256sum | sha256sum']
