import type {KubeObject} from 'shared/health'

/**
 * The storage drivers the page Storage installs, from the repositories Helm begins with. Their images come through the image cache
 * of the container. Both were tried on our nodes, which need nothing installed for them (2026-12-15)
 */
export type DriverName = 'nfs' | 'smb' | 'longhorn'

/**
 * Those whose storage classes the page makes: Longhorn brings its own
 */
export type ClassDriver = 'nfs' | 'smb'

export interface Driver {
    name: DriverName
    /**
     * The CSIDriver it makes, by which it is known to be there, and which storage classes name as their provisioner
     */
    provisioner: string
    chart: string
    namespace: string
    /**
     * What its chart is given on a cluster of so many nodes, where its defaults do not fit
     */
    values?: (nodes: number) => string
    /**
     * The parameters of its VolumeSnapshotClass, where it takes snapshots: SMB and local-path take none
     */
    snapshots?: Record<string, string>
    /**
     * A claim restored from a snapshot has to be as large as the snapshot, neither smaller nor larger
     */
    exact?: true
}

export const DRIVERS: readonly Driver[] = [
    {name: 'nfs', provisioner: 'nfs.csi.k8s.io', chart: 'csi-driver-nfs/csi-driver-nfs', namespace: 'kube-system', snapshots: {}},
    {name: 'smb', provisioner: 'smb.csi.k8s.io', chart: 'csi-driver-smb/csi-driver-smb', namespace: 'kube-system'},
    //The nodes get what it needs of the system from the supervisor (iSCSI, multipathd). Its defaults are for three nodes and more,
    //and it would make its class the default beside local-path
    //Its snapshots stay beside the volume; type bak would copy them to a backup target
    {name: 'longhorn', provisioner: 'driver.longhorn.io', chart: 'longhorn/longhorn', namespace: 'longhorn-system', values: longhornValues, snapshots: {type: 'snap'}, exact: true}
]

/**
 * As many copies of each volume as there are nodes, three at most, as many global managers, one of each other part, and its
 * class not the default
 * @param nodes
 */
export function longhornValues(nodes: number): string {
    const copies: number = Math.max(1, Math.min(3, nodes))
    return [
        'persistence:', '  defaultClass: false', `  defaultClassReplicaCount: ${copies}`,
        'defaultSettings:', `  defaultReplicaCount: ${copies}`,
        'csi:', '  attacherReplicaCount: 1', '  provisionerReplicaCount: 1', '  resizerReplicaCount: 1', '  snapshotterReplicaCount: 1',
        'longhornUI:', '  replicas: 1',
        //One leader and warm standbys: one on each node is enough
        'longhornGlobalManager:', `  replicas: ${copies}`, ''
    ].join('\n')
}

/**
 * The provisioner of k3s itself: a directory on the node of the pod
 */
export const LOCAL_PATH: string = 'rancher.io/local-path'

const USUAL: string = 'storageclass.kubernetes.io/is-default-class'

export const isDefaultStorageClass = ({metadata}: KubeObject): boolean => metadata.annotations?.[USUAL] === 'true'

/**
 * The same class, with or without being the one of the claims that name none
 */
export function withDefault(one: KubeObject, yes: boolean): KubeObject {
    const {[USUAL]: _before, ...annotations} = one.metadata.annotations ?? {}
    return {...one, metadata: {...one.metadata, annotations: {...annotations, ...yes ? {[USUAL]: 'true'} : {}}}}
}

export type NfsVersion = '3' | '4.0' | '4.1' | '4.2'

export const NFS_VERSIONS: readonly NfsVersion[] = ['4.1', '4.2', '4.0', '3']

/**
 * What the form for a new storage class holds
 */
export interface ClassDraft {
    name: string
    driver: ClassDriver
    server: string
    share: string
    version: NfsVersion
    /**
     * //server/share
     */
    source: string
    user: string
    password: string
    reclaim: 'Delete' | 'Retain'
    expansion: boolean
    usual: boolean
}

export const newClass = (driver: ClassDriver): ClassDraft => ({name: '', driver, server: '', share: '/', version: '4.1', source: '', user: '', password: '', reclaim: 'Delete', expansion: true, usual: false})

const NAME: RegExp = /^(?=.{1,63}$)[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/
const HOST: RegExp = /^(?=.{1,253}$)[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*$|^\d{1,3}(\.\d{1,3}){3}$/
const PATH: RegExp = /^\/[^\s,]*$/
const SOURCE: RegExp = /^\/\/[A-Za-z0-9.-]+\/[^\s,]+$/

export type ClassField = 'name' | 'server' | 'share' | 'source' | 'user'

/**
 * What is wrong in the form, field by field
 */
export function classProblems(draft: ClassDraft): Partial<Record<ClassField, true>> {
    const problems: Partial<Record<ClassField, true>> = {}
    if (!NAME.test(draft.name.trim())) problems.name = true
    if (draft.driver === 'nfs') {
        if (!HOST.test(draft.server.trim())) problems.server = true
        if (!PATH.test(draft.share.trim())) problems.share = true
    } else {
        if (!SOURCE.test(draft.source.trim())) problems.source = true
        if (!draft.user.trim() || !draft.password) problems.user = true
    }
    return problems
}

/**
 * Where the password of an SMB class is kept: beside the driver, where only administrators read
 */
export const credentialsOf = (draft: ClassDraft): { name: string, namespace: string } => ({name: `${draft.name.trim()}-smb`, namespace: 'kube-system'})

/**
 * The objects of a new class: the class, and for SMB first the Secret it names. The password stands in the Secret only
 */
export function classObjects(draft: ClassDraft): { secret?: KubeObject, storageClass: KubeObject } {
    const name: string = draft.name.trim()
    const driver: Driver = DRIVERS.find((one: Driver) => one.name === draft.driver)!
    const common = {
        apiVersion: 'storage.k8s.io/v1', kind: 'StorageClass',
        metadata: {name, ...draft.usual ? {annotations: {[USUAL]: 'true'}} : {}},
        provisioner: driver.provisioner,
        reclaimPolicy: draft.reclaim,
        //Network storage can be reached from every node: there is no node to wait for
        volumeBindingMode: 'Immediate',
        allowVolumeExpansion: draft.expansion
    }
    if (draft.driver === 'nfs') {
        return {storageClass: {...common, parameters: {server: draft.server.trim(), share: draft.share.trim()}, mountOptions: [`nfsvers=${draft.version}`]} as KubeObject}
    }
    const {name: secret, namespace} = credentialsOf(draft)
    return {
        secret: {apiVersion: 'v1', kind: 'Secret', metadata: {name: secret, namespace}, type: 'Opaque', stringData: {username: draft.user.trim(), password: draft.password}} as KubeObject,
        storageClass: {
            ...common,
            parameters: {
                source: draft.source.trim(),
                'csi.storage.k8s.io/provisioner-secret-name': secret, 'csi.storage.k8s.io/provisioner-secret-namespace': namespace,
                'csi.storage.k8s.io/node-stage-secret-name': secret, 'csi.storage.k8s.io/node-stage-secret-namespace': namespace
            },
            //Everybody in the pod may write, as SMB knows no owners of Linux
            mountOptions: ['dir_mode=0777', 'file_mode=0777', 'noperm', 'mfsymlinks', 'cache=strict', 'noserverino']
        } as KubeObject
    }
}
