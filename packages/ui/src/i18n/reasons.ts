import type {Reason} from 'shared'
import type {ReasonCode} from 'shared/health'
import {now} from '../lib/clock'
import {CODES_EN, CODES_ZH} from './codes'
import type {Format} from './format'
import {NODE_REASONS_EN, NODE_REASONS_ZH} from './nodeReasons'
import {violationsEn, violationsOf, violationsZh} from './podSecurity'

type Params = Record<string, string | number | undefined>

/**
 * The words for a reason: short, as they stand on a tile. Whether the workload still serves is said beside them
 */
type Say = (params: Params, format: Format) => string

export interface Texts {
    text(reason: Reason, words: { format: Format }): string
}

const ago = (at: string | number | undefined, format: Format): string => at === undefined ? '' : format.ago(now() - Date.parse(String(at)))

const KINDS_OF_ROUTES: Readonly<Record<string, string>> = {HTTPRoute: 'HTTP', GRPCRoute: 'gRPC', TLSRoute: 'TLS', TCPRoute: 'TCP', UDPRoute: 'UDP'}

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

/**
 * Warnings of Kubernetes that no judgement has a name for, by the name Kubernetes gives them. The others are told by that name
 */
const EVENTS_EN: Readonly<Record<string, string>> = {
    Rebooted: 'Node was rebooted', SystemOOM: 'Node ran out of memory, a process was killed', EvictionThresholdMet: 'Node runs short and evicts pods', FreeDiskSpaceFailed: 'Disk still short of space after unused images were removed',
    ImageGCFailed: 'Unused images could not be removed', InvalidDiskCapacity: 'Capacity of the image file system is not known', CheckLimitsForResolvConf: 'DNS settings of the node exceed the limit',
    NodeNotReady: 'Its node is not ready', Failed: 'Container cannot be created or started', NetworkNotReady: 'Network of its node is not ready', FailedToRetrieveImagePullSecret: 'Image pull secret cannot be read',
    DNSConfigForming: 'DNS settings exceed the limit, some are ignored', FailedKillPod: 'Pod cannot be ended', FailedPostStartHook: 'PostStart hook failed', FailedPreStopHook: 'PreStop hook failed', FailedSync: 'State of the pod cannot be read',
    OutOfcpu: 'Refused by its node, which ran short', OutOfmemory: 'Refused by its node, which ran short', OutOfpods: 'Refused by its node, which ran short', 'OutOfephemeral-storage': 'Refused by its node, which ran short', UnexpectedAdmissionError: 'Refused by its node'
}

const EVENTS_ZH: Readonly<Record<string, string>> = {
    Rebooted: '节点已重启', SystemOOM: '节点内存耗尽，有进程被终止', EvictionThresholdMet: '节点资源不足，正在驱逐容器组', FreeDiskSpaceFailed: '清理未使用的镜像后磁盘空间仍不足',
    ImageGCFailed: '未使用的镜像清理失败', InvalidDiskCapacity: '无法获取镜像文件系统的容量', CheckLimitsForResolvConf: '节点的 DNS 配置超出限制',
    NodeNotReady: '所在节点未就绪', Failed: '容器创建或启动失败', NetworkNotReady: '节点的容器网络未就绪', FailedToRetrieveImagePullSecret: '无法获取镜像拉取凭据',
    DNSConfigForming: 'DNS 配置超出限制，部分未生效', FailedKillPod: '容器组终止失败', FailedPostStartHook: 'PostStart 回调执行失败', FailedPreStopHook: 'PreStop 回调执行失败', FailedSync: '无法获取容器组状态',
    OutOfcpu: '节点资源不足，拒绝运行该容器组', OutOfmemory: '节点资源不足，拒绝运行该容器组', OutOfpods: '节点资源不足，拒绝运行该容器组', 'OutOfephemeral-storage': '节点资源不足，拒绝运行该容器组', UnexpectedAdmissionError: '节点拒绝运行该容器组'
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
    podsForbidden: ({what}) => `Against the security limit of the namespace: ${violationsEn(violationsOf(what))}`,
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
    noIngressClass: ({class: name}) => name ? `No ingress controller for the class ${name}` : 'No ingress controller takes it',
    redirectMissing: ({namespace, name}) => `Has no effect: the Middleware ${namespace}/${name} that redirects to HTTPS does not exist`,
    routeRefused: ({cause}) => of({notAllowed: 'The Gateway takes no routes from this namespace', host: 'The Gateway has no listener for this host', listener: 'The Gateway has no such listener'}, cause, 'The Gateway does not take the route'),
    routeKindUntaken: ({gateway, kind}) => `Has no effect: no listener for it (Gateway ${gateway}, ${KINDS_OF_ROUTES[String(kind)] ?? kind} route)`,
    routeUntaken: ({gateway}) => gateway ? `Has no effect: Gateway ${gateway} does not exist or is not ready` : 'Has no effect: no Gateway is named',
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
    event: ({reason}) => EVENTS_EN[String(reason)] ?? String(reason ?? 'Warning')
}, NODE_REASONS_EN, CODES_EN)

