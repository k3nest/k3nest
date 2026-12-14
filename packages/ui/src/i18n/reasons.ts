import type {Reason} from 'shared'
import type {ReasonCode} from 'shared/health'
import {now} from '../lib/clock'
import {CODES_EN, CODES_ZH} from './codes'
import type {Format} from './format'
import {NODE_REASONS_EN, NODE_REASONS_ZH} from './nodeReasons'

type Params = Record<string, string | number | undefined>

/**
 * The words for a reason: short, as they stand on a tile. Whether the workload still serves is said beside them
 */
type Say = (params: Params, format: Format) => string

export interface Texts {
    text(reason: Reason, words: { format: Format }): string
}

const ago = (at: string | number | undefined, format: Format): string => at === undefined ? '' : format.ago(now() - Date.parse(String(at)))

const of = (words: Record<string, string>, key: string | number | undefined, otherwise: string): string => words[String(key)] ?? otherwise

/**
 * A reason this UI does not know yet is told by its code, and its original text: never silence
 */
function catalogue(cluster: Record<ReasonCode, Say>, nodes: Record<string, Say>, codes: Record<string, Say>): Texts {
    const say: Record<string, Say | undefined> = {...nodes, ...codes, ...cluster}
    return {
        text: (reason: Reason, {format}: { format: Format }) => {
            const known: Say | undefined = say[reason.code]
            return known ? known(reason.params ?? {}, format) : reason.raw ?? reason.code
        }
    }
}

export const REASONS_EN: Texts = catalogue({
    imagePullFailed: ({cause}) => of({
        notFound: 'Image not found', denied: 'Image: access denied', unreachable: 'Image: registry not reachable', certificate: 'Image: certificate not trusted', rateLimited: 'Image: too many pulls',
        platform: 'Image not made for this CPU', notPresent: 'Image is not on the node'
    }, cause, 'Image cannot be pulled'),
    imageNameInvalid: () => 'Image name is not valid',
    configMissing: ({kind, name, key}) => `${kind}${name ? ` ${name}` : ''} ${key ? `has no key ${key}` : 'does not exist'}`,
    outOfMemory: ({limit, at}, format) => `Out of memory${limit ? ` (${limit})` : ''}${at ? `, ${ago(at, format)}` : ''}`,
    crashLoop: ({exitCode, restarts}) => `Crashes again and again${exitCode === undefined ? '' : `, exit ${exitCode}`}${restarts ? `, ${restarts} restarts` : ''}`,
    initFailed: ({container, exitCode}) => `Init container ${container} fails${exitCode === undefined ? '' : `, exit ${exitCode}`}`,
    containerNotCreated: () => 'Container cannot be created',
    containerNotStarted: () => 'Container cannot be started',
    claimNotBound: () => 'Its volume is not there',
    unschedulable: ({cause}) => of({
        cpu: 'No node has enough CPU', memory: 'No node has enough memory', pods: 'No node takes more pods', ports: 'Port taken on every node', selector: 'No node fits its rules', taint: 'Every node is closed to it',
        cordoned: 'No node takes new pods', volume: 'Its volume is on another node'
    }, cause, 'No node takes it'),
    sandboxFailed: () => 'The network of the pod could not be set up',
    mountFailed: ({volume}) => `Volume${volume ? ` ${volume}` : ''} cannot be mounted`,
    probeFailing: () => 'Health check does not pass',
    cannotEnd: ({node}) => `A pod cannot end${node ? ` on ${node}` : ''}`,
    restarted: ({restarts, at}, format) => `Restarted ${restarts} times, last ${ago(at, format)}`,
    memoryNearLimit: ({percent}) => `Memory at ${percent} % of its limit`,
    quotaReached: ({quota}) => `Quota ${quota} is used up`,
    podsRefused: () => 'Pods are refused',
    rolloutStuck: ({updated, wanted}) => `Rollout is stuck at ${updated}/${wanted ?? '?'}`,
    noneRunning: () => 'No pod serves',
    partlyRunning: () => 'Fewer pods than wanted',
    noStatus: () => 'Kubernetes has not looked at it',
    jobFailed: ({cause}) => of({tries: 'Job failed, too many tries', deadline: 'Job took too long'}, cause, 'Job failed'),
    lastRunFailed: ({at}, format) => `Last run failed, ${ago(at, format)}`,
    retrying: ({failed}) => `Try ${Number(failed) + 1} is running`,
    //Without its name where that stands beside it
    nodeLost: ({node}) => node ? `${node} is lost` : 'Lost',
    nodeNotReady: ({node}) => node ? `${node} is not ready` : 'Not ready',
    nodePressure: ({node, resource}) => `${node ? `${node} runs` : 'Runs'} short of ${of({memory: 'memory', disk: 'disk', processes: 'processes'}, resource, 'room')}`,
    claimLost: () => 'The volume and its data are gone',
    provisioningFailed: () => 'The volume cannot be made',
    claimPending: () => 'The volume is being made',
    waitingForConsumer: () => 'Waits for its first user',
    serviceMissing: ({service}) => `Service ${service} does not exist`,
    portMissing: ({service, port}) => `Service ${service} has no port ${port}`,
    serviceMatchesNothing: ({service}) => `Service ${service} fits no pod`,
    backendsUnknown: () => 'What answers behind it is not known',
    balancerDown: ({ready, wanted}) => `Port is open on ${ready}/${wanted} nodes`,
    scheduling: () => 'Waits for a node',
    preparing: () => 'Volumes and network are made ready',
    pulling: () => 'Image is being pulled',
    initializing: ({step, steps}) => `Init container ${step}/${steps}`,
    starting: () => 'Starting',
    updating: ({updated, wanted}) => `Updating, ${updated} of ${wanted ?? '?'} new`,
    running: () => 'Running',
    terminating: () => 'Ending',
    nodeJoining: ({node}) => `${node} is joining`,
    stopped: () => 'Scaled to 0',
    fitsNoNode: () => 'Meant for no node',
    suspended: () => 'Suspended',
    cordoned: () => 'Takes no new pods',
    completed: () => 'Completed',
    evicted: () => 'Evicted, its node ran short',
    podFailed: ({exitCode}) => `Ended with an error${exitCode === undefined ? '' : `, exit ${exitCode}`}`,
    event: ({reason}) => String(reason ?? 'Warning')
}, NODE_REASONS_EN, CODES_EN)

