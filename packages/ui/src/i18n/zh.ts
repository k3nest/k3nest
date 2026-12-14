import type {Messages} from './en'

/**
 * Everything the UI says in Chinese
 */
export const zh: Messages = {
    mark: {failed: '失败', warning: '注意', unknown: '未知', progress: '进行中', ok: '正常', idle: '已停止'},
    kind: {Deployment: '部署', StatefulSet: '有状态副本集', DaemonSet: '守护进程集', CronJob: '定时任务', Job: '任务'},
    kindShort: {Deployment: '部署', StatefulSet: '有状态', DaemonSet: '守护进程', CronJob: '定时任务', Job: '任务'},
    layer: {gateway: '网关层', web: '展现层', service: '服务层', middleware: '中间件', persistence: '持久层', monitoring: '监控', cloud: '外部通道', task: '任务', other: '未分层'},
    grouping: {layer: '层', application: '应用', kind: '类型'},
    groupingNote: {layer: '从入口到数据，像一张应用的地图', application: '按应用标签', kind: '部署、有状态、守护进程、任务'},
    density: {tiles: '方块', compact: '紧凑', folded: '折叠'},
    densityNote: {tiles: '每个两行，适合 60 个以内', compact: '每个一行，适合 150 个以内', folded: '每组一行，有问题的始终可见'},
    serving: {
        some: (ready: number, wanted: number) => ready < wanted ? `${ready}/${wanted} 仍在服务` : `${ready}/${wanted} 在服务`,
        none: '没有一个在运行'
    },
    role: {viewer: '只读', operator: '操作员', administrator: '管理员'},
    action: {
        change: '更改', create: '新建', logs: '日志', rollback: '回滚', restart: '重启', events: '事件', node: '节点', storage: '存储', open: '打开', more: '更多', close: '关闭', cancel: '取消', done: '完成',
        less: '收起', copyName: '复制名称', image: '更换镜像', scale: '伸缩', start: '启动', layer: '移到其他层',
        logsOf: (name: string) => `${name} 的日志`,
        moreOf: (name: string) => `${name} 的更多操作`
    },
    later: {
        actions: '以后的版本',
        create: '新建功能在以后的版本提供。在那之前可以用 kubectl，配置文件在「访问」里',
        short: '以后'
    },
    place: {
        overview: '概要', workloads: '工作负载', pods: '容器组', services: '服务与入口', config: '配置', storage: '存储', events: '事件', cluster: '集群资源',
        nodes: '节点', access: '访问', activity: '活动', settings: '设置', resources: '资源', search: '搜索'
    },
    shell: {
        navigation: '导航', cluster: '集群', base: '基座', hide: '收起侧栏', show: '显示侧栏', account: '账号与外观', nobody: '没有登录', signOut: '退出登录', skip: '跳到内容',
        operation: '正在进行的操作'
    },
    link: {
        title: '连接', live: '实时', lost: '已断开', you: '这个浏览器', connected: '已连接', allNodes: '全部就绪', someNodes: '有节点需要看一下',
        browser: '和 k3nest 断开了', api: 'API server 没有响应',
        starting: '集群正在启动', stopping: 'k3nest 正在停止，虚拟机随后关机',
        rights: (names: string) => `管理员已经关闭 ${names}，但操作员暂时还能改动里面的东西，k3nest 会继续尝试收回。`, everywhere: '一些命名空间', stay: '重新连上之前打不开别的页面',
        polling: '每 10 秒', pollingText: '这个浏览器打不开到 k3nest 的实时连接，所以每 10 秒重新读取一次，也不能跟随日志。多半是这台设备还没有信任证书，或者同时打开的页面太多。',
        doing: {preparing: '正在准备', files: '正在下载系统镜像和 k3s', network: '正在建立节点网络', starting: '正在启动虚拟机', installing: '正在安装 k3s', waiting: '正在等待节点就绪', running: '节点已在运行，等待 API server'},
        until: (time: string) => `数据停在 ${time}`,
        trying: (span: string) => span ? `正在重连（${span}）` : '正在重连',
        back: (span: string) => `已恢复，共中断 ${span}`,
        look: (node: string) => `查看 ${node}`
    },
    overview: {
        total: (count: number) => `${count} 个工作负载`,
        workloads: (count: number) => `共 ${count} 个`,
        needy: (count: number) => `${count} 处需要处理`,
        needyShort: (count: number) => `${count} 处需要处理`,
        moving: (count: number) => `${count} 个进行中`,
        allWell: '全部正常',
        wellToo: (count: number) => `${count} 个正常`,
        health: '工作负载的状态',
        cpu: 'CPU', memory: '内存',
        all: '全部', needing: '需要处理', jobs: '任务',
        filter: '筛选', filterHint: '按名称、镜像、节点筛选', clear: '清除筛选', nothingFits: '没有符合筛选条件的工作负载', view: '筛选与显示',
        grouping: '分组', density: '密度', arrange: '整理成分层…',
        elsewhere: (count: number) => `另外 ${count} 个命名空间有问题：`,
        others: (count: number) => `还有 ${count} 个`,
        noApplication: '没有应用标签', hasEntry: '有入口', hasService: '有 Service',
        loading: '正在读取工作负载'
    },
    attention: {
        title: '需要处理', solved: '已恢复',
        fresh: (count: number) => `有 ${count} 条新问题`,
        rest: (count: number) => `还有 ${count} 个`,
        affects: (count: number) => `影响 ${count} 个工作负载`,
        changed: (time: string) => `${time} 改动后出现`
    },
    facts: {
        title: '周边信息', entries: '入口', changes: '最近变化', warnings: '告警事件', claims: '存储', quota: '配额', loose: '独立容器组', anyNode: '任意节点',
        noEntries: '没有从外面进来的入口', noChanges: '24 小时内没有更新', noWarnings: '最近一小时没有', noClaims: '没有存储卷声明', noTls: '没有加密',
        unused: '没有使用者',
        usedBy: (names: string) => `${names} 在用`
    },
    workload: {
        pods: '容器组', about: '基本信息', image: '镜像', entry: '入口', service: 'Service', inside: '仅集群内部', noService: '无', changed: '上次更新', noPods: '没有容器组',
        noNode: '还没有节点', raw: '原始信息', gone: '没有这个工作负载', goneText: '可能已经被删除，或者换了名字。', back: '回到概要',
        inspector: (name: string) => `${name} 的详情`,
        restarts: (count: number) => `重启 ${count} 次`,
        lastRun: (time: string) => `上次运行 ${time}`,
        nextRun: (time: string) => `下次 ${time}`,
        paused: '已暂停更新',
        tab: {run: '运行', config: '配置', logs: '日志', events: '事件', yaml: 'YAML'}
    },
    arrange: {
        title: '整理成分层', text: '这些是根据镜像、名称和入口做的猜测，不合适的可以改。层只是工作负载自己的一个标签，不会重启任何东西。',
        submit: (count: number) => `把 ${count} 个工作负载放进各自的层`,
        because: {image: '认识这个镜像', name: '看名称', ingress: '有 Ingress 通向它', storage: '保存数据', everyNode: '每个节点都有', otherwise: '没有其他线索'}
    },
    missing: {
        title: (names: string, why: string) => `没有读到：${names}（${why}）。这里缺少的内容是未知，不是没有`,
        of: {
            deployments: '部署', statefulSets: '有状态副本集', daemonSets: '守护进程集', cronJobs: '定时任务', jobs: '任务', namespaces: '命名空间', nodes: '节点', pods: '容器组', services: 'Service',
            ingresses: 'Ingress', claims: '存储卷声明', warnings: '事件', podMetrics: 'CPU 和内存用量', quotas: '配额'
        }
    },
    namespaces: {
        all: '全部命名空间', title: '命名空间', find: '查找命名空间', none: '没有这个命名空间', ofSystem: '系统', empty: '空',
        system: (count: number) => `系统（${count}）`,
        picker: (name: string) => `命名空间：${name}，点击切换`,
        changed: (ago: string) => `${ago}有变化`
    },
    empty: {
        title: (name: string) => `${name} 里还没有应用`,
        text: '这个命名空间没有工作负载。以后可以从这里新建：',
        image: '从镜像部署', imageNote: '名称、镜像、端口，一张表单', yaml: '粘贴 YAML', yamlNote: '先看会改什么，再应用', chart: '安装 Helm chart', chartNote: '来自仓库或文件',
        noNamespace: (name: string) => `没有命名空间 ${name}`,
        noNamespaceText: '可能在你上次来过之后被删除了。'
    },
    lens: {
        title: '透过节点看', off: '关闭', nest: '这个容器里的节点',
        here: (count: number) => `${count} 个工作负载在这里`,
        only: (count: number) => `其中 ${count} 个只在这里`
    },
    palette: {title: '查找', hint: '工作负载、命名空间、节点、页面', found: '查找结果', pages: '页面', actions: '操作', theme: '切换浅色和深色', none: (text: string) => `没有找到「${text}」`},
    keys: {title: '快捷键', palette: '查找', filter: '筛选当前页面', move: '在地图上移动', look: '查看工作负载', open: '打开它的页面', actions: '操作菜单', close: '关闭，或清除筛选', keys: '这张表'},
    node: {
        ready: '就绪', cordoned: '已停止调度', notReady: '未就绪', silent: '没有响应', off: '虚拟机已退出', working: '正在安装', leaving: '正在移除', failed: '没有装完',
        failedButReady: '没有装完，但已加入集群并在接收容器组', unfinished: '没有装完，未启动', apiGone: '未知，虚拟机在运行', external: '外部机器', pressed: '就绪，需要注意', asking: '等你决定', unknown: '不在集群里', starting: '正在启动'
    },
    segment: {
        image: '系统镜像', files: 'k3s 文件', network: '网络', prepare: '准备', power: '开机', copy: '送入', wait: '等待 server', install: '安装', ready: '就绪',
        move: '迁走', off: '关机', leave: '移出集群', erase: '删除磁盘'
    },
    track: {
        limit: '从这里开始不能恢复', slow: '比平时慢',
        usual: (span: string) => `平时 ${span}`,
        step: (at: number, of: number, name: string) => `${at}/${of} ${name}`,
        label: (name: string, at: number, of: number) => `第 ${at} 步，共 ${of} 步：${name}`
    },
    operation: {
        'node.add': '添加节点', 'node.remove': '移除节点', 'node.rebuild': '重建节点', 'node.drain': '迁走容器组', 'node.start': '启动节点', 'cluster.create': '创建集群'
    },
    operationDone: {
        'node.add': '已就绪', 'node.remove': '已移除', 'node.rebuild': '重建完成', 'node.drain': '已腾空', 'node.start': '已启动', 'cluster.create': '集群已就绪'
    },
    operationFailed: {
        'node.add': '没有装完', 'node.remove': '没有移除完', 'node.rebuild': '没有重建完', 'node.drain': '没有腾空', 'node.start': '没有启动', 'cluster.create': '集群没有建成'
    },
    operationState: {queued: '排队中', running: '进行中', waiting: '等你决定', interrupted: '已中断', cancelling: '正在取消', succeeded: '已完成', failed: '失败', cancelled: '已取消'},
    nodes: {
        unknown: 'k3nest 还没有给出节点的情况', unknownText: '有了就会出现在这里。',
        add: '添加节点', server: 'server', agent: 'agent', cards: '卡片', rows: '表格', inside: '这个容器里的虚拟机', outside: '外部机器',
        summary: (ready: number, total: number) => ready === total ? `${total} 个节点，全部就绪` : `${total} 个节点，${ready} 个就绪`,
        cpus: (count: number) => `${count} 核`,
        pods: (count: number) => `${count} 个容器组`,
        address: '地址', version: 'k3s', disk: '磁盘', role: '角色', state: '状态', name: '名称', machine: '规格', used: '用量',
        console: '串口日志', terminal: '打开终端', remove: '移除…', rebuild: '销毁并重建…', drain: '迁走容器组…', details: '详情',
        stopped: (step: string) => `停在「${step}」`,
        started: (time: string) => `${time} 开始`,
        machineOn: '虚拟机还开着，磁盘没有动', machineOff: '虚拟机没有启动',
        lastLines: 'k3s 日志的最后几行', noRetry: '不会自动重试。可以：', lastLine: '串口最后一行',
        carries: '这里的工作负载', gone: '没有这个节点', goneText: '可能已经被移除。记录在「活动」里。', back: '回到节点', history: '对它做过的事',
        outsideLater: '局域网或云上的机器以后也在这里添加，通过 SSH 和你自己的 headscale。以后的版本提供。'
    },
    adding: {
        title: '添加节点', here: '本机虚拟机', hereNote: '由 k3nest 创建和运行，也可以销毁', outside: '外部机器', outsideNote: '通过 SSH 和你自己的 headscale 接入。以后提供',
        count: '数量', cpus: 'CPU', memory: '内存', disk: '磁盘', more: '增加', fewer: '减少',
        left: '添加之后，宿主机还剩', names: (names: string) => `新节点：${names}`, version: (version: string) => `k3s ${version}，和 server 相同`,
        thin: '磁盘按实际写入增长，所以各节点的上限之和可以超过现有空间。',
        short: '宿主机没有这么多内存', tight: '留给宿主机的内存不多了',
        submit: (count: number) => `添加 ${count} 个节点`,
        free: (value: string) => `空闲 ${value}`
    },
    removing: {
        title: (name: string) => `移除 ${name}`,
        lost: '会永久丢失', moved: '会迁走', note: '说明', stuck: '可能卡住', steps: '步骤',
        type: (name: string) => `输入 ${name} 确认`,
        submit: (name: string) => `移除 ${name} 和它的磁盘`,
        ticks: (count: number) => `还有 ${count} 项没有勾选`,
        typeFirst: (name: string) => `还没有输入 ${name}`,
        wayBack: '删除磁盘之前都可以恢复', looking: '正在查看上面有什么', password: '还没有输入密码'
    },
    rebuilding: {
        title: (name: string) => `销毁并重建 ${name}`,
        lossText: '它的磁盘会被删除，再用同样的规格和名字新建一台。',
        text: '它从来没有加入集群，上面没有正在用的东西。它的磁盘会被删除，再用同样的规格新建一台。',
        submit: (name: string) => `销毁并重建 ${name}`
    },
    activity: {title: '活动', running: '正在进行', past: '过去的', none: '现在没有进行中的操作', noneText: '需要一些时间的事情会出现在这里，完成后留下记录：添加和移除节点、重建、迁走容器组。', by: (name: string) => `由 ${name}`, supervisor: 'k3nest', command: 'k3nest 命令', cancel: '撤回', steps: '步骤', log: '日志', noLog: '还没有记录', stopped: '你决定之后才会继续，不会自己往下走。',
        choice: {continue: '继续', retry: '再试一次', restore: '退回原样', force: '强制继续', cancel: '撤回'},
        restoreText: '已经做过的步骤会撤销。', forceText: {WAIT_BUDGET: '不管中断预算，直接删除这些容器组。', WAIT_PODS: '不再等它们，随虚拟机一起结束。', WAIT_NEW_LOSSES: '这些会永久丢失。', other: '不再等待，直接往下走。'}},
    settings: {
        look: '外观', theme: '主题', system: '跟随系统', light: '浅色', dark: '深色', language: '语言', transparency: '透明效果', transparencyNote: '底栏和菜单透出后面的内容', keys: '单键快捷键',
        keysNote: '例如 / 筛选，? 显示快捷键', about: '关于 k3nest', licences: '内含软件的许可证', logo: '现在的标志只是占位，最终方案还没有定',
        users: '用户与角色', usersNote: '谁可以登录，各自可以做什么', certificate: '证书', certificateNote: '怎样让你的设备信任这个页面', tailnet: 'Headscale 与 DERP', tailnetNote: '你自己的服务器，用于外部机器'
    },
    pages: {
        soon: '还没有做',
        access: '集群的 kubeconfig、可以访问它的地址，以及转发出来的端口。',
        console: '虚拟机的串口，k3s 不工作时也能看。',
        gone: '没有这个页面', goneText: '这个地址可能来自另一个版本的 k3nest。',
        until: '在那之前，概要页显示当前的状态，其余的可以用 kubectl。'
    },
    change: {
        restart: (name: string) => `重启 ${name}`, scale: (name: string) => `调整 ${name} 的副本数`, start: (name: string) => `启动 ${name}`, image: (name: string) => `更换 ${name} 的镜像`,
        rollBack: (name: string) => `回滚 ${name}`, layer: (name: string) => `${name} 所在的层`,
        restartText: '容器组逐个换新，配置不变。', restartOne: '只有 1 个副本，期间可能短暂中断。',
        restartNodes: '按节点逐个换新，配置不变。',
        replicas: '副本数', now: (count: number) => `现在 ${count}`, toZero: (count: number) => `会停下来，不再提供服务。k3nest 会记住 ${count}，以后启动时用。`,
        imageOf: (name: string) => `${name} 的镜像`, imageText: '先拉取新镜像，再逐个替换容器组。', init: '在其他容器之前运行',
        versions: '版本', version: (number: number) => `版本 ${number}`, present: '现在', same: '容器组不会有变化', noVersions: 'Kubernetes 没有保留更早的版本',
        rollBackText: '容器组会有这些变化，逐个替换。', nothing: '无', more: (count: number) => `还有 ${count} 处`,
        noLayer: '不分层', layerText: '只是给工作负载加一个标签，不会重启任何东西。',
        goRestart: '重启', goScale: (count: number) => `调整为 ${count}`, goStop: '停止', goStart: (count: number) => `启动 ${count} 个`, goImage: '更换', goRollBack: (number: number) => `回到版本 ${number}`, goLayer: '保存',
        paused: '它的发布已暂停：恢复之前，这个改动不会生效。',
        keeper: {helm: (name: string) => `它由 Helm 的 ${name} 安装，下次升级会改回去。`, owner: (name: string) => `它由 ${name} 管理，可能马上被改回去。`, autoscaler: (name: string) => `副本数由 ${name} 自动伸缩，会再被改掉。`},
        conflict: '期间有别人改过了，没有写入任何内容。', seen: '你看到的', found: '现在是', again: '按现在的值重新来过',
        surplus: '除此之外还会有别的变化，是集群里的其他东西加上的：', anyway: '仍然执行',
        sent: '正在进行', done: '已完成', failed: '现在的情况不对', background: '关掉这里不影响它继续。',
        reading: '正在读取现在的状态', layered: (count: number, of: number) => `已写入 ${count} / ${of}`, notLayered: (count: number) => `${count} 个没有写入：`, readOnly: '只读', readOnlyText: '你的角色只能查看这个命名空间，不能改动'
    },
    logs: {
        which: '看哪些容器组', all: (count: number) => count === 1 ? '1 个容器组' : `全部 ${count} 个容器组`, container: '容器', previous: '上次运行', find: '在日志里查找', before: '上一处', next: '下一处', only: '只看匹配',
        pause: '停住', follow: '跟随', times: '时间', wrap: '自动换行', larger: '占满窗口', smaller: '回到页面', earlier: '更早的日志', begin: '日志从这里开始',
        fresh: (count: number) => `新增 ${count} 行`, toEnd: '到最新', none: '还没有输出', silent: '现在没有输出，过会儿再看',
        limit: (count: number) => `这里只保留最近 ${count} 行，完整日志可以存成文件`,
        some: (shown: number, of: number) => `同时最多跟随 ${shown} 个，共 ${of} 个容器组`,
        save: '保存当前内容', saveNote: '把这里显示的日志存成文件', download: '保存完整日志', downloadOf: (name: string) => `保存 ${name} 的完整日志`
    },
    lists: {
        reading: '正在读取', readingMany: (count: number) => `正在读取，已有 ${count} 个`, filter: '按任意一列筛选', count: (count: number) => `共 ${count} 个`, name: '名称', age: '时长',
        none: (kind: string) => `这里没有 ${kind}`, noneText: '这个命名空间里还没有这类对象。', noneAll: '集群里还没有这类对象。',
        secretsApart: 'Secret 只能按命名空间列出', secretsApartText: '请在上方选择一个命名空间。',
        columns: {
            Ready: '就绪', Status: '状态', Type: '类型', Data: '条目', Reason: '原因', Message: '内容', Schedule: '计划', Suspend: '已暂停', Capacity: '容量', Class: '类', Hosts: '主机', Address: '地址', Ports: '端口', 'Port(s)': '端口', 'Cluster-IP': '集群 IP', 'External-IP': '外部 IP',
            StorageClass: '存储类', Version: '版本', Node: '节点', Restarts: '重启', Available: '可用', 'Up-to-date': '已更新', Desired: '期望', Completions: '完成', Volume: '卷', 'Access Modes': '访问模式', Provisioner: '制备器', ReclaimPolicy: '回收策略', Images: '镜像', Revision: '版本号', Duration: '用时'
        } as Record<string, string>,
        kinds: '对象类型', ofCluster: '集群级', ofNamespaces: '在命名空间里', allKinds: (count: number) => `这个集群有 ${count} 类对象`,
        owner: '属于', image: '镜像', node: '节点', ready: '就绪', restarts: '重启', layer: '层', state: '状态',
        events: {all: '全部', warnings: '告警', last: '最近', object: '对象', what: '内容', count: '次数', none: '最近一小时没有事件', noneText: 'Kubernetes 只保留一小时的事件。'}
    },
    object: {
        about: '基本信息', data: '内容', events: '事件', yaml: 'YAML', made: '创建于', labels: '标签', annotations: '注解', namespace: '命名空间', kind: '类型', conditions: '状况', containers: '容器',
        none: '无', empty: '里面什么都没有', copy: '复制', copied: '已复制', find: '查找', managed: '显示 managedFields', noManaged: '隐藏 managedFields', binary: (size: string) => `二进制，${size}`,
        secretText: '值留在集群里，需要时才读取。谁读过 Secret，k3nest 会记入审计日志。', reveal: '显示值', hide: '隐藏', hidden: '未显示', keys: (count: number) => `${count} 个键`, revealText: (span: string) => `${span}后从页面上清除`,
        changed: '读取之后它又变过', again: '重新读取', gone: '它已不存在',
        command: '命令', args: '参数', ports: '端口', requests: '申请', limits: '上限', environment: '环境变量', mounts: '卷', from: (what: string) => `来自 ${what}`, pull: '拉取', pod: '每个容器组'
    },
    broken: {title: '这一部分显示不出来', chunk: '页面的一部分没有加载到：k3nest 可能刚更新过，或者连不上。', again: '再试一次', reload: '重新载入页面'},
    sign: {
        title: '登录', name: '用户名', password: '密码', go: '登录', busy: '正在登录', show: '显示密码', hide: '隐藏密码', capsLock: '大写锁定已打开',
        forgotten: '第一次使用，或忘了密码？',
        forgottenText: '在运行容器的机器上生成一个一次性链接，可以用它创建第一个管理员、重设密码，或者应急进入：',
        command: 'docker exec <容器名> k3nest admin link',
        none: '还没有管理员',
        broken: '账号读不出来，仍可用一次性链接进入',
        ended: '会话已结束', endedText: (name: string) => `${name} 登录后页面照旧；换别人登录则从头开始。`,
        certificate: '浏览器提示证书有问题？',
        certificateText: 'k3nest 的证书是自己签发的。让这台设备信任 k3nest 的根证书后就不再提示，iPhone 上的实时数据也才能用。',
        certificateGet: '下载 ca.crt',
        plain: '此连接没有加密，同一网络里的人可能截获密码。',
        waiting: 'k3nest 没有响应', waitingText: '每隔几秒会再试一次。'
    },
    enter: {
        title: '一次性链接', looking: '正在查看链接', without: '这个页面要用一次性链接打开', expires: (time: string) => `只能用一次，${time} 前有效。`,
        create: '创建第一个管理员', createGo: '创建并登录', password: '重设密码', passwordGo: '设置并登录', whose: '管理员',
        emergency: '不用账号，应急进入', emergencyText: '以管理员身份进入 1 小时，用于谁都登录不了的时候。会记入审计日志。', emergencyGo: '进入 1 小时', or: '或者',
        toSignIn: '去登录'
    },
    password: {
        next: '新密码', again: '再输一次新密码', differ: '两次输入不一样', rule: '至少 15 个字符。几个词连起来比符号好记', current: '现在的密码',
        change: '修改密码', changed: '密码已修改，你在别处的会话都已结束', own: '换成自己的密码', ownText: '现在这个密码是别人给你的。',
        confirm: '你的密码', confirmText: '需要再输入一次密码。', confirmNote: '10 分钟内不再询问', confirmGo: '继续'
    },
    ends: {
        emergency: '应急会话', left: (span: string) => `还剩 ${span}`, end: '结束',
        idle: (span: string) => `有一阵没有操作了，会话将在 ${span}后结束`, stay: '继续',
        whole: (span: string) => `会话将在 ${span}后结束，之后需要重新登录`,
        outdated: 'k3nest 已更新', reload: '重新载入页面'
    }
}