export const REASONS_ZH: Texts = catalogue({
    imagePullFailed: ({cause}) => of({
        notFound: '镜像不存在', denied: '无权拉取镜像', unreachable: '无法连接镜像仓库', certificate: '镜像仓库证书不受信任', rateLimited: '镜像拉取次数超出限制',
        platform: '镜像不支持当前 CPU 架构', notPresent: '节点上不存在该镜像'
    }, cause, '镜像拉取失败'),
    imageNameInvalid: () => '镜像名称无效',
    configMissing: ({kind, name, key}) => key ? `${kind} ${name} 中缺少键 ${key}` : `缺少 ${kind}${name ? ` ${name}` : ''}`,
    outOfMemory: ({limit, at}, format) => `内存超出限制${limit ? `（${limit}）` : ''}${at ? `，${ago(at, format)}` : ''}`,
    crashLoop: ({exitCode, restarts}) => `容器反复崩溃${exitCode === undefined ? '' : `，退出码 ${exitCode}`}${restarts ? `，共 ${restarts} 次` : ''}`,
    initFailed: ({container, exitCode}) => `初始化容器 ${container} 执行失败${exitCode === undefined ? '' : `，退出码 ${exitCode}`}`,
    containerNotCreated: () => '容器创建失败',
    containerNotStarted: () => '容器启动失败',
    claimNotBound: () => '存储卷尚未就绪',
    unschedulable: ({cause}) => of({
        cpu: '节点 CPU 资源不足', memory: '节点内存资源不足', pods: '节点容器组数量已达上限', ports: '所需端口在所有节点上均被占用', selector: '没有满足调度条件的节点', taint: '所有节点均存在无法容忍的污点',
        cordoned: '所有节点均不可调度', volume: '所需存储卷位于其他节点'
    }, cause, '没有可调度的节点'),
    sandboxFailed: () => '容器组网络创建失败',
    mountFailed: ({volume}) => `存储卷${volume ? ` ${volume} ` : ''}挂载失败`,
    probeFailing: () => '健康检查未通过',
    cannotEnd: ({node}) => `容器组无法终止${node ? `（${node}）` : ''}`,
    restarted: ({restarts, at}, format) => `共重启 ${restarts} 次，最近一次为 ${ago(at, format)}`,
    memoryNearLimit: ({percent}) => `内存用量已达限制的 ${percent}%`,
    quotaReached: ({quota}) => `资源配额 ${quota} 已用尽`,
    podsForbidden: ({what}) => `不符合命名空间的容器组安全限制：${violationsZh(violationsOf(what))}`,
    podsRefused: () => '容器组创建请求被拒绝',
    rolloutStuck: ({updated, wanted}) => `更新停滞，已更新 ${updated}/${wanted ?? '?'}`,
    noneRunning: () => '无可用容器组',
    partlyRunning: () => '可用容器组少于期望数量',
    noStatus: () => '等待 Kubernetes 处理',
    jobFailed: ({cause}) => of({tries: '任务失败，重试次数已用尽', deadline: '任务执行超时'}, cause, '任务失败'),
    lastRunFailed: ({at}, format) => `上次运行失败，${ago(at, format)}`,
    retrying: ({failed}) => `第 ${Number(failed) + 1} 次尝试`,
    nodeLost: ({node}) => node ? `${node} 无响应` : '无响应',
    nodeNotReady: ({node}) => node ? `${node} 未就绪` : '未就绪',
    nodePressure: ({node, resource}) => `${node ? `${node} 的` : ''}${of({memory: '内存', disk: '磁盘', processes: '可用进程数'}, resource, '资源')}不足`,
    claimLost: () => '存储卷及其数据已丢失',
    provisioningFailed: () => '存储卷创建失败',
    claimPending: () => '正在创建存储卷',
    waitingForConsumer: () => '等待首个容器组使用',
    serviceMissing: ({service}) => `Service ${service} 不存在`,
    portMissing: ({service, port}) => `Service ${service} 未定义端口 ${port}`,
    noIngressClass: ({class: name}) => name ? `入口类 ${name} 不存在，应用路由不生效` : '没有可用的入口控制器，应用路由不生效',
    redirectMissing: ({namespace, name}) => `跳转到 HTTPS 所需的 Middleware ${namespace}/${name} 不存在，应用路由不生效`,
    routeRefused: ({cause}) => of({notAllowed: '网关不接受该命名空间的路由', host: '网关未开放该域名', listener: '网关中没有路由指定的监听器'}, cause, '网关未接受该路由'),
    routeKindUntaken: ({gateway, kind}) => `路由不生效：无适用的监听器（网关 ${gateway}，${KINDS_OF_ROUTES[String(kind)] ?? kind} 路由）`,
    routeUntaken: ({gateway}) => gateway ? `路由不生效：网关不可用（${gateway} 不存在或未就绪）` : '路由不生效：未指定网关',
    serviceMatchesNothing: ({service}) => `Service ${service} 未匹配到容器组`,
    backendsUnknown: () => '后端状态未知',
    balancerDown: ({ready, wanted}) => `端口仅在 ${ready}/${wanted} 个节点上可用`,
    scheduling: () => '等待调度',
    preparing: () => '正在准备存储卷和网络',
    pulling: () => '正在拉取镜像',
    initializing: ({step, steps}) => `正在初始化 ${step}/${steps}`,
    starting: () => '正在启动',
    updating: ({updated, wanted}) => `正在更新，已完成 ${updated}/${wanted ?? '?'}`,
    running: () => '运行中',
    terminating: () => '正在终止',
    nodeJoining: ({node}) => `${node} 正在加入集群`,
    stopped: () => '副本数为 0',
    fitsNoNode: () => '没有匹配的节点',
    suspended: () => '已暂停',
    cordoned: () => '不可调度',
    completed: () => '已完成',
    evicted: () => '因节点资源不足被驱逐',
    podFailed: ({exitCode}) => `异常退出${exitCode === undefined ? '' : `，退出码 ${exitCode}`}`,
    event: ({reason}) => EVENTS_ZH[String(reason)] ?? String(reason ?? '警告')
}, NODE_REASONS_ZH, CODES_ZH)
