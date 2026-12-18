import type {InstallState, OperationKind, OperationState, Reason, StepCode} from 'shared'

/**
 * The words for the codes of the supervisor. A parameter is written {name}. A code without words is shown with its original
 * text
 */
const REASONS: Record<string, string> = {
    //What a plan finds
    NAMES: 'new: {names}, each with {cpus} processors, {memory} MiB of memory and a disk of {disk}',
    SERVER_READY: '{node}, the server, is ready',
    SERVER_NOT_READY: '{node}, the server, does not answer now: the new nodes wait for it',
    SERVER_FAILED: '{node}, the server, is not installed: rebuild it first',
    FIRST_SERVER: 'it makes the cluster',
    WAIT_BEFORE: 'an earlier change was not completed: {kind} of {node}',
    NO_SERVER: 'there is no cluster yet: add a server first (--role server)',
    CLUSTER_LOST: '{node} is the last node: the cluster is lost with it, and all its data',
    FILES_CACHED: 'the base image and k3s {version} are in the storage',
    FILES_TO_DOWNLOAD: 'the base image or k3s {version} has to be downloaded first',
    MEMORY_OK: 'memory: {wanted} MiB wanted, {available} MiB available, {promised} MiB of them for the nodes there are',
    MEMORY_TIGHT: 'memory: {left} MiB would be left to the host, which is little ({wanted} MiB wanted, {available} MiB available, {promised} MiB of them for the nodes there are)',
    MEMORY_SHORT: 'not enough memory: {wanted} MiB wanted, {available} MiB available, {promised} MiB of them for the nodes there are, {reserve} MiB to be left to the host',
    DISK_OK: 'disk: {free} GiB free',
    DISK_TIGHT: 'disk: {free} GiB free, less than the disks may grow to: {wanted} GiB for the new nodes, {promised} GiB for the ones there are',
    DISK_SHORT: 'not enough disk: {free} GiB free, {needed} GiB needed at least',
    CPU_OK: 'processors: {wanted} wanted, {given} given, {host} in the host',
    CPU_TIGHT: 'processors: {wanted} wanted and {given} given, more than twice the {host} of the host',
    CPU_SHORT: 'more processors for a node than the host has: {host}',
    NO_KVM: 'without /dev/kvm the nodes run on software emulation, which is much slower',
    ONLY_SERVER: '{node} is the only server: without it there is no cluster',
    NODE_BUSY: '{node} has an operation that is not over: {kind} ({operation})',
    NOT_IN_CLUSTER: '{node} is not in the cluster: nothing runs on it',
    JOINED_LATER: 'the installation of {node} has failed, but it has joined the cluster since',
    SERVER_API_SILENT: 'a server can only be taken while the API answers: it has to leave etcd first',
    API_DOWN: 'the Kubernetes API does not answer: what runs on {node} is not known, is not moved away, and is lost',
    NODE_SILENT: '{node} does not answer to Kubernetes: its pods cannot be moved away, they end with it',
    PODS_MOVE: '{count} pod(s) are evicted, and made again by their controllers',
    PODS_STAY: '{count} pod(s) of DaemonSets or static ones end with the node',
    PODS_UNMANAGED: '{count} pod(s) are lost: nothing makes them again',
    PODS_SCRATCH: '{count} pod(s) lose what they keep in temporary directories (emptyDir)',
    PODS_WITHOUT_ROOM: '{count} pod(s) have to wait: no other node can take them now',
    VOLUMES_LOST: 'the data of {count} volume(s) is lost: it is on the disk of {node} only',
    CLAIMS_RENEWED: '{count} claim(s) of an operator are deleted too, as the same resource still has other volumes: the operator can then make the instances again',
    CLAIMS_STAY: '{count} claim(s) stay, and pods that use them cannot start: to start again with an empty volume, delete the claim and the pod',
    VOLUMES_LEFT: '{count} volume(s) can no longer be reached from the cluster: their data stays on {node}, and their claims stay too',
    BUDGET_BLOCKS: '{count} PodDisruptionBudget(s) allow no pod to be moved now: it will be waited for',
    BUDGETS_OVERLAP: '{count} pod(s) have more than one PodDisruptionBudget: Kubernetes refuses to move them',
    MACHINE_KEEPS: 'what k3nest installed on {node} stays there: to add the machine again, uninstall it there first',
    EXTERNAL_NO_REBUILD: '{node} is an external machine, which is not rebuilt: remove it, then add it again',
    VOLUME: '{size}, used by: {usedBy}',
    BUDGET: '{ready} ready, {needed} needed',
    //What an operation waits for
    WAIT_QUEUED: 'waits for another operation to be over: {kind} ({operation})',
    WAIT_SERVER: 'waits for {node}, the server, whose installation has failed: rebuild it',
    WAIT_API: 'waits for the Kubernetes API, which does not answer',
    WAIT_BUDGET: 'waits: the PodDisruptionBudgets do not allow these pods to be moved: {pods}. "force" deletes them all the same',
    WAIT_PODS: 'waits: these pods have not ended yet: {pods}. "force" leaves them behind, to end with the node',
    WAIT_MOVE_START: 'waits: the data is on the new node, but these are not ready: {names}. "force" deletes the data on the former node',
    WAIT_NEW_LOSSES: 'waits: this would be lost too, and was not in the plan: {losses}. "force" accepts it',
    //What went wrong
    E_INTERRUPTED: 'it was interrupted by the end of the supervisor',
    E_CANCELLED: 'it was cancelled',
    E_DISK_GONE: 'its disk is gone',
    E_NOT_INSTALLED: 'it is not installed',
    E_LEFT_OUT: 'the cluster was recovered on {node}, without this server'
}