export const REASONS_ZH: Texts = catalogue({
    imagePullFailed: ({cause}) => of({
        notFound: '镜像不存在', denied: '没有权限拉取镜像', unreachable: '连不上镜像仓库', certificate: '镜像仓库证书不受信任', rateLimited: '镜像拉取次数超限',
        platform: '镜像不支持这种 CPU', notPresent: '节点上没有这个镜像'
    }, cause, '镜像拉取失败'),
    imageNameInvalid: () => '镜像名称无效',
    configMissing: ({kind, name, key}) => key ? `${kind} ${name} 里没有 ${key}` : `缺少 ${kind}${name ? ` ${name}` : ''}`,
    outOfMemory: ({limit, at}, format) => `内存超限${limit ? `（${limit}）` : ''}${at ? `，${ago(at, format)}` : ''}`,
    crashLoop: ({exitCode, restarts}) => `反复崩溃${exitCode === undefined ? '' : `，退出码 ${exitCode}`}${restarts ? `，共 ${restarts} 次` : ''}`,
    initFailed: ({container, exitCode}) => `初始化容器 ${container} 失败${exitCode === undefined ? '' : `，退出码 ${exitCode}`}`,
    containerNotCreated: () => '容器创建不了',
    containerNotStarted: () => '容器启动不了',
    claimNotBound: () => '存储卷还没有准备好',
    unschedulable: ({cause}) => of({
        cpu: '没有节点有足够的 CPU', memory: '没有节点有足够的内存', pods: '节点上的容器组已满', ports: '端口在所有节点上都被占用', selector: '没有节点符合它的条件', taint: '所有节点都有污点',
        cordoned: '没有节点接收新容器组', volume: '存储卷在另一个节点上'
    }, cause, '没有节点放得下'),
    sandboxFailed: () => '容器组的网络没有建好',
    mountFailed: ({volume}) => `存储卷${volume ? ` ${volume} ` : ''}挂载失败`,
    probeFailing: () => '健康检查没有通过',
    cannotEnd: ({node}) => `有容器组结束不了${node ? `（${node}）` : ''}`,
    restarted: ({restarts, at}, format) => `共重启 ${restarts} 次，上次 ${ago(at, format)}`,
    memoryNearLimit: ({percent}) => `内存已用到上限的 ${percent}%`,
    quotaReached: ({quota}) => `配额 ${quota} 已用完`,
    podsRefused: () => '容器组被拒绝创建',
    rolloutStuck: ({updated, wanted}) => `更新卡住了，停在 ${updated}/${wanted ?? '?'}`,
    noneRunning: () => '没有容器组在服务',
    partlyRunning: () => '运行中的容器组少于期望',
    noStatus: () => 'Kubernetes 还没有处理它',
    jobFailed: ({cause}) => of({tries: '任务失败，重试次数用完', deadline: '任务超时'}, cause, '任务失败'),
    lastRunFailed: ({at}, format) => `上次运行失败，${ago(at, format)}`,
    retrying: ({failed}) => `第 ${Number(failed) + 1} 次尝试`,
    nodeLost: ({node}) => node ? `${node} 失联` : '失联',
    nodeNotReady: ({node}) => node ? `${node} 未就绪` : '未就绪',
    nodePressure: ({node, resource}) => `${node ? `${node} 的` : ''}${of({memory: '内存', disk: '磁盘', processes: '进程数'}, resource, '资源')}不足`,
    claimLost: () => '存储卷和数据都不在了',
    provisioningFailed: () => '存储卷创建失败',
    claimPending: () => '正在创建存储卷',
    waitingForConsumer: () => '等第一个使用者',
    serviceMissing: ({service}) => `Service ${service} 不存在`,
    portMissing: ({service, port}) => `Service ${service} 没有端口 ${port}`,
    serviceMatchesNothing: ({service}) => `Service ${service} 没有匹配的容器组`,
    backendsUnknown: () => '不知道后面有没有东西在应答',
    balancerDown: ({ready, wanted}) => `端口只在 ${ready}/${wanted} 个节点上打开`,
    scheduling: () => '等待调度',
    preparing: () => '正在准备存储卷和网络',
    pulling: () => '正在拉取镜像',
    initializing: ({step, steps}) => `初始化 ${step}/${steps}`,
    starting: () => '启动中',
    updating: ({updated, wanted}) => `更新中，已换 ${updated}/${wanted ?? '?'}`,
    running: () => '运行中',
    terminating: () => '正在结束',
    nodeJoining: ({node}) => `${node} 正在加入`,
    stopped: () => '副本数为 0',
    fitsNoNode: () => '没有适合它的节点',
    suspended: () => '已暂停',
    cordoned: () => '已停止调度',
    completed: () => '已完成',
    evicted: () => '节点资源不足，被驱逐',
    podFailed: ({exitCode}) => `出错结束${exitCode === undefined ? '' : `，退出码 ${exitCode}`}`,
    event: ({reason}) => String(reason ?? '告警')
}, NODE_REASONS_ZH, CODES_ZH)
