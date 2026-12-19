import type {NodeRole, Role} from 'shared'
import type {GatewayState, LayerColumn} from 'shared/health'
import type {HelmAct, HelmStatus} from 'shared/helm'
import type {Barrier} from '../storage/claims.ts'
import type {SnapshotState} from '../storage/snapshots.ts'
import type {Messages} from './en'
import type {SecurityLevel} from 'shared/security'
import {violationsZh} from './podSecurity.ts'

/**
 * The roles of the nodes, in the terms of Kubernetes: k3s calls them server and agent
 */
const ROLES: Readonly<Record<NodeRole, string>> = {server: '控制平面节点', agent: '工作节点'}

/**
 * Everything the UI says in Chinese: formal and short, in the terms of the Chinese documentation of Kubernetes
 */
export const zh: Messages = {
    mark: {failed: '异常', warning: '警告', unknown: '未知', progress: '进行中', ok: '正常', idle: '已停止'},
    kind: {Deployment: '部署', StatefulSet: '有状态副本集', DaemonSet: '守护进程集', CronJob: '定时任务', Job: '任务'},
    kindShort: {Deployment: '部署', StatefulSet: '有状态', DaemonSet: '守护进程', CronJob: '定时任务', Job: '任务'},
    layer: {gateway: '网关层', web: '展现层', service: '服务层', middleware: '中间件', persistence: '持久层', monitoring: '监控', cloud: '外部通道', task: '任务', other: '默认分层'},
    grouping: {layer: '分层', application: '应用', kind: '类型'},
    groupingNote: {layer: '按架构层次自上而下排列', application: '按应用标签归类', kind: '按工作负载类型归类'},
    density: {tiles: '标准', compact: '紧凑', folded: '折叠'},
    densityNote: {tiles: '每项两行，适用于 60 项以内', compact: '每项一行，适用于 150 项以内', folded: '每组一行，异常项始终显示'},
    serving: {
        some: (ready: number, wanted: number) => `可用副本 ${ready}/${wanted}`,
        none: '无可用副本'
    },
    role: {viewer: '只读用户', operator: '操作员', administrator: '管理员'},
    action: {
        change: '更改', copy: '复制工作负载', export: '导出', logs: '日志', rollback: '回滚', restart: '重启', events: '事件', node: '节点', storage: '存储', open: '查看详情', more: '更多', close: '关闭', cancel: '取消', done: '完成',
        less: '收起', copyName: '复制名称', copied: '名称已复制', edit: '编辑', pause: '暂停更新', resume: '恢复更新', autoscale: '自动伸缩', remove: '删除', image: '调整镜像版本', scale: '调整副本数', start: '启动', layer: '调整分层',
        logsOf: (name: string) => `${name} 的日志`,
        moreOf: (name: string) => `${name} 的更多操作`
    },
    place: {
        overview: '概要', workloads: '工作负载', pods: '容器组', services: '服务与路由', scalers: '自动伸缩', config: '配置', storage: '存储卷声明', events: '事件', cluster: '集群概览', volumes: '存储', kinds: '集群资源', helm: 'Helm', network: '网络', customs: '自定义资源', addons: '扩展组件', credentials: '连接凭据', users: '用户与权限',
        nodes: '节点', activity: '操作记录', settings: '设置', resources: '资源', search: '搜索'
    },
    sub: {
        Deployment: '部署', StatefulSet: '有状态副本集', DaemonSet: '守护进程集', CronJob: '定时任务', Job: '任务', Other: '其他类型',
        nodeList: '集群结构', tailnet: '外部节点网络',
        ingressClasses: '入口类', gateways: '网关', ports: '端口占用', drivers: '存储驱动', storageClasses: '存储类', persistentVolumes: '存储卷',
        releases: '已安装', charts: 'Chart', repositories: '仓库',
        services: 'Service', routes: '网关路由', ingresses: '应用路由', policies: '网络策略', configMaps: 'ConfigMap', secrets: 'Secret'
    },
    shell: {
        navigation: '导航', cluster: '集群', base: '系统', hide: '收起侧边栏', show: '展开侧边栏', account: '账号与外观', nobody: '未登录', signOut: '退出登录', skip: '跳转至主要内容',
        operation: '正在执行的操作'
    },
    link: {
        title: '连接状态', live: '实时', lost: '连接异常', you: '当前浏览器', connected: '已连接', allNodes: '全部就绪', someNodes: '部分节点异常',
        browser: '与 K3Nest 的连接已断开', api: 'API Server 不可用',
        starting: '集群正在启动', stopping: 'K3Nest 正在停止，虚拟机将随后关机',
        stay: '连接恢复前无法打开其他页面',
        polling: '每 10 秒刷新', pollingText: '当前浏览器无法与 K3Nest 建立实时连接，数据每 10 秒刷新一次，日志无法实时跟随。可能的原因：反向代理未转发 WebSocket 连接、设备未信任 K3Nest 的证书，或同时打开的页面过多。',
        doing: {preparing: '正在准备', files: '正在下载系统镜像和 k3s', network: '正在创建节点网络', starting: '正在启动虚拟机', installing: '正在安装 k3s', waiting: '正在等待节点就绪', running: '节点已运行，正在等待 API Server'},
        until: (time: string) => `数据截至 ${time}`,
        trying: (span: string) => span ? `正在重新连接（${span}）` : '正在重新连接',
        back: (span: string) => `连接已恢复，中断时长 ${span}`,
        look: '查看节点'
    },
    overview: {
        total: (count: number) => `${count} 个工作负载`,
        workloads: (count: number) => `共 ${count} 个`,
        needy: (count: number) => `${count} 项待处理`,
        needyShort: (count: number) => `${count} 项待处理`,
        moving: (count: number) => `${count} 项进行中`,
        allWell: '全部正常',
        wellToo: (count: number) => `${count} 个正常`,
        health: '工作负载状态',
        cpu: 'CPU', memory: '内存',
        all: '全部', needing: '待处理', jobs: '任务', instances: '其他类型',
        filter: '筛选', filterHint: '按名称、镜像或节点筛选', clear: '清除筛选条件', nothingFits: '没有符合筛选条件的结果', view: '筛选与显示',
        grouping: '分组', density: '显示密度',
        ofMark: (count: number, mark: string) => `${count} 个${mark}`,
        elsewhere: (count: number) => `其他 ${count} 个命名空间存在异常：`,
        others: (count: number) => `另有 ${count} 个`,
        noApplication: '未设置应用标签',
        loading: '正在加载工作负载'
    },
    attention: {
        title: '待处理', solved: '已恢复',
        fresh: (count: number) => `新增 ${count} 项待处理`,
        rest: (count: number) => `其余 ${count} 项`,
        affects: (count: number) => `影响 ${count} 个工作负载`,
        changed: (time: string) => `${time} 变更后出现`
    },
    facts: {warnings: '警告事件', anyNode: '任意节点', usedBy: (names: string) => `由 ${names} 使用`},
    workload: {
        pods: '容器组', about: '基本信息', image: '镜像', entry: '访问入口', service: 'Service', inside: '仅限集群内部访问', noService: '无', changed: '最近更新', noPods: '无容器组',
        noNode: '尚未分配节点', raw: '原始信息', gone: '工作负载不存在', goneText: '该工作负载可能已被删除或重命名。', back: '返回概要',
        restarts: (count: number) => `重启 ${count} 次`,
        lastRun: (time: string) => `上次运行：${time}`,
        nextRun: (time: string) => `下次运行：${time}`,
        paused: '更新已暂停',
        tab: {run: '运行状态', config: '配置', logs: '日志', terminal: '终端', events: '事件', yaml: 'YAML'}
    },
    scaler: {
        title: '自动伸缩', off: '未启用', set: '设置', range: (min: number, max: number) => `${min}–${max} 个副本`, min: '最小副本数', max: '最大副本数', by: '伸缩依据', cpu: 'CPU 使用率目标', memory: '内存使用率目标', cpuShort: 'CPU', memoryShort: '内存',
        share: '%', shareNote: '使用率为实际用量占资源请求的百分比，以所有容器组的平均值计算。', none: '不启用', use: '启用', others: (count: number) => `另有 ${count} 项其他指标，保持不变。`,
        missing: (what: string, names: string) => `以下容器未设置 ${what} 请求，无法计算使用率，自动伸缩将不会生效：${names}`, goEdit: '设置资源请求', save: '保存', saved: '自动伸缩配置已保存', remove: '停用自动伸缩', removed: '自动伸缩已停用，副本数保持不变',
        wrong: {order: '最大副本数不能小于最小副本数', none: '请至少启用一项伸缩依据', share: '请输入大于 0 的整数'}, trouble: '自动伸缩未生效', text: '系统将根据使用率在设定范围内自动调整副本数。启用后，手动设置的副本数将被覆盖。', now: (now: string, target: number) => `${now} / ${target}%`
    },
    running: {
        replicas: '副本', ready: (ready: number, wanted: number) => `期望 ${wanted}，就绪 ${ready}`, adjust: '调整', cpu: 'CPU 用量', memory: '内存用量', request: (value: string) => `请求 ${value}`, limit: (value: string) => `限制 ${value}`, unset: '未设置请求和限制', partly: '部分容器未设置', unknown: '暂无数据',
        versions: '版本', version: (number: number) => `版本 ${number}`, present: '当前', rollBack: '回滚', rollBackTo: (number: number) => `回滚至版本 ${number}`, all: (count: number) => `显示全部 ${count} 个版本`, few: '收起', pods: (ready: number, all: number) => `${ready}/${all}`, paused: '更新已暂停'
    },
    editor: {
        title: (name: string) => `编辑 ${name}`, parts: {basic: '基本信息', containers: '容器信息', storage: '存储挂载', advanced: '高级设置', network: '服务与路由'},
        save: '保存', cancel: '取消', unchanged: '尚未作出修改', changed: (count: number) => `已修改 ${count} 处`, wrong: (count: number) => `${count} 处填写有误，请修正后保存`, hidden: (names: string) => `以下设置未在此处显示，保存时保持不变：${names}。可通过 YAML 编辑。`, fixed: '创建后不可修改', add: '添加', drop: '删除', dropRow: (number: number) => `删除第 ${number} 行`, none: '未设置', on: '启用', byDefault: '默认',
        sections: '配置分类', description: '描述', descriptionNote: '便于识别的名称或用途说明，不超过 50 个字符。', job: '任务设置', completions: '需要成功的次数', parallelism: '同时运行的容器组数', retries: '失败重试次数', restart: '容器失败时', restartOf: {OnFailure: '在原容器组中重启', Never: '创建新的容器组重试'} as Record<string, string>,
        name: '名称', value: '值', key: '键', kind: '类型', namespace: '命名空间', replicas: '副本数', scaled: '该工作负载已启用自动伸缩，此处设置的副本数将被覆盖。', layer: '分层', labels: '标签', annotations: '注解', keptBySystem: (count: number) => `另有 ${count} 项由系统维护，不在此处显示。`,
        schedule: '调度计划', scheduleNote: 'Cron 表达式，例如 0 3 * * * 表示每天 3:00。', zone: '时区', overlap: '并发策略', overlapOf: {Allow: '允许并发运行', Forbid: '上次未完成则跳过', Replace: '替换正在运行的任务'} as Record<string, string>, suspended: '暂停调度',
        work: '工作容器', init: '初始化容器', addWork: '添加工作容器', addInit: '添加初始化容器', up: '上移', down: '下移', dropContainer: (name: string) => `删除容器 ${name}`, lastContainer: '至少需要一个工作容器', initNote: '初始化容器按顺序依次运行，全部成功后工作容器才会启动。',
        directory: '工作目录', process: '命令与参数', source: '来源', sourceOf: {value: '直接填写', configMap: 'ConfigMap', secret: 'Secret', other: '其他（保持不变）'} as Record<string, string>, from: '资源名称', sources: '批量导入', sourcesNote: '将 ConfigMap 或 Secret 的全部键导入为环境变量。', prefix: '变量名前缀', addSource: '添加导入',
        security: '安全设置', user: '运行用户 ID', group: '运行用户组 ID', privileged: '特权模式', privilegedNote: '容器可访问节点的全部设备，等同于节点的 root 权限。', fixedRoot: '根文件系统只读', successes: '成功阈值',
        volumes: '存储卷', volumesNote: '存储卷需要挂载到容器的某个路径后才能使用。', addVolume: '添加存储卷', noVolumes: '尚未添加存储卷', volumeOf: {claim: '已有的存储卷声明', newClaim: '新建存储卷声明', configMap: 'ConfigMap', secret: 'Secret', emptyDir: '临时目录', hostPath: '节点目录', template: '存储卷声明模板', newTemplate: '存储卷声明模板', other: '其他类型（保持不变）'} as Record<string, string>,
        volumeNote: {claim: '使用命名空间中已有的存储卷声明。', newClaim: '保存时创建新的存储卷声明，使用集群的默认存储类。', configMap: '将配置以文件形式挂载到容器。', secret: '将密钥以文件形式挂载到容器。', emptyDir: '容器组删除后数据随之删除。', hostPath: '数据保存在节点上，容器组调度到其他节点后无法访问。', template: '每个容器组使用独立的存储卷声明，创建后不可修改。', newTemplate: '为每个容器组分别创建存储卷声明，使用集群的默认存储类。创建后不可修改。', other: ''} as Record<string, string>,
        claim: '存储卷声明', size: '容量', path: '节点上的路径', mounts: '挂载点', addMount: '添加挂载点', container: '容器', mountPath: '挂载路径', subPath: '子路径', readOnly: '只读', noMount: '尚未挂载到任何容器', dropVolume: (name: string) => `删除存储卷 ${name}`, claimStays: '仅从工作负载中移除，存储卷声明及其数据予以保留。',
        update: '更新策略', strategy: '更新方式', strategyOf: {RollingUpdate: '滚动更新', Recreate: '重新创建', OnDelete: '手动删除时更新'} as Record<string, string>, strategyNote: {RollingUpdate: '逐个替换容器组，更新期间持续提供服务。', Recreate: '停止全部旧容器组后再创建新的容器组，更新期间服务中断。', OnDelete: '仅在手动删除容器组后，才以新配置重新创建。'} as Record<string, string>,
        surge: '最大超出数量', unavailable: '最大不可用数量', partition: '分区', partitionNote: '仅更新序号大于或等于该值的容器组。', ready: '最短就绪时间', deadline: '进度期限', history: '保留的历史版本数', seconds: '秒', amount: '数量或百分比，例如 1 或 25%',
        scheduling: '调度', nodes: '节点选择', nodesNote: '仅调度到具有以下全部标签的节点。', tolerations: '容忍度', operatorOf: {Equal: '等于', Exists: '存在'} as Record<string, string>, effect: '效果', effectAll: '全部', tolerated: '容忍时间', addToleration: '添加容忍度',
        pod: '容器组设置', account: '服务账号', pullSecrets: '镜像拉取凭据', pullSecretsNote: '用于拉取私有仓库中的镜像，对该工作负载的全部容器生效。', noPullSecrets: '该命名空间中没有镜像仓库类型的 Secret（kubernetes.io/dockerconfigjson）。', addSecret: '添加凭据', grace: '终止宽限期', dns: 'DNS 策略', hostNetwork: '使用节点网络', hostNetworkNote: '容器组直接使用节点的网络和端口。', files: '文件系统组 ID', nonRoot: '禁止以 root 用户运行', podLabels: '容器组标签', podAnnotations: '容器组注解', selectorNote: '选择算符使用的标签不可修改或删除。',
        services: 'Service', servicesNote: '为该工作负载提供稳定的访问地址。', addService: '添加 Service', noServices: '没有指向该工作负载的 Service', serviceKind: '访问类型', serviceOf: {ClusterIP: '集群内部访问（ClusterIP）', Headless: '无头服务（Headless）', NodePort: '节点端口（NodePort）', LoadBalancer: '负载均衡（LoadBalancer）', ExternalName: '外部名称（ExternalName）'} as Record<string, string>, headlessNote: '不分配集群 IP，域名直接解析到各容器组。', sticky: '会话保持', stickyNote: '将同一客户端的请求转发到同一容器组。',
        portName: '端口名称', protocol: '协议', port: '服务端口', target: '容器端口', nodePort: '节点端口', automatic: '自动分配', addPort: '添加端口', dropService: (name: string) => `删除 Service ${name}`,
        ingresses: '应用路由', ingressesNote: '通过入口控制器将集群外部的 HTTP 请求按域名和路径转发到 Service。', addIngress: '添加应用路由', noIngresses: '没有指向该工作负载的应用路由', className: '入口类', host: '域名', anyHost: '留空匹配所有域名', addHost: '添加域名', dropHost: '删除该域名', route: '路径', match: '匹配方式', matchOf: {Prefix: '前缀匹配', Exact: '精确匹配', ImplementationSpecific: '由入口控制器决定'} as Record<string, string>, addPath: '添加路径', otherBackend: '指向其他资源，保持不变', tls: 'TLS 证书', tlsHosts: '域名，以逗号分隔', tlsSecret: '证书 Secret', tlsOthers: '其他证书', covered: '“其他证书”中已有包含该域名的证书。', redirectWhy: {controller: '此处仅支持为 Traefik 和 ingress-nginx 设置跳转。', hosts: '所有域名均启用 HTTPS 后，才能自动跳转。', missing: '尚未创建跳转所需的 Traefik Middleware，管理员启用跳转时将自动创建。'}, dropIngress: (name: string) => `删除应用路由 ${name}`, needsService: '请先添加 Service',
        review: '确认变更', checking: '正在校验', reviewText: 'Kubernetes 校验已通过，保存后将发生以下变化。', restarts: '容器组将按更新策略重新创建。', recreates: '更新方式为重新创建，更新期间服务中断。', back: '返回编辑', saving: '正在保存', saved: '已保存', partly: '部分变更未保存，已保存的内容予以保留。', what: {create: '创建', change: '修改', remove: '删除'}, conflict: '该资源在编辑期间已被修改，本次变更未保存。重新读取后需再次填写。', reload: '重新读取并编辑', leave: '有尚未保存的修改，离开后将丢失。', discard: '放弃修改', refused: 'Kubernetes 拒绝了该变更',
        problem: {
            required: '必填项', name: '仅支持小写字母、数字和连字符，不超过 63 个字符', port: '端口范围为 1 至 65535，或填写端口名称', quantity: '数值无效，例如 500m、1、256Mi', variable: '名称无效', twice: '重复', mount: '须为以 / 开头的绝对路径', number: '请输入整数', share: '请输入整数或百分比', host: '域名无效', path: '路径须以 / 开头', nodePort: '节点端口范围为 30000 至 32767', unknownService: 'Service 不存在', noMount: '尚未挂载', selector: '选择算符使用的标签不可修改或删除', unportable: '端口名称仅支持小写字母、数字和连字符，不超过 15 个字符', call: 'gRPC 服务或方法的名称无效', either: '有多个匹配条件时，每个条件至少填写服务或方法', loop: '目标域名不能与该路由的域名相同，以免循环跳转'
        }
    },
    edit: {
        container: '容器', image: '镜像', pull: '镜像拉取策略', pullOf: {'': '默认', Always: '总是拉取', IfNotPresent: '本地不存在时拉取', Never: '仅使用本地镜像'} as Record<string, string>, command: '启动命令', commandNote: '覆盖镜像的 ENTRYPOINT，每行输入一个参数。', args: '启动参数', argsNote: '覆盖镜像的 CMD，每行输入一个参数。',
        addWord: '添加一项', dropWord: (number: number) => `删除第 ${number} 项`, word: (number: number) => `第 ${number} 项`, elsewhere: '引用自其他资源', ports: '容器端口', addPort: '添加端口', dropPort: '删除该端口', port: '端口', protocol: '协议', portName: '名称',
        probes: '健康检查', probe: {livenessProbe: '存活探针', readinessProbe: '就绪探针', startupProbe: '启动探针'}, probeNote: {livenessProbe: '检查失败时重启容器', readinessProbe: '检查失败时停止向容器组转发流量', startupProbe: '启动完成前暂停其他探针'},
        way: '检查方式', ways: {none: '不检查', http: 'HTTP 请求', tcp: 'TCP 连接', exec: '执行命令', other: '其他方式（保持不变）'}, path: '路径', portOrName: '端口或端口名称', probeCommand: '检查命令', delay: '初始延迟', period: '检查间隔', timeout: '超时时间', failures: '失败阈值', seconds: '秒', times: '次',
        unchanged: '尚未作出修改', changed: (count: number) => `已修改 ${count} 项`, restarts: '保存后容器组将按更新策略重新创建。', yaml: '存储卷、调度等其他配置可通过 YAML 编辑。',
        yamlTitle: (name: string) => `编辑 ${name} 的 YAML`, yamlOpen: '编辑 YAML', next: '校验并查看变更', back: '返回编辑', save: '保存', saved: '已保存', checking: '正在校验', none: '内容未发生变化', review: 'Kubernetes 校验已通过，保存后将发生以下变化。',
        fault: {syntax: (line: number | undefined, text: string) => `${line ? `第 ${line} 行：` : ''}YAML 格式错误。${text}`, other: '内容必须是一个完整的资源对象', identity: '不能修改 apiVersion、kind、名称和命名空间'}, conflict: '该资源在编辑期间已被修改，本次内容未保存。期间的变化如下：', again: '基于当前内容重新编辑'
    },
    custom: {
        none: '没有自定义资源类型', noneText: '安装 Operator 后，其资源类型会显示在此处。可通过 Helm 安装 Operator。', noneOthers: '管理员安装 Operator 后，其资源类型会显示在此处。', install: '浏览 Chart', nothing: '该命名空间中没有自定义资源', nothingSeen: '在可查看的类型中，该命名空间没有自定义资源', refused: '无权查看的类型', hidden: '无权查看该资源的配置，此处仅显示其容器组。',
        used: '已有资源的类型', others: '其他类型', create: (kind: string) => `创建 ${kind}`, optional: (fields: string) => `以上为必填项。spec 中的其他可用字段：\n${fields}`
    },
    network: {
        classes: '入口类', classesText: '入口控制器接收来自集群外部的 HTTP 和 HTTPS 请求，并按应用路由转发。每个控制器提供一个入口类（IngressClass），供应用路由选择。', controller: '控制器', usual: '默认', used: '应用路由数', yes: '是', makeUsual: (name: string) => `将 ${name} 设为默认入口类`,
        noController: '尚未安装入口控制器', noControllerText: '安装后，应用路由才能生效。', install: '安装 Traefik', installText: 'Traefik 接收来自集群外部的请求，并按路由转发到应用。它随 k3s 提供，安装时无需访问互联网。',
        settings: '修改设置', settingsOf: 'Traefik 设置', httpPort: 'HTTP 端口', httpsPort: 'HTTPS 端口', portsOpen: '这两个端口将在所有节点上开放。', replicas: '副本数', gatewayApi: '启用 Gateway API', gatewayApiNote: '启用后可使用网关路由，没有网关时将自动创建。停用后，现有网关路由不再生效。应用路由不受影响。',
        portWrong: {port: '请输入 1 至 65535 之间的端口', ofNodes: '该端口由节点系统占用，请更换端口', twice: '不能与 HTTP 端口相同'} as Record<'port' | 'ofNodes' | 'twice', string>, portTaken: (by: string) => `该端口已由 Service ${by} 使用`,
        installed: 'Traefik 已安装', settingsSaved: 'Traefik 设置已保存',
        doors: '访问端口', noDoors: '未开放端口', usedBy: '使用该控制器的路由', usedByNone: '暂无', howTo: (name: string) => `创建应用路由时选择入口类 ${name}，并将域名解析到上述可从集群外部访问的地址。`,
        uninstallText: '卸载后，通过该控制器对外提供的应用将无法从集群外部访问。应用路由、网关路由和网关予以保留，重新安装后恢复生效。',
        gateways: '网关', gatewaysText: '网关（Gateway）定义集群对外开放的端口、域名和证书，供网关路由使用。', anyHost: '所有域名', certificate: '证书', routes: '路由与工作负载', noRoutes: '暂无路由', createRoute: '创建路由', createRouteFor: (host: string) => `创建路由：${host}`, moreRoutes: (count: number) => `显示其余 ${count} 条`, fewerRoutes: '收起', serviceGone: (name: string) => `Service ${name} 不存在`, toHttps: '跳转到 HTTPS', allHosts: '所有域名',
        gatewayState: {ready: '就绪', waiting: '等待控制器处理', orphaned: '没有控制器处理该网关。请安装支持 Gateway API 的控制器，或在 Traefik 设置中启用 Gateway API。', refused: '控制器未能应用该设置', certificateMissing: '证书不存在或无效', certificateForbidden: '无权使用其他命名空间中的证书，缺少 ReferenceGrant', conflict: '与该网关的其他设置冲突'} as Record<GatewayState, string>,
        addHost: '添加域名', wayOf: {https: 'HTTPS', terminate: 'TLS（网关解密）', passthrough: 'TLS（直通）'}, wayNote: {https: '由网关解密，请求通过 HTTP 路由或 gRPC 路由转发。', terminate: '由网关解密（Terminate），连接通过 TLS 路由转发，适用于不使用 HTTP 的应用。', passthrough: '网关不解密（Passthrough），证书由应用自行提供，连接通过 TLS 路由转发。'}, hostNoteTls: '以 *. 开头表示泛域名。', hostNote: '留空表示所有域名。以 *. 开头表示泛域名。', hostWrong: {host: '域名无效', twice: '该域名已存在', required: '必填项'}, certificateIn: '证书所在命名空间', certificateNote: 'TLS 类型的 Secret', noCertificates: '该命名空间中没有 TLS 类型的 Secret。请先在该命名空间的“配置”中创建，类型选择“TLS 证书”。', noCertificatesMake: '该命名空间中没有 TLS 类型的 Secret，可点击“新建证书”创建。', newCertificate: '新建证书', chooseCertificate: '选择证书', hostAdded: (host: string) => `已添加域名：${host}`,
        dropHost: (host: string) => `删除域名：${host}`, dropHostText: '删除后，通过该域名的加密访问将立即中断。', dropHostKept: '证书所在的 Secret 予以保留。',
        without: '尚未创建网关，网关路由不会生效。', noGateway: '尚未创建网关', noGatewayText: '创建网关后，网关路由才能生效。', makeGateway: '创建网关', gatewayMade: '网关已创建', noApi: 'Gateway API 未启用', noApiText: '在 Traefik 设置中启用后，即可使用网关路由。', noControllerGateway: '请先安装支持 Gateway API 的控制器，如 Traefik。', noDefinitions: '集群中没有 Gateway API 的自定义资源定义（CRD），请先安装。', toSettings: '前往 Traefik 设置', waiting: (count: number) => `已有 ${count} 个应用路由在等待入口控制器`,
        ports: '端口占用', portsText: 'LoadBalancer 和 NodePort 类型的 Service 会占用所有节点的对应端口，同一端口只能由一个 Service 使用。Kubernetes 通常还会为 LoadBalancer 类型的 Service 分配节点端口（NodePort），在表中单独列出。', everyNode: '所有节点', port: '端口', service: 'Service', addresses: '节点地址', taken: '等待分配，端口可能已被占用', noPorts: '暂无占用端口的 Service', noPortsText: '安装入口控制器，或创建 LoadBalancer、NodePort 类型的 Service 后，其端口将显示在此处。',
        newPolicy: '创建网络策略', open: '前往“网络”页面', untaken: '没有与之对应的入口控制器，应用路由将不会生效。', untakenNone: '集群中尚未安装入口控制器，应用路由将不会生效。'
    },
    storage: {
        drivers: '存储驱动', driversText: '存储驱动将集群外的存储（如 NAS、文件共享）接入集群，供存储类使用。驱动的镜像通过 K3Nest 容器的镜像缓存下载。',
        driverOf: {
            local: {name: '本地目录', text: '数据保存在容器组所在节点的磁盘上，只能由该节点使用。'},
            nfs: {name: 'NFS', text: '使用已有的 NFS 服务器（如 NAS），多个节点可同时读写。'},
            smb: {name: 'SMB', text: '使用 Windows 共享或 Samba（SMB/CIFS），多个节点可同时读写。'},
            longhorn: {name: 'Longhorn', text: '分布式块存储：每个存储卷在多个节点上各保存一份副本，节点故障时数据不丢失。虚拟机节点的磁盘位于同一台宿主机上，无法防范宿主机磁盘损坏。Longhorn 官方建议每个节点至少配备 4 GiB 内存。'}
        } as Record<'local' | 'nfs' | 'smb' | 'longhorn', { name: string, text: string }>,
        otherText: '已安装的其他 CSI 驱动。', builtIn: 'k3s 自带', installed: '已安装', notInstalled: '未安装', install: '安装',
        classes: '存储类', classesText: '创建存储卷声明时按存储类自动创建存储卷。未指定存储类的声明使用默认存储类。', noDriver: '创建 NFS 或 SMB 存储类前，请先在“扩展组件”中安装相应的驱动。',
        provisioner: '制备器', driver: '驱动', usual: '默认', reclaim: '回收策略', binding: '绑定时机', expansion: '可扩容', yes: '是',
        reclaimOf: {Delete: '删除', Retain: '保留'} as Record<string, string>, bindingOf: {Immediate: '立即', WaitForFirstConsumer: '首个容器组调度后'} as Record<string, string>,
        makeUsual: (name: string) => `将 ${name} 设为默认`,
        newClass: '创建存储类', create: '创建', made: (name: string) => `存储类 ${name} 已创建`,
        server: '服务器', serverNote: 'NFS 服务器的主机名或 IP 地址，需能从节点访问', share: '共享路径', shareNote: '服务器导出的目录，每个存储卷使用其中一个独立的子目录', version: 'NFS 版本', versionNote: '仅 NFS 4.1 经过验证',
        source: '共享地址', sourceNote: '格式为 //服务器/共享名', user: '用户名', password: '密码',
        credentialsNote: (name: string, namespace: string) => `用户名和密码保存在命名空间 ${namespace} 的 Secret ${name} 中。`,
        reclaimNote: '删除：删除存储卷声明时一并删除其数据；保留：数据保留，需手动清理。',
        expansionLabel: '允许扩容', expansionNote: '创建后可增大存储卷声明的容量。', usualLabel: '设为默认', usualNote: '未指定存储类的存储卷声明将使用此存储类。',
        volumes: '存储卷',
        wrong: {name: '仅支持小写字母、数字、连字符和点，不超过 63 个字符', server: '请输入主机名或 IP 地址', share: '请输入以 / 开头的路径', source: '请输入 //服务器/共享名 形式的地址', user: '请输入用户名和密码'} as Record<'name' | 'server' | 'share' | 'source' | 'user', string>
    },
    addons: {
        text: '可在集群中安装的组件，按类别列出。组件通过 Helm 安装，参数已根据本集群预先设置，安装前可查看和修改；升级和卸载在“Helm”页面进行。',
        textOthers: '集群中可安装的组件及其状态。组件由管理员安装。',
        kinds: {ingress: '入口控制器', storage: '存储驱动', snapshots: '卷快照', metrics: '资源指标'} as Record<'ingress' | 'storage' | 'snapshots' | 'metrics', string>,
        kindText: {
            ingress: '接收集群外部的 HTTP 和 HTTPS 请求，按应用路由和网关路由转发。',
            storage: '将集群外的存储或节点上的磁盘提供给存储卷声明。',
            snapshots: '为存储卷声明创建某一时刻的快照，并可从快照恢复为新的存储卷声明。NFS 和 Longhorn 支持，SMB 和本地目录不支持。快照与原数据在同一存储上，不能代替备份。',
            metrics: '收集节点和容器组当前的 CPU 和内存用量。页面上的用量、用量变化以及基于 CPU 或内存的自动伸缩均依赖于此。'
        } as Record<'ingress' | 'storage' | 'snapshots' | 'metrics', string>,
        of: {traefik: {name: 'Traefik', text: '随 k3s 提供，安装时无需访问互联网。'}, snapshots: {name: '快照控制器', text: '卷快照的 CRD 和控制器。卸载后已有的快照保留。'}, metrics: {name: 'metrics-server', text: 'k3s 已自带。集群中若未部署，可在此安装。'}} as Record<'traefik' | 'snapshots' | 'metrics', { name: string, text: string }>,
        manage: '在 Helm 中管理', manageIt: '管理', go: '前往“扩展组件”安装'
    },
    snapshots: {
        title: '快照', name: '快照名称', take: '创建快照', takeOf: (claim: string) => `为 ${claim} 创建快照`, takeGo: '创建', taken: (name: string) => `正在创建快照 ${name}`, none: '暂无快照',
        state: {ready: '就绪', going: '正在创建', failed: '创建失败', leaving: '正在删除'} as Record<SnapshotState, string>, of: (claim: string) => `来自 ${claim}`, orphans: '无对应存储卷声明的快照',
        inClass: (name: string) => `使用快照类 ${name}。`, newClass: (name: string) => `所用存储驱动尚无快照类，将同时创建快照类 ${name}。`,
        restoreOf: (name: string) => `从快照 ${name} 恢复`, restoreGo: '恢复', restored: (name: string) => `存储卷声明 ${name} 已创建，数据来自快照`,
        restoreText: (source: string) => `将创建一个新的存储卷声明，其数据为创建快照时 ${source} 中的数据。现有的存储卷声明不受影响。`, exact: '与快照的容量相同，不可修改。如存储类允许扩容，可在恢复后扩容。', gone: '该快照已不可用。', lost: '未找到与该快照使用同一驱动的存储类，无法恢复。'
    },
    helm: {
        parts: {releases: '已安装', charts: 'Chart', repositories: '仓库'}, release: 'Release 名称', chart: 'Chart', version: 'Chart 版本', appVersion: '应用版本', revision: '修订版本', latest: '最新版本', refresh: '刷新', updatedAt: '更新时间',
        status: {deployed: '已部署', failed: '失败', superseded: '已被取代', uninstalled: '已卸载', uninstalling: '正在卸载', 'pending-install': '安装未完成', 'pending-upgrade': '升级未完成', 'pending-rollback': '回滚未完成', unknown: '未知'} as Record<HelmStatus, string>,
        act: {install: '正在安装', upgrade: '正在升级', rollback: '正在回滚', uninstall: '正在卸载'} as Record<HelmAct, string>,
        noReleases: '暂无已安装的 Release', noReleasesText: '通过 Helm 安装 Chart 后，将在此处显示。', ofK3s: '由 k3s 管理', ofK3sText: '该 Release 由 k3s 的 HelmChart 资源管理，手动修改会被 k3s 还原，因此不提供升级、回滚和卸载。',
        noRepositories: '尚未添加仓库', noRepositoriesText: '添加 Chart 仓库后，可以浏览并安装其中的 Chart。', addRepository: '添加仓库', add: '添加', added: (name: string) => `仓库 ${name} 已添加`, update: '更新索引', updated: '仓库索引已更新',
        repositoryName: '仓库名称', repositoryNameNote: '用于引用其中的 Chart，例如 jetstack/cert-manager', url: '仓库地址', urlNote: 'K3Nest 容器须能访问该地址。OCI 仓库无需添加，安装时直接填写 oci:// 地址。', user: '用户名', userNote: '仅私有仓库需要', password: '密码',
        removeRepository: (name: string) => `删除仓库 ${name}`, removeRepositoryText: '已安装的 Release 不受影响，但在重新添加该仓库之前，无法从中升级。', removedRepository: (name: string) => `仓库 ${name} 已删除`,
        install: '安装 Chart', installOf: (name: string) => `安装 ${name}`, upgrade: '升级', upgradeOf: (name: string) => `升级 ${name}`, installText: '选择 Chart 及其版本，并按需设置参数值。', then: (chart: string) => `${chart} 需要先安装此 Chart。安装完成后，将继续安装 ${chart}。`, needs: (chart: string, needed: string) => `安装 ${chart} 需要集群中已有 ${needed} 提供的自定义资源定义。`, needsGo: (needed: string) => `先安装 ${needed}`, noIndex: '尚未取得索引，暂时无法使用其中的 Chart。请更新索引。', now: (chart: string, version: string) => `当前为 ${chart} ${version}`,
        chartNote: '可选择仓库中的 Chart，或填写 oci:// 地址。', whichChart: (chart: string) => `Release 不记录来源仓库，请选择 ${chart} 所在的仓库。`, newest: '最新版本', appOf: (version: string) => `应用版本 ${version}`, target: '安装位置', newNamespace: (name: string) => `命名空间 ${name} 不存在，将自动创建`, willBeMade: '（将创建）',
        timeout: '等待就绪的时限', minutes: '分钟', undo: '失败时自动回滚到当前版本', undoNote: '升级失败或超时后，恢复为升级前的修订版本。', undoInstall: '失败时自动清理', undoInstallNote: '安装失败或超时后，删除已创建的资源。',
        values: '参数值', valuesNote: '仅填写需要修改的参数，其余使用默认值。', valuesNoteUpgrade: '此处为当前 Release 的全部自定义参数值，升级后将以此处的内容为准。', valuesHint: '例如：\nreplicaCount: 2', defaults: '参考', defaultValues: '默认参数值', readme: '说明文档', noReadme: '该 Chart 没有说明文档', fetching: '正在下载 Chart', chooseFirst: '选择 Chart 后显示其默认参数值和说明文档。',
        review: 'Kubernetes 校验已通过，将创建以下资源。', reviewUpgrade: 'Kubernetes 校验已通过，升级后包含以下资源。', resources: (count: number) => `${count} 个资源`, notes: '安装说明', installed: (name: string) => `${name} 已安装`, upgraded: (name: string) => `${name} 已升级`,
        going: '正在执行，等待全部资源就绪', goingNote: '关闭此窗口不影响操作继续执行。', aside: '在后台继续', again: '重试', force: '覆盖并重试', forceNote: '以下字段在安装后被其他方式修改过。覆盖后将以 Chart 中的值为准。',
        history: '修订历史', revisionOf: (revision: number) => `修订版本 ${revision}`, rollback: '回滚', rollbackTo: (revision: number) => `回滚到修订版本 ${revision}`, rollbackOf: (name: string, revision: number) => `将 ${name} 回滚到修订版本 ${revision}`, rollbackText: (version: string) => `将恢复为该修订版本的 Chart（${version}）和参数值，并生成新的修订版本。存储卷中的数据不会恢复。`, rolledBack: (name: string, revision: number) => `${name} 已回滚到修订版本 ${revision}`,
        uninstall: '卸载', uninstallOf: (name: string) => `卸载 ${name}`, uninstallText: '该 Release 创建的资源及其修订历史将被删除，且无法恢复。Chart 的 crds 目录中的自定义资源定义，以及有状态副本集的存储卷声明会保留。', uninstalled: (name: string) => `${name} 已卸载`,
        broken: '上次操作已中断，未能完成。请回滚到可用的修订版本，或卸载后重新安装。', failedLast: '上次操作失败', resourcesTab: '资源清单', show: {values: '显示参数值', manifest: '显示资源清单'}, shownNote: '内容可能包含密码等敏感信息。每次查看均会记入审计日志。', noValues: '未设置自定义参数值，全部使用默认值。',
        wrong: {chart: '请选择仓库中的 Chart，或填写 oci:// 地址', version: '版本格式无效', release: '仅支持小写字母、数字和连字符，不超过 53 个字符', namespace: '仅支持小写字母、数字和连字符，不超过 63 个字符', repository: '仅支持字母、数字、连字符和下划线', url: '须为 http:// 或 https:// 地址，且不包含用户名和密码', user: '用户名和密码须同时填写', several: '只能包含一个 YAML 文档', kind: '须为“参数: 值”形式的 YAML'}
    },
    icons: {
        title: '图标', of: (layer: string) => `选择 ${layer} 的图标`, find: '搜索图标', hint: '搜索图标，例如：数据库、支付、cloud', count: (count: number) => `共 ${count} 个图标`, none: '没有匹配的图标', loading: '正在加载图标', without: '不使用图标'
    },
    layers: {
        title: '自定义分层', text: '分层自上而下显示在概要页。可调整分层的名称、图标、位置和顺序，并将工作负载拖动到其他分层。未指定分层的工作负载归入默认分层。分层仅以标签形式保存在工作负载上，不会触发重启。',
        name: '分层名称', unnamed: '未命名', add: '添加分层', up: (name: string) => `上移 ${name}`, down: (name: string) => `下移 ${name}`, drop: (name: string) => `删除 ${name}`, twice: '分层名称重复',
        nothing: '将工作负载拖动到此处', drag: (name: string) => `拖动 ${name}`, move: '移动到', moveTo: (name: string) => `将 ${name} 移动到其他分层`,
        scope: '适用范围', scopeOf: {namespace: '仅当前命名空间', cluster: '所有命名空间'},
        scopeNote: {namespace: (name: string) => `分层的名称和顺序仅对 ${name} 生效。`, cluster: '作为所有命名空间的默认分层，已单独设置分层的命名空间不受影响。'},
        writes: (count: number) => `保存时将更新 ${count} 个工作负载的分层标签`, saving: '正在保存', reset: '恢复默认分层', resetAll: '恢复系统预设分层',
        vacant: '无工作负载', showVacant: '显示空分层', showVacantNote: '包括没有工作负载的分层',
        column: '位置', columnOf: {left: '左列', middle: '中间', right: '右列'} as Record<LayerColumn, string>, columnNote: '中间自上而下表示请求经过的各层，左右两列放置为多个分层服务的组件。屏幕较窄时各层依次排列。'
    },
    missing: {
        title: (names: string, why: string) => `以下数据读取失败：${names}（${why}）。相关内容的状态未知，不代表不存在。`,
        of: {
            deployments: '部署', statefulSets: '有状态副本集', daemonSets: '守护进程集', cronJobs: '定时任务', jobs: '任务', namespaces: '命名空间', nodes: '节点', pods: '容器组', services: 'Service',
            ingresses: '应用路由', routes: 'HTTP 路由', grpcRoutes: 'gRPC 路由', tlsRoutes: 'TLS 路由', tcpRoutes: 'TCP 路由', udpRoutes: 'UDP 路由', gateways: '网关', gatewayClasses: '网关类', redirectors: 'HTTPS 跳转所需的 Middleware', claims: '存储卷声明', warnings: '事件', podMetrics: 'CPU 和内存用量', quotas: '资源配额'
        }
    },
    namespaces: {
        title: '命名空间', find: '搜索命名空间', none: '未找到匹配的命名空间', ofSystem: '系统命名空间', empty: '无工作负载', here: '当前',
        system: (count: number) => `系统命名空间（${count}）`,
        picker: (name: string) => `当前命名空间：${name}，点击切换`,
        changed: (ago: string) => `${ago}有变更`
    },
    empty: {
        title: (name: string) => `命名空间 ${name} 中没有工作负载`,
        text: '部署应用后，工作负载将显示在此处。',
        noNamespace: (name: string) => `命名空间 ${name} 不存在`,
        noNamespaceText: '该命名空间可能已被删除。'
    },
    lens: {
        title: '按节点查看', off: '关闭', nest: '本容器中的节点',
        here: (count: number) => `${count} 个工作负载运行于此节点`,
        only: (count: number) => `其中 ${count} 个仅运行于此节点`
    },
    palette: {title: '搜索', hint: '搜索工作负载、命名空间、节点或页面', found: '搜索结果', pages: '页面', actions: '操作', theme: '切换浅色或深色主题', none: (text: string) => `未找到与“${text}”匹配的结果`},
    keys: {title: '键盘快捷键', palette: '打开搜索', filter: '筛选当前页面', move: '在概要图中移动', open: '打开详情页', actions: '打开操作菜单', close: '关闭窗口或清除筛选条件', keys: '显示快捷键列表'},
    node: {
        rebuilding: '正在重建', ready: '就绪', cordoned: '不可调度', notReady: '未就绪', silent: '无响应', off: '虚拟机已停止', working: '正在安装', leaving: '正在移除', failed: '安装失败',
        failedButReady: '安装失败，但节点已加入集群并接收调度', unfinished: '安装失败，虚拟机未启动', apiGone: '状态未知，虚拟机运行中', unsure: '状态未知', external: '外部节点', pressed: '就绪，存在警告', asking: '等待确认', unknown: '未加入集群', starting: '正在启动', returning: '等待重新连接', changing: '正在更改', draining: '正在排空', recovering: '正在恢复集群', leftOut: '已不属于集群'
    },
    connect: {
        title: '连接已有集群', go: '连接',
        text: '填入该集群管理员的 kubeconfig。连接后即可在此管理其中的工作负载、Service、存储和配置；节点仅显示状态。',
        makes: '将在该集群中创建 K3Nest 使用的服务账号（kube-system/k3nest-gateway）以及名称以 k3nest: 开头的集群角色和绑定。',
        connected: (address: string) => `已连接至 ${address}。该集群的机器不由 K3Nest 管理，此处仅显示状态。`
    },
    credentials: {
        title: 'kubectl 等工具（kubeconfig）', about: '供 kubectl、Lens、k9s 等工具连接集群使用。每份凭据可单独吊销。',
        add: '创建凭据', create: '创建', none: '尚未创建凭据',
        purpose: '用途', purposeNote: '例如使用者或使用的工具', right: '权限', length: '有效期', by: '创建人', ends: '到期时间', over: '已过期', everywhere: '整个集群',
        rightOf: {administrator: '管理员', viewer: '查看整个集群', namespaceEditor: '编辑指定命名空间', namespaceViewer: '查看指定命名空间'},
        rightNote: {administrator: '可执行任何操作，包括查看 Secret 和删除集群中的全部资源。', viewer: '可查看所有命名空间，不含 Secret 的内容。', namespaceEditor: '可修改该命名空间中的工作负载、Service 和配置，并可查看其中的 Secret。该命名空间如尚未设置容器组安全限制，将自动设为“基线”，不允许使用特权容器或挂载节点目录。', namespaceViewer: '可查看该命名空间，不含 Secret 的内容。'},
        days: (count: number) => !count ? '长期有效' : count === 365 ? '1 年' : `${count} 天`,
        address: 'API Server 地址', addressWrong: '须为主机名或 IPv4 地址，可附带端口', addressNote: (port: number) => `使用者须能访问该地址。启动 K3Nest 容器时须发布 ${port} 端口。`,
        way: '连接方式', direct: (server: string) => `直接连接 ${server}`, through: '经由 K3Nest 容器的端口', directNote: '使用者须能访问该机器的 6443 端口。',
        made: (purpose: string) => `${purpose} 的连接凭据`, once: 'kubeconfig 仅在此时提供，关闭后无法再次获取。', use: (command: string) => `使用示例：${command}`, until: (time: string) => `有效期至 ${time}`, untilRevoked: '长期有效，直至吊销',
        copy: '复制', copied: 'kubeconfig 已复制', notCopied: '复制失败，请下载文件', save: '下载',
        revoke: '吊销', revokeOf: (purpose: string) => `吊销 ${purpose}`, revokeText: '吊销后，使用该凭据的工具将立即无法访问集群。', revoked: (purpose: string) => `${purpose} 已吊销`
    },
    tokens: {
        title: 'AI 工具（MCP）', about: '供 Claude Code、Cursor、Trae 等 AI 工具通过 MCP 查看和管理集群。每个令牌对应一个账号，权限不超过该账号，并随其变化。读取 Secret 时不显示其内容。',
        add: '创建令牌', none: '尚未创建令牌', purposeNote: '例如使用的 AI 工具', account: '账号', choose: '选择账号', accountNote: 'AI 工具以所选账号的身份操作，并以该账号记入审计日志。建议使用专用账号，仅授予所需权限。', used: '最近使用', never: '从未使用',
        rightOf: {
            viewer: () => '可查看所有命名空间，不可修改。', operator: (namespaces: string) => `可查看所有命名空间，可修改 ${namespaces} 中的资源，并可启动节点。`, administrator: () => '可修改和删除集群中的全部资源，并可在容器中执行命令。添加或移除节点、管理用户等操作仅可在 K3Nest 页面中执行。'
        } as Record<Role, (namespaces: string) => string>,
        without: '可查看所有命名空间，并可启动节点。该账号尚未指定可修改的命名空间。', plain: '当前连接未加密，令牌可能被同一网络中的其他人截获。',
        provider: 'AI 工具读取的日志、资源清单和命令输出会发送至其 AI 服务商，其中可能包含敏感信息。',
        made: (purpose: string) => `${purpose} 的令牌`, once: '令牌仅在此时提供，关闭后无法再次获取。', use: (address: string) => `通过“复制配置”获取 JSON 配置（已包含令牌），并添加到 AI 工具的 MCP 设置中，请勿提交到代码仓库。连接地址为 ${address}，AI 工具须能访问该地址。`,
        copySecret: '复制令牌', copyConfig: '复制配置', secretCopied: '令牌已复制', configCopied: '配置已复制', notCopied: '复制失败，请重试', revokeText: '吊销后，使用该令牌的 AI 工具将立即无法访问集群。已启动的操作（例如迁移存储卷）将继续执行。'
    },
    users: {
        about: '可登录 K3Nest 的账号及其权限。',
        aboutOutside: (servers: string) => `账号由 LDAP 服务器（${servers}）提供，K3Nest 仅管理其权限。创建、停用账号和修改密码须在该服务器上进行。`,
        add: '创建用户', create: '创建', addOutside: '添加用户', addGo: '添加', added: (name: string) => `用户 ${name} 已添加`, none: '尚无用户',
        nameNote: '可包含中文、字母、数字和 . _ - @，须以中文、字母或数字开头。字母统一保存为小写，创建后无法更改。', displayName: '显示名称', displayNameNote: '可选', password: '初始密码', passwordNote: '至少 15 个字符，该用户首次登录时须修改密码',
        find: '查找账号', findNote: '输入用户名或显示名称的一部分，最多显示 20 个匹配的账号', nobody: '未找到匹配的账号', allKnown: '已找到的账号均已添加，可输入更完整的名称继续查找', other: '重新选择',
        role: '角色', namespaces: '可修改的命名空间', everywhere: '全部', nowhere: '未指定', self: '当前账号', byFilter: (role: string) => `${role}（由 LDAP 指定）`, without: '未分配权限', gone: '该命名空间不存在', noNamespaces: '没有可供选择的命名空间', unreadable: '当前无法读取集群的命名空间',
        roleNote: {viewer: '可查看所有命名空间，不含 Secret 的内容。', operator: '可查看所有命名空间，但仅可查看指定命名空间中的 Secret 内容；可修改指定的命名空间，并可启动节点和查看节点日志。', administrator: '可执行任何操作，包括管理节点和用户。'} as Record<Role, string>,
        namespacesNote: '可修改所选命名空间中的工作负载、Service、配置和存储卷声明等资源，并可查看和修改其中的 Secret。所选命名空间如尚未设置容器组安全限制，将自动设为“基线”，不允许使用特权容器或挂载节点目录。',
        changeOf: (name: string) => `更改 ${name} 的权限`, save: '保存', changed: (name: string) => `${name} 的权限已更改`, changeText: '保存后，该用户的所有会话将结束，须重新登录，该账号的 AI 工具令牌随之适用新权限。该用户已创建的 kubeconfig 和其他账号的令牌不受影响，如需收回，请在“连接凭据”中吊销。',
        resetOf: (name: string) => `重置 ${name} 的密码`, reset: '重置密码', wasReset: (name: string) => `${name} 的密码已重置`, resetText: '重置后，该用户的所有会话将结束，下次登录时须修改密码。',
        removeOf: (name: string) => `删除用户 ${name}`, removed: (name: string) => `用户 ${name} 已删除`, removeText: '该账号及其权限将被删除，所有会话将立即结束，该账号的 AI 工具令牌随之失效。该用户已创建的 kubeconfig 和其他账号的令牌不受影响，如需收回，请在“连接凭据”中吊销。',
        leaveOf: (name: string) => `移除用户 ${name}`, leave: '移除', left: (name: string) => `用户 ${name} 已移除`, leaveText: '该用户在 K3Nest 中的权限将被移除，所有会话将立即结束，该账号的 AI 工具令牌随之失效。LDAP 服务器上的账号、该用户已创建的 kubeconfig 和其他账号的令牌不受影响，如需收回，请在“连接凭据”中吊销。'
    },
    security: {
        title: '容器组安全限制', titleOf: (namespace: string) => `${namespace} 的容器组安全限制`, menu: '限制容器组对节点的访问权限',
        about: '限制该命名空间中的容器组对所在节点的访问权限，所有用户（包括管理员）创建的容器组均受限制。不限制时，可修改该命名空间的用户能够通过容器组取得节点的 root 权限，进而控制整个集群。',
        levelOf: {privileged: '不限制', baseline: '基线', restricted: '受限'} as Record<SecurityLevel, string>,
        noteOf: {
            privileged: '允许使用特权容器、挂载节点目录以及使用节点的网络和端口。', baseline: '不允许使用特权容器、挂载节点目录、使用节点的网络或端口。多数应用不受影响。',
            restricted: '除“基线”的限制外，还要求容器以非 root 用户运行、移除 Linux 权能并禁止特权提升。许多公开镜像须调整配置后才能运行。'
        } as Record<SecurityLevel, string>,
        undecided: '当前尚未设置。允许操作员修改该命名空间，或创建可编辑该命名空间的连接凭据时，将自动设为“基线”；保存为“不限制”后不再自动设置。',
        unfit: (pods: string) => `以下容器组不符合所选限制，可继续运行，但在更新、删除或驱逐后无法重新创建：${pods}`,
        save: '保存', saved: (namespace: string) => `${namespace} 的容器组安全限制已更改`,
        pod: (pod: string, why: readonly string[]) => `${pod}（${violationsZh(why)}）`, others: (pod: string, count: number) => `${pod} 等 ${count + 1} 个`, semicolon: '；',
        unlimited: (namespace: string) => `${namespace} 的容器组安全限制为“不限制”，可修改该命名空间的用户能够取得节点的 root 权限，进而控制整个集群。`,
        unfitIn: (namespace: string, pods: string) => `${namespace} 中有容器组不符合“基线”限制，可继续运行，但在更新、删除或驱逐后无法重新创建；运行期间，可修改该命名空间的用户可能通过其控制所在节点：${pods}`,
        accounts: (namespace: string, names: readonly string[] | undefined) => `${namespace} 中的${names ? `服务账号 ${names.join('、')} ` : '所有服务账号'}具有适用于整个集群的权限，可修改该命名空间的用户能够借此取得超出该命名空间的权限。`
    },
    segment: {
        files: '下载 k3s', prepare: '准备虚拟机', power: '开机', copy: '传输文件', wait: '等待控制平面节点', install: '安装', ready: '等待就绪',
        move: '驱逐容器组', off: '关机', leave: '移出集群', erase: '删除磁盘',
        access: '创建访问账号', tailnet: '加入网络', test: '容器组互通测试', leaveTailnet: '退出网络', etcd: '退出 etcd', role: '更改角色', resize: '调整资源', servers: '停止其他控制平面节点', reset: '重置 etcd 成员', hostCopy: '传输 headscale', hostInstall: '安装 headscale', hostJoin: '加入网络',
        stopWork: '停止工作负载', newVolume: '创建新存储卷', copyData: '复制数据', compare: '校验数据', bind: '绑定新存储卷', startWork: '启动工作负载', release: '删除原存储卷'
    },
    track: {
        limit: '该步骤开始后，操作无法取消',
        step: (at: number, of: number, name: string) => `${at}/${of} ${name}`,
        label: (name: string, at: number, of: number) => `第 ${at} 步，共 ${of} 步：${name}`
    },
    operation: {
        'node.add': '添加节点', 'node.join': '添加外部节点', 'node.remove': '移除节点', 'node.rebuild': '重建节点', 'node.role': '更改角色', 'node.resize': '调整资源', 'node.start': '启动节点', 'node.drain': '排空节点', 'cluster.recover': '恢复集群', 'headscale.install': '安装 headscale', 'volume.move': '迁移存储卷'
    },
    operationDone: {
        'node.add': '已就绪', 'node.join': '已加入集群', 'node.remove': '已移除', 'node.rebuild': '已重建', 'node.role': '角色已更改', 'node.resize': '资源已调整', 'node.start': '已启动', 'node.drain': '已排空', 'cluster.recover': '集群已恢复', 'headscale.install': 'headscale 已安装', 'volume.move': '存储卷已迁移'
    },
    operationFailed: {
        'node.add': '添加失败', 'node.join': '添加失败', 'node.remove': '移除失败', 'node.rebuild': '重建失败', 'node.role': '角色更改失败', 'node.resize': '资源调整失败', 'node.start': '启动失败', 'node.drain': '排空失败', 'cluster.recover': '集群恢复失败', 'headscale.install': 'headscale 安装失败', 'volume.move': '迁移失败'
    },
    operationState: {queued: '排队中', running: '执行中', waiting: '等待确认', interrupted: '已中断', cancelling: '正在取消', succeeded: '已完成', failed: '失败', cancelled: '已取消'},
    nodes: {
        unknownOf: (total: number) => `共 ${total} 个节点，状态未知`, startingOf: (total: number) => `共 ${total} 个节点，正在启动`, noHistory: '暂无操作记录', add: '添加节点',
        summary: (ready: number, total: number) => ready === total ? `共 ${total} 个节点，全部就绪` : `共 ${total} 个节点，${ready} 个就绪`,
        cpus: (count: number) => `${count} 核`,
        pods: (count: number) => `${count} 个容器组`,
        addresses: {public: '公网 IP', lan: '局域网 IP', host: '主机名', cluster: '集群内 IP'}, version: 'k3s 版本', disk: '磁盘', role: '角色', roles: ROLES, duty: {controlPlane: '控制平面', etcd: 'etcd', workloads: '工作负载', tainted: '有污点'}, dutyNote: {controlPlane: '运行 API Server、调度器和控制器管理器', etcd: 'etcd 成员，保存集群数据', workloads: '新的容器组可调度到该节点', tainted: '该节点设有污点，仅具有相应容忍度的容器组可调度到该节点'}, machine: '规格',
        close: '停止调度', open: '恢复调度', closed: (name: string) => `${name} 已停止调度，现有容器组继续运行`, opened: (name: string) => `${name} 已恢复调度`, drain: '排空节点…', marks: '标签和污点…',
        remove: '移除', rebuild: '销毁并重建…', recover: '以该节点恢复集群…',
        stopped: (step: string) => `停止于“${step}”`,
        started: (time: string) => `开始时间：${time}`,
        machineOn: '虚拟机仍在运行，磁盘未更改', machineOff: '虚拟机未启动',
        lastLines: 'k3s 日志末尾', noRetry: '系统不会自动重试，须由管理员处理。', lastLine: '串口最新输出',
        podsHere: '该节点上的容器组', noPods: '该节点上没有容器组', carries: '该节点上的工作负载', gone: '节点不存在', goneText: '该节点可能已被移除，相关信息见“操作记录”。', back: '返回集群结构'
    },
    lan: {
        set: '设置', change: '更改', save: '保存', none: '未设置', title: (name: string) => `${name} 的局域网 IP`,
        text: '局域网内的其他设备可通过该 IP 访问此节点的端口，包括 NodePort 和 LoadBalancer 类型的 Service。SSH、Kubernetes API、etcd、kubelet 和容器网络的端口不开放。',
        note: (subnets: string) => `须为 ${subnets} 中未被占用的地址，并避开路由器自动分配（DHCP）的地址范围。留空则不使用局域网 IP。`,
        wrong: '请输入 IPv4 地址',
        ofNumber: (n: number) => `第 ${n} 台虚拟机的局域网 IP`, twice: '与其他节点的局域网 IP 重复',
        missing: '无法设置：K3Nest 容器未接入局域网',
        inactive: '未生效：K3Nest 容器未接入该网段',
        saved: (name: string, address: string) => `${name} 的局域网 IP 已设为 ${address}`, removed: (name: string) => `${name} 不再使用局域网 IP`
    },
    tailnet: {
        title: '外部节点网络',
        status: '网络状态',
        intro: '局域网或云上的机器可作为外部节点加入集群。外部节点与虚拟机之间通过 Tailscale 网络通信，该网络由自建的 headscale 控制服务器管理；K3Nest 不使用 Tailscale 的官方服务与官方中继。K3Nest 容器作为路由器加入该网络，并通告虚拟机及其容器组的网段。',
        state: {off: '未设置', joining: '正在加入', on: '已加入', failed: '未能加入'},
        server: '控制服务器', version: 'headscale 版本', tag: '成员标签', router: '路由器', address: '网络地址', online: '在线', offline: '离线',
        routes: '通告的网段', approved: '已批准', waiting: '待批准', relays: '中继', official: 'Tailscale 官方中继', noRelays: '尚未获取中继信息', keyExpires: 'API 密钥有效期至',
        notHere: '当前环境未运行集群，K3Nest 容器无法作为路由器。',
        ways: {install: '在主机上安装 headscale', existing: '连接已有的 headscale'}, install: '安装并加入', installTitle: '安装 headscale',
        installText: '在一台具有公网 IP 的独立主机上安装 headscale 及其中继，无需域名。系统须为 Ubuntu 22.04 及以上版本或 Debian 12 及以上版本，并放行 TCP 443 和 UDP 3478 端口；该主机不作为集群节点使用。',
        hostNote: '公网 IP，K3Nest 容器和所有外部机器都须能够访问', secretNote: '仅用于本次安装，不会保存或记录',
        import: '导入连接信息', importNote: '由另一个 K3Nest 导出的文件', authority: '根证书（可选）', authorityThere: '已设置根证书', authorityNote: '控制服务器使用自签名证书时填写，PEM 格式。',
        export: '导出连接信息', exportTitle: '导出连接信息', exportText: '用于在另一个 K3Nest 中连接同一个 headscale。文件中包含新创建的 API 密钥，拥有该密钥即可管理整个网络，请妥善保管。', exportGo: '创建并下载', exported: '连接信息已下载',
        settings: '设置', change: '更改设置',
        url: '控制服务器地址', urlNote: 'headscale 的访问地址，例如 https://hs.example.org',
        name: 'K3Nest 在网络中的名称', nameBySelf: '自动分配', nameNote: (name: string | undefined, kept: boolean) => ['用于区分共用同一 headscale 的多个 K3Nest。', ...name ? [`路由器名称为 ${name}-router，成员标签为 tag:${name}。`] : [], kept ? '留空则沿用当前名称。' : '留空则自动分配。'].join(''), advanced: '高级设置',
        held: (nodes: string) => `网络中仍有外部节点（${nodes}），无法更改`,
        key: 'API 密钥', keyNote: '在 headscale 所在主机执行 headscale apikeys create 生成。该密钥拥有控制服务器的全部权限，仅保存在 K3Nest 容器内，不会显示、记录或发送至控制服务器以外的地址。',
        keyKept: '留空则沿用已保存的密钥',
        wrong: {url: '请输入以 http:// 或 https:// 开头的地址', name: '仅可包含小写字母、数字和连字符，以字母开头，2 至 42 个字符', key: '请输入有效的 API 密钥。更改控制服务器地址后须重新输入。'},
        test: '测试', tested: '测试结果', stale: '设置已更改，请重新测试', save: '保存并加入', saved: '设置已保存，K3Nest 容器正在加入网络',
        retry: '重新加入', retried: 'K3Nest 容器正在重新加入网络',
        forget: '退出网络…', forgetTitle: '退出外部节点网络', forgetText: 'K3Nest 容器将退出该网络，删除路由与防火墙规则，并删除已保存的设置和 API 密钥。', forgetSubmit: '退出网络', forgotten: 'K3Nest 容器已退出外部节点网络'
    },
    machine: {
        kind: '节点类型', vm: '虚拟机', external: '外部机器',
        needsNetwork: '外部节点网络尚未就绪，暂时无法添加外部机器。', toNetwork: '查看外部节点网络',
        host: '地址', hostNote: 'K3Nest 容器可访问的 IP 地址或主机名。系统须为 Ubuntu 22.04 及以上版本或 Debian 12 及以上版本。', port: 'SSH 端口',
        user: '用户', userNote: '可使用 sudo 的用户，或 root', auth: '登录方式', password: '密码', key: '私钥', passphrase: '私钥密码', sudoPassword: 'sudo 密码',
        sudoNote: 'sudo 要求输入密码时填写', secretNote: '仅用于创建 K3Nest 的访问账号，不会保存或记录',
        name: '节点名称', nameNote: '在集群中的名称。机器自身的主机名不会改变。',
        wrong: {host: '请输入 IP 地址或主机名', port: '请输入 1 至 65535 之间的端口号', user: '用户名格式不正确', password: '请输入密码', key: '请粘贴 PEM 或 OpenSSH 格式的私钥', name: '仅可包含小写字母、数字和连字符，且不能是 node 加数字', taken: '该名称已被使用'},
        next: '下一步', back: '上一步', same: '指纹一致，继续',
        whoText: (address: string) => `${address} 出示了以下主机密钥。此时尚未发送任何密码或私钥。`,
        algorithm: '算法', fingerprint: '指纹',
        compare: '请在该机器的控制台上执行以下命令，确认指纹一致后再继续。如指纹不一致，当前连接的可能不是该机器。',
        checking: '正在登录并检查该机器，不会进行任何修改',
        found: '检查结果',
        submit: (name: string) => name ? `添加 ${name}` : '添加',
        externalKind: '外部机器', system: '操作系统'
    },
    structure: {
        rangesWill: (pods: string, services: string) => `集群网段：容器组 ${pods}，Service ${services}。集群创建后无法更改。`, end: '删除集群', applyAndRemove: (what: string) => `应用并移除 ${what}`, countOf: (count: number) => `${count} 个节点`, machines: (count: number) => `添加 ${count} 台虚拟机`, busy: (names: string) => `${names} 正在执行其他操作，完成后方可应用`, dropped: (names: string) => `${names} 的更改已不适用，已从待应用的更改中去除`, replaced: (name: string, was: string) => `${name} 原有的更改（${was}）已被取代`, addServer: '添加控制平面节点', begin: {server: '至少需要一个控制平面节点', agent: '可选，也可稍后添加'}, bands: ROLES,
        empty: '集群尚未创建', emptyText: '添加节点后即可创建集群，其中至少一个须为控制平面节点。', none: '没有节点', dropHere: '将节点拖到此处，或点击“添加节点”',
        newVm: (number?: number) => number ? `新虚拟机 ${number}` : '新虚拟机',
        drag: (name: string) => `拖动 ${name}`, resize: '调整资源…', resizeTitle: (name: string) => `调整 ${name} 的资源`, diskGrows: '磁盘只能增大。',
        leave: '移除', drop: '取消添加', undo: '撤销此更改', undoAll: '全部撤销', plan: '加入待应用的更改', becomes: (size: string) => `改为 ${size}`,
        tag: {new: '待添加', role: (role: NodeRole) => `待改为${ROLES[role]}`, size: '待调整资源', leaving: '待移除'},
        changes: (count: number) => `${count} 项更改尚未应用`, comma: '、', look: '查看并应用', lookNew: '查看并创建',
        applyTitle: '应用更改', createTitle: '创建集群', apply: '应用', create: '创建', back: '返回', checking: '正在检查这些更改', ordered: '更改已提交，正在依次执行',
        ranges: '集群网段', rangesShort: '集群网段', rangesFixed: '集群创建后无法更改。', rangesSaved: '网段已保存', save: '保存',
        rangeOf: {pods: '容器组', services: 'Service', machines: '虚拟机'}, machinesNote: '由 K3Nest 容器的环境变量 NET_PREFIX 指定',
        rangeWrong: (example: string, from: number, to: number) => `请输入前缀长度为 ${from} 至 ${to} 的网段，例如 ${example}`,
        typeCount: (count: string) => `有 ${count} 个节点的更改将丢失数据，请输入 ${count} 以确认`,
        step: {
            create: (name: string) => `在 ${name} 上创建集群`, add: (names: string, role: NodeRole) => `添加 ${names}（${ROLES[role]}）`, role: (name: string, role: NodeRole) => `将 ${name} 改为${ROLES[role]}`,
            resize: (name: string) => `调整 ${name} 的资源`, remove: (name: string) => `移除 ${name}`, overSsh: (host: string) => `通过 SSH 在 ${host} 上安装 k3s`,
            machine: (size: string) => `创建虚拟机：${size}`, sizes: (was: string, size: string) => `${was} 改为 ${size}`, destroyed: '移出集群，并删除虚拟机及其磁盘', unregistered: '移出集群和外部节点网络'
        }
    },
    adding: {
        title: '添加节点',
        count: '数量', cpus: 'CPU', memory: '内存', disk: '磁盘', more: '增加', fewer: '减少'
    },
    removing: {
        
        lost: '以下后果须逐项确认', note: '说明', steps: '执行步骤',
        type: (name: string) => `请输入 ${name} 以确认`,
        
        ticks: (count: number) => `尚有 ${count} 项未确认`,
        
        wayBack: (step: string) => `“${step}”开始后，操作无法取消`
    },
    rebuilding: {
        title: (name: string) => `销毁并重建 ${name}`,
        lossText: (_name: string) => '该节点的磁盘将被删除，随后以相同的名称和规格重新创建。',
        text: (_name: string) => '该节点的磁盘将被删除，随后以相同的名称和规格重新创建。',
        submit: (name: string) => `销毁并重建 ${name}`, looking: '正在检查该节点上的资源'
    },
    draining: {
        title: (name: string) => `排空 ${name}`,
        lossText: (name: string) => `${name} 将停止调度，其上的容器组将被驱逐，由控制器重新创建并调度到其他可用节点。没有控制器管理的容器组将被删除，且不会重新创建。完成后节点保持不可调度，直至恢复调度。`,
        text: (name: string) => `${name} 将停止调度，其上的容器组将被驱逐，由控制器重新创建并调度到其他可用节点。完成后节点保持不可调度，直至恢复调度。`,
        submit: (name: string) => `排空 ${name}`, looking: '正在检查该节点上的容器组'
    },
    marks: {
        title: (name: string) => `${name} 的标签和污点`, taints: '污点', addTaint: '添加污点', save: '保存', saveAndEvict: (count: number) => `保存并驱逐 ${count} 个容器组`,
        labelsNote: '工作负载可通过“节点选择”仅调度到具有指定标签的节点。', taintsNote: '未设置相应容忍度的容器组不会调度到该节点。',
        effectOf: {NoSchedule: '禁止调度', PreferNoSchedule: '尽量避免调度', NoExecute: '禁止调度并驱逐'} as Record<string, string>,
        system: (count: number) => `系统标签（${count}）`, systemTaints: (names: string) => `由系统管理的污点：${names}`,
        evicts: (count: number) => `保存后，以下 ${count} 个容器组将立即被驱逐：`, saved: (name: string) => `${name} 的标签和污点已保存`,
        wrong: {invalid: '键或值的格式不正确', system: '该名称由系统管理，不可使用', twice: '重复'} as Record<string, string>
    },
    recovering: {
        title: (name: string) => `以 ${name} 恢复集群`,
        lossText: (name: string) => `etcd 的在线成员未过半数，集群已停止响应。仅在确定其他控制平面节点无法重新上线时执行此操作。执行后，集群将以 ${name} 上的 etcd 数据继续运行。`,
        text: (name: string) => `集群已停止响应。执行后，${name} 将成为 etcd 的唯一成员，集群以其现有的 etcd 数据继续运行。`,
        submit: (name: string) => `以 ${name} 恢复集群`, looking: '正在检查集群状态'
    },
    activity: {anyway: (what: string) => `仍要${what}`, title: '操作记录', running: '正在执行', past: '历史记录', none: '当前没有正在执行的操作', noneText: '添加、移除或重建节点以及迁移存储卷等耗时操作将在此处显示进度，并保留历史记录。', by: (name: string) => `操作人：${name}`, supervisor: 'K3Nest', command: 'K3Nest 命令行', cancel: '撤销', steps: '步骤', log: '日志', noLog: '暂无日志', stopped: '操作已停止，请选择后续处理方式。',
        choice: {continue: '继续', retry: '重试', restore: '恢复原状', force: '强制继续', cancel: '取消操作'},
        restoreText: '已执行的步骤将被撤销。', forceText: {WAIT_BUDGET: '忽略干扰预算（PodDisruptionBudget），直接删除上述容器组。', WAIT_PODS: '不再等待容器组终止，直接执行后续步骤。', WAIT_NEW_LOSSES: '上述数据将永久丢失。', WAIT_MOVE_START: '原节点上的数据将被删除，且无法恢复。', other: '跳过等待，直接执行后续步骤。'}},
    settings: {
        brand: '名称和标志', brandName: '名称', brandNameWrong: '须为 1 至 30 个字符', brandLogo: '标志', brandChoose: '选择图片', brandUsual: '恢复默认', brandSaved: '名称和标志已保存',
        brandLogoNote: '支持 PNG、JPEG、WebP 和 SVG，建议使用正方形图片。较大的 PNG、JPEG 和 WebP 图片将自动缩小，SVG 文件不得超过 130 KiB。',
        brandNote: '显示在页面左上角、浏览器标签页和登录页。登录页无需登录即可查看，请勿填写不宜公开的内容。',
        look: '外观', theme: '主题', system: '跟随系统', light: '浅色', dark: '深色', language: '语言', transparency: '透明效果', transparencyNote: '导航栏和菜单以半透明方式显示', keys: '单键快捷键',
        k3s: 'k3s 下载源', k3sGithub: 'GitHub', k3sMirror: '国内镜像站', k3sCustom: '自定义地址', k3sUrl: '下载地址', k3sUrlNote: '文件须与 k3s 在 GitHub 发布的文件相同，并位于“下载地址/版本/文件名”。', k3sUrlWrong: '请输入以 http:// 或 https:// 开头的地址，不含用户名和密码',
        k3sNote: '安装节点时，尚未缓存的 k3s 文件将从此处下载，并按该来源公布的校验值进行校验。更改仅对新的下载生效，正在进行的下载不受影响。', k3sSave: '保存', k3sSaved: 'k3s 下载源已保存',
        keysNote: '例如按 / 筛选，按 ? 显示快捷键列表', about: '关于 K3Nest', aboutText: '在单个容器中运行的多节点 k3s 集群', licences: '第三方软件许可', licencesCount: (count: number) => `共 ${count} 个软件包`, licencesMain: '主要组件', licencesAll: '全部软件包', licencesSystem: '系统组件', licencesSystemNote: '许可证全文位于容器内的 /usr/share/doc。', licencesDownloaded: '首次启动时下载', licencesVarious: '多种许可证', licencesLost: '许可证列表加载失败'
    },
    pages: {
        gone: '页面不存在', goneText: '请检查访问地址是否正确。'
    },
    change: {
        restart: (name: string) => `重启 ${name}`, scale: (name: string) => `调整 ${name} 的副本数`, start: (name: string) => `启动 ${name}`, image: (name: string) => `调整 ${name} 的镜像版本`,
        pause: (name: string) => `暂停 ${name} 的更新`, resume: (name: string) => `恢复 ${name} 的更新`, autoscale: (name: string) => `${name} 的自动伸缩`, remove: (name: string) => `删除 ${name}`,
        rollBack: (name: string) => `回滚 ${name}`, layer: (name: string) => `设置 ${name} 的分层`,
        restartText: '容器组将按更新策略重新创建，配置保持不变。', restartOne: '当前仅有 1 个副本，重启期间服务可能短暂中断。',
        restartNodes: '各节点上的容器组将按更新策略重新创建，配置保持不变。',
        replicas: '副本数', now: (count: number) => `当前 ${count}`, toZero: (count: number) => `工作负载将停止运行，不再提供服务。当前副本数 ${count} 将被记录，供再次启动时使用。`,
        imageOf: (name: string) => `${name} 的镜像`, imageText: '系统将拉取新镜像，并按更新策略替换容器组。', init: '初始化容器',
        versions: '历史版本', version: (number: number) => `版本 ${number}`, present: '当前版本', same: '容器组配置无变化', noVersions: 'Kubernetes 中没有可回滚的历史版本',
        rollBackText: '容器组配置将发生以下变化，容器组将按更新策略替换。', nothing: '无', more: (count: number) => `另有 ${count} 处`,
        pauseText: '暂停后，对容器组配置的修改不会立即生效，正在运行的容器组保持不变。恢复更新后，期间的全部修改将一次性生效。', resumeText: '暂停期间对容器组配置的修改将生效，容器组将按更新策略替换。',
        removeText: '该工作负载及其容器组将被删除，且无法恢复。', removeStays: '以下关联资源将予以保留：Service、网关路由、应用路由、ConfigMap、Secret、存储卷声明及自动伸缩配置。', removeType: (name: string) => `请输入 ${name} 以确认删除`, removed: '已提交删除',
        layerText: '分层仅以标签形式保存在工作负载上，不会触发重启。',
        goRestart: '重启', goScale: (count: number) => `调整为 ${count}`, goStop: '停止', goStart: (count: number) => `启动 ${count} 个副本`, goImage: '应用', goPause: '暂停更新', goResume: '恢复更新', goRemove: '删除', goRollBack: (number: number) => `回滚至版本 ${number}`, goLayer: '保存',
        paused: '该工作负载的更新已暂停，恢复更新后本次变更方可生效。',
        keeper: {helm: (name: string) => `该工作负载由 Helm Release ${name} 管理。通过 Helm 升级时，本次变更会与其冲突或被覆盖。`, owner: (name: string) => `该工作负载由 ${name} 管理，本次变更可能被立即还原。`, autoscaler: (name: string) => `副本数由 ${name} 自动伸缩，手动调整的结果将被覆盖。`},
        conflict: '该资源在此期间已被修改，本次变更未提交。', seen: '此前的值', found: '当前的值', again: '基于当前值重新编辑',
        surplus: '除本次变更外，集群中的其他组件还将引入以下变化：', anyway: '仍要执行',
        sent: '正在执行', done: '已完成', failed: '变更后状态异常', background: '关闭此窗口不影响操作继续执行。',
        reading: '正在读取当前状态', layered: (count: number, of: number) => `已保存 ${count}/${of}`, notLayered: (count: number) => `${count} 个保存失败：`, readOnly: '只读', readOnlyText: '当前角色仅可查看该命名空间，无修改权限'
    },
    create: {
        title: {yaml: '通过 YAML 创建', import: '导入', namespace: '创建命名空间'},
        about: {yaml: '支持同时创建多个资源', import: '从 YAML 文件创建，例如其他命名空间导出的工作负载'},
        variable: '变量名', value: '值', addVariable: '添加环境变量', drop: (name: string) => name ? `删除 ${name}` : '删除该变量',
        resources: '资源配置', cpuRequest: 'CPU 请求', cpuLimit: 'CPU 限制', memoryRequest: '内存请求', memoryLimit: '内存限制', resourcesNote: '请求用于调度，限制为可使用的上限。留空表示不设置。',
        namespaceName: '命名空间名称', defaultNamespace: '默认命名空间', defaultNamespaceNote: '用于未在 YAML 中指定命名空间的资源',
        yamlHint: '在此粘贴或输入 YAML，多个资源以 --- 分隔',
        next: '下一步', back: '上一步', checking: '正在校验', go: '创建', goAll: (count: number) => `创建 ${count} 个资源`, again: '重试', making: '正在创建',
        reviewed: 'Kubernetes 校验已通过，确认后将创建以下资源。', stuck: '以下资源存在问题，请返回修改。', nothingNew: '以下资源均已存在，无需创建。', partly: '部分资源未创建，已创建的资源予以保留。',
        state: {new: '将创建', later: '依赖同批创建的其他资源，将在创建时校验', made: '已创建', exists: '已存在，不作修改'}, notMade: '未创建', taken: '同名资源已存在，请更换名称', unknownKind: (kind: string) => `集群中不存在资源类型 ${kind}`,
        line: (line: number) => `第 ${line} 行：`, fault: {syntax: 'YAML 语法错误', noKind: '缺少 apiVersion 或 kind', noName: '缺少 metadata.name', empty: '请输入 YAML 内容', large: '文件不能超过 8 MiB', unread: '文件读取失败'},
        choose: '选择文件', chooseNote: '支持 .yaml、.yml 和 .json，可同时选择多个文件。', homes: (names: string) => `文件中的资源属于以下命名空间：${names}`, here: (name: string) => `全部创建到 ${name}`, own: '保留原命名空间',
        problem: {required: '必填项', name: '仅支持小写字母、数字和连字符，不超过 63 个字符'}
    },
    creation: {
        title: '创建工作负载', titleOf: (kind: string) => `创建${kind}`, text: '填写基本信息和容器信息后即可创建，其余部分按需设置。', review: '确认创建', open: '打开工作负载', made: (name: string) => `${name} 已创建`,
        wrong: (count: number) => `${count} 处填写有误，请修正后创建`, leave: '填写的内容尚未提交，离开后将丢失。', discard: '放弃创建', nameOf: '<名称>', labelNote: (label: string) => `系统将自动添加标签 ${label}，并作为选择算符使用。`,
        kindNote: {
            Deployment: '适用于无状态应用，可随时增减副本并滚动更新。', StatefulSet: '适用于有状态应用，每个容器组具有固定的名称和独立的存储卷。', DaemonSet: '在每个节点上运行一个容器组，适用于日志采集、监控等组件。',
            CronJob: '按照调度计划定期运行任务。', Job: '运行至成功结束的一次性任务，创建后立即开始运行。'
        }
    },
    keep: {
        title: {ConfigMap: '创建 ConfigMap', Secret: '创建 Secret'}, newCredentials: '创建镜像拉取凭据',
        form: {entries: 'Opaque', registry: '镜像仓库凭据', tls: 'TLS 证书'}, formNote: {entries: '自定义的键值，例如数据库密码。', registry: '用于登录私有镜像仓库并拉取镜像。', tls: '证书及其私钥，可用于网关和应用路由的 HTTPS。'},
        data: '数据', keyHint: '键，例如 app.properties', add: '添加一项', paste: '从 .properties / .ini 粘贴', pasteNote: '每行一项，格式为“键=值”。注释和分节名称将被忽略，同名的键将被覆盖。', take: (count: number) => `导入 ${count} 项`,
        server: '仓库地址', serverNote: '与镜像名称中的仓库地址一致。', user: '用户名', password: '密码', certificate: '证书（tls.crt）', secretKey: '私钥（tls.key）',
        fixed: '创建后不可修改', fix: '设为不可修改', fixedNote: '启用后无法修改内容，也无法取消此设置，只能删除后重新创建。', isFixed: '该资源已设置为不可修改，只能删除后重新创建。', seen: '以下显示该 Secret 的实际值，本次查看已记入审计日志。', same: '内容未发生变化',
        leave: '填写的内容尚未提交，关闭后将丢失。', clash: '该资源在编辑期间已被修改，本次内容未保存。请关闭后重新打开。',
        problem: {required: '必填项', name: '仅支持小写字母、数字、连字符和点，且以字母或数字开头和结尾', key: '键仅支持字母、数字、连字符、下划线和点', twice: '键重复', server: '仓库地址不能包含空格', pem: '内容须为 PEM 格式', large: '数据总量不能超过 1 MiB'}
    },
    entry: {
        title: {Service: '创建 Service', HTTPRoute: '创建 HTTP 路由', GRPCRoute: '创建 gRPC 路由', TLSRoute: '创建 TLS 路由', TCPRoute: '创建 TCP 路由', UDPRoute: '创建 UDP 路由', Ingress: '创建应用路由'}, text: {Service: '为一组容器组提供稳定的访问地址。', HTTPRoute: '通过网关将集群外部的 HTTP 请求按域名和路径转发到 Service，或跳转到其他地址。', GRPCRoute: '通过网关将集群外部的 gRPC 调用按域名、服务和方法转发到 Service。', TLSRoute: '通过网关将集群外部的 TLS 连接按域名转发到 Service，适用于不使用 HTTP 的应用。', TCPRoute: '将网关端口收到的 TCP 连接转发到 Service。', UDPRoute: '将网关端口收到的 UDP 数据包转发到 Service。', Ingress: '通过入口控制器将集群外部的 HTTP 请求按域名和路径转发到 Service。'},
        selector: '选择算符', selectorNote: '请求将转发到具有以下全部标签的容器组。', from: '从工作负载带入', fromNote: '自动填写所选工作负载的标签和端口。',
        matches: (count: number) => `当前匹配 ${count} 个容器组`, matchesNone: '没有匹配的容器组，该 Service 将无法访问。', early: '包含未就绪的容器组', earlyNote: '容器组就绪之前即可通过域名访问，常用于集群成员相互发现。',
        rules: '转发规则', rulesNote: '按域名和路径将请求转发到对应的 Service。', clash: (address: string, by: string) => `${address} 已由路由 ${by} 使用，重复配置后无法确定流量的转发目标。`, anyAddress: '“所有域名”', other: '默认后端', otherNote: '未匹配任何规则的请求将转发到此处，可不设置。'
    },
    service: {
        ways: '访问地址', inside: '集群内部', outside: '集群外部', leadsTo: '指向', closed: (names: string) => `以下节点没有可用的局域网 IP，无法通过节点地址从集群外部访问：${names}。`,
        backends: '后端', notReady: '未就绪', noBackends: '没有后端，访问该 Service 将失败。请检查选择算符和对应的容器组。',
        leading: '指向该 Service 的路由', noLeading: '暂无'
    },
    route: {
        kinds: {HTTPRoute: 'HTTP 路由', GRPCRoute: 'gRPC 路由', TLSRoute: 'TLS 路由', TCPRoute: 'TCP 路由', UDPRoute: 'UDP 路由'}, short: {HTTPRoute: 'HTTP', GRPCRoute: 'gRPC', TLSRoute: 'TLS', TCPRoute: 'TCP', UDPRoute: 'UDP'}, create: '创建网关路由', hostOrPort: '域名或端口',
        gatewayWithout: (kind: string) => `该网关没有适用于 ${kind}的监听器，路由将不会生效。`, listener: '端口', noTls: (hosts: string) => `网关未开放 ${hosts} 的 TLS 访问，路由对上述域名不生效。须在“网关”页面添加域名，协议选择 TLS。`,
        service: 'gRPC 服务', method: '方法', anyService: '所有服务', anyMethod: '所有方法', addCall: '添加匹配条件', callsNote: 'gRPC 调用匹配某条规则的任一条件时，转发到该规则的后端。服务名称应填写包含包名的全名。',
        title: 'HTTP 路由', note: '通过网关将集群外部的请求按域名和路径转发到 Service。', add: '添加 HTTP 路由', none: '没有指向该工作负载的 HTTP 路由', drop: (name: string) => `删除 HTTP 路由 ${name}`,
        gatewayRefuses: '该网关不接受此命名空间的路由。', httpsThere: '网关已为所填域名配置证书。如需停用 HTTPS，请在“网关”页面删除相应域名；已启用跳转的路由须先关闭跳转。', httpsAdd: (host: string) => `勾选后为 ${host} 选择证书，域名和证书将立即添加到网关。`, httpsMissing: (hosts: string) => `网关未为 ${hosts} 配置证书，须由管理员在“网关”页面添加。`, redirect: 'HTTP 请求自动跳转到 HTTPS', redirectOn: '通过 HTTP 访问时，跳转到相同地址的 HTTPS。', redirectOff: '可同时通过 HTTP 和 HTTPS 访问。', redirectApart: '所填域名在网关上使用不同的 HTTPS 端口，无法自动跳转。', httpsOf: {off: '未启用', on: '已启用', redirect: '已启用，HTTP 自动跳转'}, way: '访问方式', gateway: '网关', gatewayLost: '该网关不存在或未就绪，路由将不会生效。', noGateway: '集群中没有网关，路由将不会生效。', hostsNote: '可选择网关已有的域名或直接输入，多个域名以逗号分隔。以 *. 开头表示泛域名。', wildNote: '泛域名匹配该域名下的所有子域名。如该路由仅用于一个应用，请将 * 替换为具体名称，例如 www。',
        rulesNote: '请求匹配某条规则的任一路径时，按该规则处理。', does: '处理方式', passOn: '转发到 Service', sendTo: '跳转到其他地址', target: '目标域名', sameScheme: '与请求相同', usualPort: '默认', lasting: '跳转类型', lastingOf: {301: '永久跳转（301）', 302: '临时跳转（302）', 303: '临时跳转（303）', 307: '临时跳转（307）', 308: '永久跳转（308）'} as Record<string, string>, sendNote: '跳转时保留请求的路径和查询参数。', sendNoteQuery: '跳转时保留请求的查询参数。', sendNoteLasting: '浏览器会缓存永久跳转，修改或取消后，此前访问过该地址的浏览器可能仍跳转到原目标地址。', rules: '路由规则', sendsTo: (to: string) => `跳转到 ${to}`, rule: (n: number) => `规则 ${n}`, dropRule: (n: number) => `删除规则 ${n}`, addRule: '添加规则', matchOf: {PathPrefix: '前缀匹配', Exact: '精确匹配', RegularExpression: '正则表达式'} as Record<string, string>,
        addBackend: '添加后端', weight: '权重', weightNote: '流量按权重比例分配到各后端。', otherBackend: '位于其他命名空间或不是 Service，保持不变'
    },
    copying: {
        title: (name: string) => `复制 ${name}`, text: (source: string) => `以 ${source} 为模板创建新的工作负载，修改内容不影响原工作负载。`,
        labels: (pairs: string, name: string) => `用于选择容器组的标签 ${pairs} 已移除，改用 app.kubernetes.io/name=${name}，原有的 Service 不会将请求转发到新的工作负载。`,
        claims: (names: string) => `存储卷声明 ${names} 不与原工作负载共用，将以相同设置新建，不包含原有数据。`, routes: (names: string) => `HTTP 路由 ${names} 未复制，以免两个工作负载使用相同的域名和路径。如有需要，可在“服务与路由”中添加。`, ingresses: (names: string) => `应用路由 ${names} 未复制，以免两个工作负载使用相同的域名和路径。如有需要，可在“服务与路由”中添加。`,
        volume: {newClaim: '以相同的存储类和访问模式新建存储卷声明，不包含原有数据。', newTemplate: '以相同的存储类和访问模式，为每个容器组分别创建存储卷声明。创建后不可修改。'} as Record<string, string>,
        size: (size: string) => `实际容量与原声明相同，为 ${size}。修改后以填写的数值为准。`,
        missing: (what: string) => `命名空间中不存在以下被引用的资源，容器组可能无法启动：${what}`
    },
    carry: {
        about: '保存为 YAML 文件', title: '导出工作负载', text: '将所选的工作负载及其关联资源保存为 YAML 文件，可通过“导入”在其他命名空间或集群中重新创建。', beside: '关联资源', besideNote: '所选工作负载使用的配置和存储，以及访问入口和自动伸缩。', nothing: '所选工作负载没有关联资源。',
        kinds: {Service: 'Service', HTTPRoute: 'HTTP 路由', GRPCRoute: 'gRPC 路由', TLSRoute: 'TLS 路由', TCPRoute: 'TCP 路由', UDPRoute: 'UDP 路由', Ingress: '应用路由', HorizontalPodAutoscaler: '自动伸缩', PersistentVolumeClaim: '存储卷声明'} as Record<string, string>,
        left: '不包含的内容', secrets: 'Secret 不会写入文件，请在目标命名空间中另行创建：', accounts: '服务账号及其权限不会写入文件：', given: '命名空间、集群 IP 和节点端口不会写入文件，由目标集群重新分配。', data: '存储卷声明仅导出其设置，不包含存储卷中的数据。',
        go: (count: number) => `导出 ${count} 个资源`, saved: (count: number) => `已导出 ${count} 个资源`, lost: (names: string) => `以下资源被引用但不存在，未能导出：${names}`,
        head: (namespace: string, time: string) => `由 K3Nest 导出，原命名空间：${namespace}，时间：${time}`, noSecrets: (names: string) => `未包含的 Secret：${names}`, noAccounts: (names: string) => `未包含的服务账号：${names}`
    },
    images: {
        about: '同时修改多个工作负载', title: '调整镜像版本', text: '同时修改多个工作负载的镜像，确认后统一提交。', none: '该命名空间中没有可调整镜像的工作负载', find: '筛选', findHint: '名称、容器或镜像', picked: '仅显示所选的工作负载。', all: '显示全部',
        same: (count: number) => `应用到其余 ${count} 个使用相同镜像的容器`, undo: '撤销', changed: (count: number, of: number) => `已修改 ${of} 个工作负载中的 ${count} 个镜像`, reset: '全部撤销', go: '下一步', review: (count: number) => `调整 ${count} 个工作负载的镜像`, apply: '执行变更',
        wrong: '镜像名称不能包含空格，请返回修改。', paused: (names: string) => `以下工作负载的更新已暂停，恢复更新后变更方可生效：${names}`
    },
    cluster: {
        usual: (name: string) => `${name}（默认）`, figures: '集群统计',
        share: (percent: number) => `已使用 ${percent}%`, without: (count: number) => `${count} 个节点未计入`, roles: (servers: number, agents: number) => [servers ? `${servers} 个控制平面节点` : '', agents ? `${agents} 个工作节点` : ''].filter(Boolean).join('，'),
        notReady: (count: number) => `${count} 个未就绪`, volumesOf: (size: string) => `总容量 ${size}`, noVolumes: '暂无存储卷',
        info: '集群信息', kubernetes: 'Kubernetes 版本', made: '创建时间', architecture: '架构', storageClass: '存储类', none: '无', ingressClass: '入口类', addons: '扩展组件', noAddons: '未安装',
        warnings: '最近的警告事件', noWarnings: '暂无警告事件', noOthers: '暂无其他警告事件', operations: '最近的操作', allOperations: '查看全部', allNamespaces: (count: number) => `显示全部 ${count} 个命名空间`
    },
    scalers: {
        title: '创建自动伸缩', target: '伸缩目标', measures: '指标（当前 / 目标）', now: '当前副本', and: '，', others: (count: number) => `其他 ${count} 项`, lost: '伸缩目标可能已被删除。可删除该自动伸缩，或通过 YAML 修改其目标。', none: '为工作负载启用自动伸缩后，将在此处显示。',
        choose: '请选择需要自动伸缩的工作负载。', allHave: '该命名空间中没有可选的部署或有状态副本集，或均已启用自动伸缩。'
    },
    claim: {
        create: '创建存储卷声明', title: '存储信息', storageClass: '存储类', usual: (name: string) => `默认（${name}）`, mode: '访问模式', modeOf: {ReadWriteOnce: '单节点读写', ReadWriteMany: '多节点读写', ReadOnlyMany: '多节点只读', ReadWriteOncePod: '单容器组读写'} as Record<string, string>,
        phase: '状态', phaseOf: {Bound: '已绑定', Pending: '未绑定', Lost: '已丢失'} as Record<string, string>, leaving: '正在删除', capacity: '容量', growing: (size: string) => `正在扩容至 ${size}`, volume: '存储卷', usedBy: '使用方', from: '数据来源', empty: '无（空存储卷）', snapshot: (name: string) => `快照 ${name}`,
        grow: '扩容', growOf: (name: string) => `扩容 ${name}`, sizeNow: (size: string) => `当前容量为 ${size}。`, sizeNext: '新容量', growNote: '扩容后无法缩小。', grown: (name: string, size: string) => `${name} 正在扩容至 ${size}`,
        move: '迁移', moveOf: (name: string) => `迁移 ${name}`, moveText: '将存储卷中的数据复制到目标节点。工作负载在目标节点上就绪后，原节点上的数据将被删除。', at: '当前节点', moveTo: '目标节点', moveChoose: '选择节点', moveLooking: '正在检查', moveGo: '开始迁移', moving: (name: string, node: string) => `正在将 ${name} 迁移至 ${node}`,
        not: {
            noClass: () => '该存储卷声明未指定存储类，或其存储类已不存在。', fixed: (name: string) => `存储类 ${name} 不允许扩容。`, driver: (name: string) => `存储类 ${name} 使用的驱动不支持快照。`, absent: () => '集群中尚未安装快照控制器。', unbound: () => '该存储卷声明未绑定存储卷。', leaving: () => '该存储卷声明正在删除，无法执行此操作。', shared: () => '仅支持迁移本地目录（local-path）类型的存储卷。', alone: () => '集群中没有其他可用的节点。', moving: () => '该存储卷声明正在迁移。',
            unknown: (name: string) => `集群中没有适用于存储类 ${name} 的快照类（VolumeSnapshotClass）。`, administrator: (name: string) => `集群中尚无适用于存储类 ${name} 的快照类，首个快照须由管理员创建。`
        } as Record<Barrier, (storageClass: string) => string>,
        onlyOne: (name: string) => `存储类 ${name} 将数据保存在单个节点上，不支持多节点访问。`, noClass: '集群没有默认存储类，未指定存储类的声明将一直处于等待状态。', later: '首次被容器组使用时才会分配存储卷，在此之前处于等待状态。'
    },
    removal: {
        title: (kind: string, name: string) => `删除${/^[A-Za-z]/.test(kind) ? ' ' : ''}${kind} ${name}`, titleAll: (kind: string, count: number) => `删除 ${count} 个${/^[A-Za-z]/.test(kind) ? ' ' : ''}${kind}`, list: '将删除的资源', typeCount: (count: string) => `请输入数量 ${count} 以确认删除`,
        done: (name: string) => `${name} 已删除`, doneAll: (count: number) => `${count} 个资源已删除`, plain: '删除后无法恢复。', custom: '删除后无法恢复。管理该资源的 Operator 可能一并删除由它创建的容器组、存储卷声明和数据。', workloads: '所选工作负载及其容器组将被删除，且无法恢复。',
        kinds: {Service: 'Service', HTTPRoute: 'HTTP 路由', GRPCRoute: 'gRPC 路由', TLSRoute: 'TLS 路由', TCPRoute: 'TCP 路由', UDPRoute: 'UDP 路由', Ingress: '应用路由', Gateway: '网关', HorizontalPodAutoscaler: '自动伸缩', PersistentVolumeClaim: '存储卷声明', Pod: '容器组', Namespace: '命名空间', StorageClass: '存储类', PersistentVolume: '存储卷', CustomResourceDefinition: '自定义资源定义', NetworkPolicy: '网络策略', VolumeSnapshot: '卷快照'} as Record<string, string>,
        instances: (count: number) => count ? `将同时删除 ${count} 个该类型的资源` : '没有该类型的资源',
        text: {
            Service: '删除后无法恢复。通过其名称或地址的访问将立即中断，引用它的网关路由和应用路由将失效。', HTTPRoute: '删除后无法恢复。通过其中域名和路径的外部访问将立即中断。', GRPCRoute: '删除后无法恢复。通过该路由的外部访问将立即中断。', TLSRoute: '删除后无法恢复。通过该路由的外部访问将立即中断。', TCPRoute: '删除后无法恢复。通过该路由的外部访问将立即中断。', UDPRoute: '删除后无法恢复。通过该路由的外部访问将立即中断。', Gateway: '删除后无法恢复。使用该网关的路由将全部失效，该网关的域名和证书设置也将一并删除。', Ingress: '删除后无法恢复。通过其中域名和路径的外部访问将立即中断。', HorizontalPodAutoscaler: '删除后副本数保持当前值，不再自动调整。',
            ConfigMap: '删除后无法恢复。引用该资源的容器组在重新创建时将无法启动。', Secret: '删除后无法恢复。引用该资源的容器组在重新创建时将无法启动。',
            PersistentVolumeClaim: '存储卷中的数据可能随之永久丢失：回收策略为 Delete 的存储类会同时删除数据。正在使用的声明将在相关容器组停止后删除。',
            Namespace: '命名空间中的全部资源将一并删除，包括工作负载、Service、配置和存储卷声明，且无法恢复。', StorageClass: '已分配的存储卷不受影响。使用该存储类的新存储卷声明将无法分配存储卷。',
            PersistentVolume: '删除后无法恢复，存储卷中的数据可能随之丢失。正在使用的存储卷将在解除绑定后删除。', CustomResourceDefinition: '所有命名空间中该类型的资源将一并删除，且无法恢复。依赖这些资源的组件可能无法继续工作。',
            Pod: '由工作负载管理的容器组将自动重新创建，没有控制器管理的容器组不会重新创建。容器内的数据和临时目录中的数据将丢失，正在处理的请求可能中断。'
        } as Record<string, string>
    },
    logs: {
        which: '选择容器组', all: (count: number) => count === 1 ? '1 个容器组' : `全部 ${count} 个容器组`, container: '容器', previous: '上次运行的日志', find: '搜索日志', before: '上一处', next: '下一处', only: '仅显示匹配行',
        pause: '暂停', follow: '实时跟随', times: '显示时间', wrap: '自动换行', larger: '最大化', smaller: '还原', earlier: '加载更早的日志', begin: '已到达日志开头',
        fresh: (count: number) => `新增 ${count} 行`, toEnd: '跳转至最新', none: '暂无日志', silent: '当前没有日志输出',
        limit: (count: number) => `此处仅保留最近 ${count} 行，如需完整日志请下载`,
        some: (shown: number, of: number) => `最多同时跟随 ${shown} 个容器组，当前共 ${of} 个`,
        save: '下载当前内容', saveNote: '将当前显示的日志保存为文件', download: '下载完整日志', downloadOf: (name: string) => `下载 ${name} 的完整日志`
    },
    terminal: {
        title: '终端', of: (name: string) => `${name} 的终端`, opening: '正在连接', open: '已连接', follows: '实时跟随中', left: '未完成密码验证，终端未打开', exited: (code: number) => `会话已结束，退出码 ${code}`,
        noShell: '镜像中不包含 Shell，无法打开终端', gone: '容器已停止运行', unreachable: '无法连接该节点', failed: '终端启动失败', lost: '连接已断开', again: '重新连接', paste: '粘贴', alone: '在新窗口中打开', keys: '辅助按键',
        serial: '串口日志', serialText: '该节点虚拟机串口输出的最近内容，在 Kubernetes 或网络不可用时仍可查看。每次启动虚拟机时清空。', shellText: (user: string) => `以 ${user} 用户登录节点，可使用 sudo 执行管理命令。打开和关闭终端均会记入审计日志。`, start: '打开终端',
        which: '选择容器', none: '没有正在运行的容器', noneText: '仅能在正在运行的容器中打开终端。'
    },
    usage: {
        title: '用量变化', note: '每 30 秒记录一次，最多保留 6 小时；K3Nest 重启后，此前的记录不再保留。', none: '暂无历史数据', unmeasured: '未测得', cpu: 'CPU', memory: '内存', request: '请求', limit: '限制', capacity: '容量',
        summary: (label: string, span: string, low: string, high: string, now: string) => `${label}，最近 ${span}：最低 ${low}，最高 ${high}，当前 ${now}`
    },
    pod: {
        find: '按名称、节点或 IP 筛选', detail: (name: string) => `容器组 ${name} 的详情`, choose: '选择容器组', page: '在独立页面中查看', events: '相关事件', allEvents: '查看全部事件', node: '所在节点', ip: '容器组 IP', phase: '状态', qos: '服务质量类', account: '服务账号', started: '启动时间', owner: '所属工作负载',
        phases: {Pending: '等待中', Running: '运行中', Succeeded: '已成功', Failed: '已失败', Unknown: '未知'} as Record<string, string>, leaving: '正在终止',
        running: '运行中', waiting: '等待中', ended: '已终止', notReady: '未就绪', code: (code: number) => `退出码 ${code}`, before: '上次终止',
        containersReady: (ready: number, total: number) => `容器就绪 ${ready}/${total}`, usage: '当前用量', cpu: 'CPU', memory: '内存', settings: '容器配置', previous: '上次运行的日志',
        remove: '删除容器组', removeOf: (name: string) => `删除容器组 ${name}`, removeGo: '删除',
        removeText: {again: (owner: string) => `该容器组由 ${owner} 管理，删除后将自动创建新的容器组。`, job: (owner: string) => `该容器组由 ${owner} 管理。若任务尚未完成，将自动创建新的容器组。`, never: '该容器组不受任何工作负载管理，删除后不会重新创建。'},
        removeNote: '容器内的数据和临时目录中的数据将丢失，正在处理的请求可能中断。', removed: '已提交删除'
    },
    lists: {
        select: {
            title: '选择算符', label: '标签选择算符', field: '字段选择器', go: '查询', clear: (name: string) => `清除${name}`, by: (label: string) => `按标签 ${label} 筛选`, all: (count: number) => `显示全部 ${count} 个标签`, note: '选择标签后，列表仅显示具有该标签的资源。',
            none: '没有符合条件的资源', noneText: '请检查标签选择算符和字段选择器。'
        },
        reading: '正在加载', readingMany: (count: number) => `正在加载，已读取 ${count} 个`, filter: '按任意列筛选', count: (count: number) => `共 ${count} 个`, name: '名称', age: '存在时长',
        none: (kind: string) => `暂无${/^[A-Za-z]/.test(kind) ? ' ' : ''}${kind}`, noneText: '该命名空间中没有此类资源。', noOthers: '暂无其他类型的工作负载', noOthersText: '容器组由 Operator 直接管理的自定义资源（例如 CloudNativePG 的 Cluster），以及单独创建的容器组，将显示在此处。', noneAll: '集群中没有此类资源。',
        columns: {
            Ready: '就绪', Status: '状态', Type: '类型', Data: '条目数', Reason: '原因', Message: '消息', Schedule: '调度计划', Suspend: '已暂停', Capacity: '容量', Class: '所属类', Hosts: '域名', Hostnames: '域名', Address: '地址', Ports: '端口', 'Port(s)': '端口', 'Cluster-IP': '集群 IP', 'External-IP': '外部 IP',
            StorageClass: '存储类', Version: '版本', Versions: '版本', Scope: '作用域', Labels: '标签', Roles: '角色', Controller: '控制器', Node: '节点', Restarts: '重启次数', Available: '可用', 'Up-to-date': '已更新', Desired: '期望', Completions: '完成数', Volume: '存储卷', 'Access Modes': '访问模式', Provisioner: '制备器', ReclaimPolicy: '回收策略', 'Reclaim Policy': '回收策略', VolumeBindingMode: '绑定时机', AllowVolumeExpansion: '允许扩容', Claim: '存储卷声明', Images: '镜像', Revision: '修订版本', Duration: '耗时'
        } as Record<string, string>,
        kinds: '资源类型', added: '自定义资源', definitions: '自定义资源定义', ofCluster: '集群级资源', ofNamespaces: '命名空间级资源', allKinds: (count: number) => `该集群共有 ${count} 种资源类型`,
        owner: '所属工作负载', image: '镜像', node: '节点', wanted: '期望副本', serving: '就绪副本', readyContainers: '就绪容器', address: 'IP 地址', description: '描述', restarts: '重启次数', layer: '分层', state: '状态',
        acts: '操作', chooseAll: '选择全部', chosen: (count: number) => `已选择 ${count} 项`, unchoose: '取消选择', events: {all: '全部', warnings: '警告', last: '最近发生', object: '对象', what: '内容', count: '次数', none: '最近 1 小时内没有事件', noneText: 'Kubernetes 默认仅保留 1 小时内的事件。'}
    },
    object: {
        about: '基本信息', data: '数据', events: '事件', yaml: 'YAML', made: '创建时间', labels: '标签', annotations: '注解', namespace: '命名空间', kind: '类型', conditions: '状况', containers: '容器',
        none: '无', empty: '无数据', copy: '复制', copied: '已复制', find: '搜索', managed: '显示 managedFields', noManaged: '隐藏 managedFields', binary: (size: string) => `二进制数据，${size}`,
        secretText: '默认不显示 Secret 的值。每次查看均会记入审计日志。', reveal: '显示值', hide: '隐藏', hidden: '未显示', keys: (count: number) => `${count} 个键`, revealText: (span: string) => `将在 ${span}后自动隐藏`,
        changed: '读取后该对象已发生变化', again: '重新读取', gone: '该对象已不存在',
        command: '命令', args: '参数', ports: '端口', requests: '资源请求', limits: '资源限制', environment: '环境变量', mounts: '挂载', from: (what: string) => `来自 ${what}`, pull: '拉取策略', pod: '单个容器组'
    },
    broken: {title: '该部分内容无法显示', chunk: '页面资源加载失败。K3Nest 可能已更新，或连接已中断。', again: '重试', reload: '重新加载页面'},
    sign: {
        name: '用户名', password: '密码', go: '登录', busy: '正在登录', show: '显示密码', hide: '隐藏密码', capsLock: '大写锁定已开启',
        none: '尚未指定管理员，处理方法见 K3Nest 日志。',
        broken: '账号数据无法读取，处理方法见 K3Nest 日志。',
        ended: '会话已结束', endedText: (name: string) => `请以 ${name} 重新登录，以继续当前操作。使用其他账号登录将返回首页。`,
        plain: '当前连接未加密，密码可能被同一网络中的其他人截获。',
        waiting: 'K3Nest 无响应', waitingText: '系统将每隔数秒自动重试。'
    },
    enter: {
        title: '一次性链接', looking: '正在验证链接', without: '请通过一次性链接访问此页面', withoutText: '链接的生成方法见 K3Nest 日志。', expires: (time: string) => `该链接仅可使用一次，有效期至 ${time}。`,
        none: '尚未指定管理员。应急登录后，请在“用户与权限”中指定。', password: '重置密码', passwordGo: '设置并登录', whose: '管理员',
        emergency: '应急登录', emergencyText: '无需账号，以管理员身份登录 1 小时，适用于所有账号均无法登录的情况。该操作将记入审计日志。', emergencyGo: '应急登录', or: '或',
        toSignIn: '前往登录'
    },
    password: {
        next: '新密码', again: '确认新密码', differ: '两次输入的密码不一致', rule: '至少 15 个字符，建议使用由多个单词组成的短语', current: '当前密码',
        change: '修改密码', changed: '密码已修改，其他设备上的会话均已结束', own: '设置新密码', ownText: '当前密码为初始密码或由管理员重置的密码，须先修改。',
        confirm: '密码', confirmText: '该操作需要验证密码。', confirmNote: '验证后 10 分钟内无需重复输入', confirmGo: '继续'
    },
    ends: {
        emergency: '应急会话', left: (span: string) => `剩余 ${span}`, end: '结束会话',
        idle: (span: string) => `长时间未操作，会话将在 ${span}后结束`, stay: '保持登录',
        whole: (span: string) => `会话将在 ${span}后到期，届时需要重新登录`,
        outdated: 'K3Nest 已更新', reload: '重新加载页面'
    }
}