export const KINDS: Record<OperationKind, string> = {
    'node.add': 'add',
    'node.join': 'add an external machine',
    'node.remove': 'remove',
    'node.rebuild': 'rebuild',
    'node.role': 'change the role',
    'node.resize': 'change the size',
    'node.drain': 'drain',
    'node.start': 'start',
    'cluster.recover': 'recover the cluster on this server',
    'headscale.install': 'install headscale',
    'volume.move': 'move a volume'
}

export const STEPS: Record<StepCode, string> = {
    k3sFiles: 'get the files of k3s',
    prepare: 'make the disk',
    start: 'start the machine',
    reach: 'wait until it answers',
    copy: 'copy k3s',
    waitServer: 'wait for the server',
    install: 'install k3s',
    waitReady: 'wait until it is ready',
    sync: 'write the disk',
    cordon: 'let no new pod onto it',
    drain: 'move the pods away',
    powerOff: 'power off',
    leaveCluster: 'leave the cluster',
    deleteDisk: 'delete the disk',
    forget: 'forget it',
    access: 'make the access account',
    tailnet: 'join the network',
    podTest: 'let pods reach each other',
    leaveTailnet: 'leave the network',
    leaveEtcd: 'leave etcd',
    switchRole: 'change the role',
    resize: 'change the size',
    stopServers: 'stop the other servers',
    resetEtcd: 'reset the members of etcd',
    hostCopy: 'copy headscale',
    hostInstall: 'install headscale',
    hostJoin: 'join the network',
    holdVolume: 'keep the old volume',
    stopWorkloads: 'stop the workloads',
    newVolume: 'make the new volume',
    copyVolume: 'copy the data',
    compareVolume: 'compare the data',
    bindVolume: 'bind the new volume',
    startWorkloads: 'start the workloads',
    releaseVolume: 'delete the old volume'
}

export const STATES: Record<OperationState, string> = {
    queued: 'queued',
    running: 'running',
    waiting: 'waiting',
    interrupted: 'interrupted',
    cancelling: 'going back',
    succeeded: 'done',
    failed: 'failed',
    cancelled: 'cancelled'
}

export const INSTALLATIONS: Record<InstallState, string> = {
    waiting: 'waiting',
    copying: 'copying k3s',
    waitingForServer: 'waiting for the server',
    installing: 'installing',
    installed: 'installed',
    failed: 'failed'
}

/**
 * A reason in words
 * @param reason
 */
export function textOf({code, params = {}, raw}: Reason): string {
    const words: string | undefined = REASONS[code]
    if (words) return words.replace(/\{(\w+)}/g, (placeholder: string, name: string): string => String(params[name] ?? placeholder))
    return raw ?? code
}
