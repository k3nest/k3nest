import type {Messages} from './en'

/**
 * Everything the UI says in Chinese: formal and short, in the terms of the Chinese documentation of Kubernetes
 */
export const zh: Messages = {
    mark: {failed: '异常', warning: '警告', unknown: '未知', progress: '进行中', ok: '正常', idle: '已停止'},
    kind: {Deployment: '部署', StatefulSet: '有状态副本集', DaemonSet: '守护进程集', CronJob: '定时任务', Job: '任务'},
    kindShort: {Deployment: '部署', StatefulSet: '有状态', DaemonSet: '守护进程', CronJob: '定时任务', Job: '任务'},
    layer: {gateway: '网关层', web: '展现层', service: '服务层', middleware: '中间件', persistence: '持久层', monitoring: '监控', cloud: '外部通道', task: '任务', other: '未分层'},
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
        change: '更改', logs: '日志', rollback: '回滚', restart: '重启', events: '事件', node: '节点', storage: '存储', open: '查看详情', more: '更多', close: '关闭', cancel: '取消', done: '完成',
        less: '收起', copyName: '复制名称', copied: '名称已复制', image: '更换镜像', scale: '调整副本数', start: '启动', layer: '调整分层',
        logsOf: (name: string) => `${name} 的日志`,
        moreOf: (name: string) => `${name} 的更多操作`
    },
    place: {
        overview: '概要', workloads: '工作负载', pods: '容器组', services: '服务与路由', config: '配置', storage: '存储', events: '事件', cluster: '集群资源',
        nodes: '节点', activity: '操作记录', settings: '设置', resources: '资源', search: '搜索'
    },
    shell: {
        navigation: '导航', cluster: '集群', base: '基础设施', hide: '收起侧边栏', show: '展开侧边栏', account: '账号与外观', nobody: '未登录', signOut: '退出登录', skip: '跳转至主要内容',
        operation: '正在执行的操作'
    },
    link: {
        title: '连接状态', live: '实时', lost: '已断开', you: '当前浏览器', connected: '已连接', allNodes: '全部就绪', someNodes: '部分节点异常',
        browser: '与 k3nest 的连接已断开', api: 'API Server 无响应',
        starting: '集群正在启动', stopping: 'k3nest 正在停止，虚拟机将随后关机',
        rights: (names: string) => `管理员已关闭 ${names} 的操作员权限，但权限收回尚未完成，操作员目前仍可修改其中的资源。k3nest 将持续重试。`, everywhere: '部分命名空间', stay: '连接恢复前无法打开其他页面',
        polling: '每 10 秒刷新', pollingText: '当前浏览器无法与 k3nest 建立实时连接，数据每 10 秒刷新一次，日志无法实时跟随。可能的原因：设备未信任 k3nest 的证书，或同时打开的页面过多。',
        doing: {preparing: '正在准备', files: '正在下载系统镜像和 k3s', network: '正在创建节点网络', starting: '正在启动虚拟机', installing: '正在安装 k3s', waiting: '正在等待节点就绪', running: '节点已运行，正在等待 API Server'},
        until: (time: string) => `数据截至 ${time}`,
        trying: (span: string) => span ? `正在重新连接（${span}）` : '正在重新连接',
        back: (span: string) => `连接已恢复，中断时长 ${span}`,
        look: (node: string) => `查看 ${node}`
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
        all: '全部', needing: '待处理', jobs: '任务',
        filter: '筛选', filterHint: '按名称、镜像或节点筛选', clear: '清除筛选条件', nothingFits: '没有符合筛选条件的结果', view: '筛选与显示',
        grouping: '分组', density: '显示密度',
        ofMark: (count: number, mark: string) => `${count} 个${mark}`,
        elsewhere: (count: number) => `其他 ${count} 个命名空间存在异常：`,
        others: (count: number) => `另有 ${count} 个`,
        noApplication: '未设置应用标签', hasEntry: '已配置访问入口', hasService: '已配置 Service',
        loading: '正在加载工作负载'
    },
    attention: {
        title: '待处理', solved: '已恢复',
        fresh: (count: number) => `新增 ${count} 项待处理`,
        rest: (count: number) => `其余 ${count} 项`,
        affects: (count: number) => `影响 ${count} 个工作负载`,
        changed: (time: string) => `${time} 变更后出现`
    },
    facts: {
        title: '相关信息', entries: '访问入口', changes: '近期变更', warnings: '告警事件', claims: '存储卷', quota: '资源配额', loose: '独立容器组', anyNode: '任意节点',
        noEntries: '未配置访问入口', noChanges: '24 小时内无变更', noWarnings: '最近 1 小时内无告警事件', noClaims: '无存储卷声明', noTls: '未启用 TLS',
        unused: '未被使用',
        usedBy: (names: string) => `由 ${names} 使用`
    },
    workload: {
        pods: '容器组', about: '基本信息', image: '镜像', entry: '访问入口', service: 'Service', inside: '仅限集群内部访问', noService: '无', changed: '最近更新', noPods: '无容器组',
        noNode: '尚未分配节点', raw: '原始信息', gone: '工作负载不存在', goneText: '该工作负载可能已被删除或重命名。', back: '返回概要',
        inspector: (name: string) => `${name} 的摘要`,
        restarts: (count: number) => `重启 ${count} 次`,
        lastRun: (time: string) => `上次运行：${time}`,
        nextRun: (time: string) => `下次运行：${time}`,
        paused: '更新已暂停',
        tab: {run: '运行状态', config: '配置', logs: '日志', events: '事件', yaml: 'YAML'}
    },
    layers: {
        title: '自定义分层', text: '分层自上而下显示在概要页。可调整分层的名称和顺序，并将工作负载拖动到其他分层。分层仅以标签形式保存在工作负载上，不会触发重启。',
        name: '分层名称', unnamed: '未命名', add: '添加分层', up: (name: string) => `上移 ${name}`, down: (name: string) => `下移 ${name}`, drop: (name: string) => `删除 ${name}`, twice: '分层名称重复',
        dashed: '虚线框表示系统自动归类，保存后将写入标签。', nothing: '将工作负载拖动到此处', drag: (name: string) => `拖动 ${name}`, move: '移动到', moveTo: (name: string) => `将 ${name} 移动到其他分层`,
        lost: '请将以下工作负载移动到某一分层，否则保存后将由系统自动归类。',
        scope: '适用范围', scopeOf: {namespace: '仅当前命名空间', cluster: '所有命名空间'},
        scopeNote: {namespace: (name: string) => `分层的名称和顺序仅对 ${name} 生效。`, cluster: '作为所有命名空间的默认分层，已单独设置分层的命名空间不受影响。'},
        writes: (count: number) => `保存时将更新 ${count} 个工作负载的分层标签`, saving: '正在保存', reset: '恢复默认分层', resetAll: '恢复系统预设分层',
        guessed: (count: number) => `${count} 个工作负载尚未设置分层，当前根据镜像、名称和访问入口自动归类。`, accept: '确认归类', adjust: '调整分层', byGuess: '自动归类'
    },
    missing: {
        title: (names: string, why: string) => `以下数据读取失败：${names}（${why}）。相关内容的状态未知，不代表不存在。`,
        of: {
            deployments: '部署', statefulSets: '有状态副本集', daemonSets: '守护进程集', cronJobs: '定时任务', jobs: '任务', namespaces: '命名空间', nodes: '节点', pods: '容器组', services: 'Service',
            ingresses: 'Ingress', claims: '存储卷声明', warnings: '事件', podMetrics: 'CPU 和内存用量', quotas: '资源配额'
        }
    },
    namespaces: {
        all: '全部命名空间', title: '命名空间', find: '搜索命名空间', none: '未找到匹配的命名空间', ofSystem: '系统命名空间', empty: '无工作负载', here: '当前',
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
    keys: {title: '键盘快捷键', palette: '打开搜索', filter: '筛选当前页面', move: '在概要图中移动', look: '查看工作负载摘要', open: '打开详情页', actions: '打开操作菜单', close: '关闭窗口或清除筛选条件', keys: '显示快捷键列表'},
    node: {
        ready: '就绪', cordoned: '已停止调度', notReady: '未就绪', silent: '无响应', off: '虚拟机已停止', working: '正在安装', leaving: '正在移除', failed: '安装未完成',
        failedButReady: '安装未完成，但节点已加入集群并接收调度', unfinished: '安装未完成，虚拟机未启动', apiGone: '状态未知，虚拟机运行中', external: '外部节点', pressed: '就绪，存在告警', asking: '等待确认', unknown: '未加入集群', starting: '正在启动'
    },
    segment: {
        image: '系统镜像', files: 'k3s 文件', network: '网络', prepare: '准备', power: '开机', copy: '传输文件', wait: '等待 server', install: '安装', ready: '就绪',
        move: '迁移', off: '关机', leave: '移出集群', erase: '删除磁盘'
    },
    track: {
        limit: '该步骤开始后不可恢复', slow: '耗时超出预期',
        usual: (span: string) => `通常耗时 ${span}`,
        step: (at: number, of: number, name: string) => `${at}/${of} ${name}`,
        label: (name: string, at: number, of: number) => `第 ${at} 步，共 ${of} 步：${name}`
    },
    operation: {
        'node.add': '添加节点', 'node.remove': '移除节点', 'node.rebuild': '重建节点', 'node.drain': '迁移容器组', 'node.start': '启动节点', 'cluster.create': '创建集群'
    },
    operationDone: {
        'node.add': '已就绪', 'node.remove': '已移除', 'node.rebuild': '已重建', 'node.drain': '容器组已迁移', 'node.start': '已启动', 'cluster.create': '集群已就绪'
    },
    operationFailed: {
        'node.add': '添加失败', 'node.remove': '移除失败', 'node.rebuild': '重建失败', 'node.drain': '容器组迁移失败', 'node.start': '启动失败', 'cluster.create': '集群创建失败'
    },
    operationState: {queued: '排队中', running: '执行中', waiting: '等待确认', interrupted: '已中断', cancelling: '正在取消', succeeded: '已完成', failed: '失败', cancelled: '已取消'},
    nodes: {
        unknown: '暂无节点信息', unknownText: '获取到节点状态后将在此处显示。',
        add: '添加节点', server: 'server', agent: 'agent', cards: '卡片', rows: '列表',
        summary: (ready: number, total: number) => ready === total ? `共 ${total} 个节点，全部就绪` : `共 ${total} 个节点，${ready} 个就绪`,
        cpus: (count: number) => `${count} 核`,
        pods: (count: number) => `${count} 个容器组`,
        address: '地址', version: 'k3s 版本', disk: '磁盘', role: '角色', state: '状态', name: '名称', machine: '规格', used: '资源用量',
        remove: '移除…', rebuild: '销毁并重建…', details: '详情',
        stopped: (step: string) => `停止于“${step}”`,
        started: (time: string) => `开始时间：${time}`,
        machineOn: '虚拟机仍在运行，磁盘未改动', machineOff: '虚拟机未启动',
        lastLines: 'k3s 日志末尾', noRetry: '系统不会自动重试，请选择后续操作：', lastLine: '串口最新输出',
        carries: '该节点上的工作负载', gone: '节点不存在', goneText: '该节点可能已被移除，相关信息见“操作记录”。', back: '返回节点列表', history: '操作历史'
    },
    adding: {
        title: '添加节点',
        count: '数量', cpus: 'CPU', memory: '内存', disk: '磁盘', more: '增加', fewer: '减少',
        left: '添加后宿主机的剩余资源', names: (names: string) => `新节点：${names}`, version: (version: string) => `k3s ${version}，与 server 一致`,
        thin: '磁盘空间按实际写入量占用，各节点磁盘上限之和可超过当前可用空间。',
        short: '宿主机可用内存不足', tight: '宿主机剩余内存较少',
        submit: (count: number) => `添加 ${count} 个节点`,
        free: (value: string) => `可用 ${value}`
    },
    removing: {
        title: (name: string) => `移除节点 ${name}`,
        lost: '将永久丢失', moved: '将迁移至其他节点', note: '说明', stuck: '可能阻塞', steps: '执行步骤',
        type: (name: string) => `请输入 ${name} 以确认`,
        submit: (name: string) => `移除 ${name} 并删除其磁盘`,
        ticks: (count: number) => `尚有 ${count} 项未确认`,
        typeFirst: (name: string) => `请输入节点名称 ${name}`,
        wayBack: '删除磁盘之前可随时撤销', looking: '正在检查该节点上的资源', password: '请输入密码'
    },
    rebuilding: {
        title: (name: string) => `销毁并重建 ${name}`,
        lossText: '该节点的磁盘将被删除，随后以相同的规格和名称重新创建。',
        text: '该节点从未加入集群，未承载任何工作负载。其磁盘将被删除，随后以相同规格重新创建。',
        submit: (name: string) => `销毁并重建 ${name}`
    },
    activity: {title: '操作记录', running: '正在执行', past: '历史记录', none: '当前没有正在执行的操作', noneText: '添加、移除、重建和启动节点等耗时操作将在此处显示进度，并保留历史记录。', by: (name: string) => `操作人：${name}`, supervisor: 'k3nest', command: 'k3nest 命令行', cancel: '撤销', steps: '步骤', log: '日志', noLog: '暂无日志', stopped: '操作已暂停，确认后方可继续。',
        choice: {continue: '继续', retry: '重试', restore: '恢复原状', force: '强制继续', cancel: '撤销'},
        restoreText: '已执行的步骤将被撤销。', forceText: {WAIT_BUDGET: '忽略中断预算（PodDisruptionBudget），直接删除上述容器组。', WAIT_PODS: '不再等待容器组终止，容器组将随虚拟机一同停止。', WAIT_NEW_LOSSES: '上述数据将永久丢失。', other: '跳过等待，直接执行后续步骤。'}},
    settings: {
        look: '外观', theme: '主题', system: '跟随系统', light: '浅色', dark: '深色', language: '语言', transparency: '透明效果', transparencyNote: '导航栏和菜单以半透明方式显示', keys: '单键快捷键',
        keysNote: '例如按 / 筛选，按 ? 显示快捷键列表', about: '关于 k3nest', aboutText: '在单个容器中运行的多节点 k3s 集群', licences: '第三方软件许可', licencesCount: (count: number) => `共 ${count} 个软件包`, licencesMain: '主要组件', licencesAll: '全部软件包', licencesSystem: '系统组件', licencesSystemNote: '许可证全文位于容器内的 /usr/share/doc。', licencesDownloaded: '首次启动时下载', licencesVarious: '多种许可证', licencesLost: '许可证列表加载失败'
    },
    pages: {
        gone: '页面不存在', goneText: '请检查访问地址是否正确。'
    },
    change: {
        restart: (name: string) => `重启 ${name}`, scale: (name: string) => `调整 ${name} 的副本数`, start: (name: string) => `启动 ${name}`, image: (name: string) => `更换 ${name} 的镜像`,
        rollBack: (name: string) => `回滚 ${name}`, layer: (name: string) => `设置 ${name} 的分层`,
        restartText: '容器组将逐个重新创建，配置保持不变。', restartOne: '当前仅有 1 个副本，重启期间服务可能短暂中断。',
        restartNodes: '容器组将按节点逐个重新创建，配置保持不变。',
        replicas: '副本数', now: (count: number) => `当前 ${count}`, toZero: (count: number) => `工作负载将停止运行，不再提供服务。当前副本数 ${count} 将被记录，供再次启动时使用。`,
        imageOf: (name: string) => `${name} 的镜像`, imageText: '系统将拉取新镜像，并逐个替换容器组。', init: '初始化容器',
        versions: '历史版本', version: (number: number) => `版本 ${number}`, present: '当前版本', same: '容器组配置无变化', noVersions: 'Kubernetes 中没有可回滚的历史版本',
        rollBackText: '容器组配置将发生以下变化，并逐个替换。', nothing: '无', more: (count: number) => `另有 ${count} 处`,
        noLayer: '未分层', layerText: '分层仅以标签形式保存在工作负载上，不会触发重启。',
        goRestart: '重启', goScale: (count: number) => `调整为 ${count}`, goStop: '停止', goStart: (count: number) => `启动 ${count} 个副本`, goImage: '更换', goRollBack: (number: number) => `回滚至版本 ${number}`, goLayer: '保存',
        paused: '该工作负载的更新已暂停，恢复更新后本次变更方可生效。',
        keeper: {helm: (name: string) => `该工作负载由 Helm Release ${name} 管理，下次升级时本次变更将被覆盖。`, owner: (name: string) => `该工作负载由 ${name} 管理，本次变更可能被立即还原。`, autoscaler: (name: string) => `副本数由 ${name} 自动伸缩，手动调整的结果将被覆盖。`},
        conflict: '该资源在此期间已被修改，本次变更未提交。', seen: '此前的值', found: '当前的值', again: '基于当前值重新编辑',
        surplus: '除本次变更外，集群中的其他组件还将引入以下变化：', anyway: '仍然执行',
        sent: '正在执行', done: '已完成', failed: '变更后状态异常', background: '关闭此窗口不影响操作继续执行。',
        reading: '正在读取当前状态', layered: (count: number, of: number) => `已保存 ${count}/${of}`, notLayered: (count: number) => `${count} 个保存失败：`, readOnly: '只读', readOnlyText: '当前角色仅可查看该命名空间，无修改权限'
    },
    create: {
        menu: '新建',
        title: {app: '部署应用', yaml: '通过 YAML 创建', namespace: '创建命名空间'},
        about: {app: '填写镜像、端口和副本数', yaml: '支持同时创建多个资源', namespace: '用于隔离不同的应用或团队'},
        name: '应用名称', image: '镜像', untagged: '未指定标签，将使用 latest', port: '容器端口', portNote: '应用在容器内监听的端口',
        access: '访问方式', accessOf: {none: '不开放', cluster: '集群内部', host: '域名访问'},
        accessNote: {none: '不创建 Service，仅应用自身运行。', cluster: '创建 Service，集群内的其他应用可通过应用名称访问。', host: '创建 Service 和 Ingress，可从集群外部通过域名访问。域名需解析到运行 k3nest 的主机。'},
        host: '域名', path: '路径', address: '访问地址：',
        more: '更多设置', variable: '变量名', value: '值', addVariable: '添加环境变量', drop: (name: string) => name ? `删除 ${name}` : '删除该变量',
        resources: '资源配置', cpuRequest: 'CPU 请求', cpuLimit: 'CPU 限制', memoryRequest: '内存请求', memoryLimit: '内存限制', resourcesNote: '请求用于调度，限制为可使用的上限。留空表示不设置。',
        data: '数据持久化', mount: '挂载路径', size: '容量', dataNote: '为该路径创建存储卷，容器重新创建后数据仍会保留。使用存储卷时副本数最多为 1。留空表示不设置。',
        newNamespace: '创建新的命名空间…', namespaceName: '命名空间名称', defaultNamespace: '默认命名空间', defaultNamespaceNote: '用于未在 YAML 中指定命名空间的资源',
        yamlHint: '在此粘贴或输入 YAML，多个资源以 --- 分隔',
        next: '下一步', back: '上一步', checking: '正在校验', go: '创建', goAll: (count: number) => `创建 ${count} 个资源`, again: '重试', making: '正在创建',
        reviewed: 'Kubernetes 校验已通过，确认后将创建以下资源。', stuck: '以下资源存在问题，请返回修改。', nothingNew: '以下资源均已存在，无需创建。', partly: '部分资源未创建，已创建的资源予以保留。',
        state: {new: '将创建', later: '依赖同批创建的其他资源，将在创建时校验', made: '已创建', exists: '已存在，不作修改'}, notMade: '未创建', taken: '同名资源已存在，请更换名称', unknownKind: (kind: string) => `集群中不存在资源类型 ${kind}`,
        starting: '应用正在启动', running: '应用已就绪', unhealthy: '应用启动异常',
        line: (line: number) => `第 ${line} 行：`, fault: {syntax: 'YAML 语法错误', noKind: '缺少 apiVersion 或 kind', noName: '缺少 metadata.name', empty: '请输入 YAML 内容'},
        problem: {
            required: '必填项', name: '仅支持小写字母、数字和连字符，以字母开头，不超过 63 个字符', image: '镜像名称无效', port: '端口范围为 1 至 65535', host: '域名无效', path: '路径须以 / 开头',
            quantity: '数值无效，例如 500m、1、256Mi', order: '请求不得超过限制', variable: '变量名无效', twice: '变量名重复', mount: '须为以 / 开头的绝对路径'
        }
    },
    logs: {
        which: '选择容器组', all: (count: number) => count === 1 ? '1 个容器组' : `全部 ${count} 个容器组`, container: '容器', previous: '上次运行的日志', find: '搜索日志', before: '上一处', next: '下一处', only: '仅显示匹配行',
        pause: '暂停', follow: '实时跟随', times: '显示时间', wrap: '自动换行', larger: '最大化', smaller: '还原', earlier: '加载更早的日志', begin: '已到达日志开头',
        fresh: (count: number) => `新增 ${count} 行`, toEnd: '跳转至最新', none: '暂无日志', silent: '当前没有日志输出',
        limit: (count: number) => `此处仅保留最近 ${count} 行，如需完整日志请下载`,
        some: (shown: number, of: number) => `最多同时跟随 ${shown} 个容器组，当前共 ${of} 个`,
        save: '下载当前内容', saveNote: '将当前显示的日志保存为文件', download: '下载完整日志', downloadOf: (name: string) => `下载 ${name} 的完整日志`
    },
    lists: {
        reading: '正在加载', readingMany: (count: number) => `正在加载，已读取 ${count} 个`, filter: '按任意列筛选', count: (count: number) => `共 ${count} 个`, name: '名称', age: '存在时长',
        none: (kind: string) => `暂无${/^[A-Za-z]/.test(kind) ? ' ' : ''}${kind}`, noneText: '该命名空间中没有此类资源。', noneAll: '集群中没有此类资源。',
        secretsApart: 'Secret 仅支持按命名空间查看', secretsApartText: '请先在上方选择命名空间。',
        columns: {
            Ready: '就绪', Status: '状态', Type: '类型', Data: '条目数', Reason: '原因', Message: '消息', Schedule: '调度计划', Suspend: '已暂停', Capacity: '容量', Class: '类别', Hosts: '主机名', Address: '地址', Ports: '端口', 'Port(s)': '端口', 'Cluster-IP': '集群 IP', 'External-IP': '外部 IP',
            StorageClass: '存储类', Version: '版本', Node: '节点', Restarts: '重启次数', Available: '可用', 'Up-to-date': '已更新', Desired: '期望', Completions: '完成数', Volume: '存储卷', 'Access Modes': '访问模式', Provisioner: '制备器', ReclaimPolicy: '回收策略', Images: '镜像', Revision: '修订版本', Duration: '耗时'
        } as Record<string, string>,
        kinds: '资源类型', ofCluster: '集群级资源', ofNamespaces: '命名空间级资源', allKinds: (count: number) => `该集群共有 ${count} 种资源类型`,
        owner: '所属资源', image: '镜像', node: '节点', ready: '就绪', restarts: '重启次数', layer: '分层', state: '状态',
        events: {all: '全部', warnings: '告警', last: '最近发生', object: '对象', what: '内容', count: '次数', none: '最近 1 小时内没有事件', noneText: 'Kubernetes 默认仅保留 1 小时内的事件。'}
    },
    object: {
        about: '基本信息', data: '数据', events: '事件', yaml: 'YAML', made: '创建时间', labels: '标签', annotations: '注解', namespace: '命名空间', kind: '类型', conditions: '状态条件', containers: '容器',
        none: '无', empty: '无数据', copy: '复制', copied: '已复制', find: '搜索', managed: '显示 managedFields', noManaged: '隐藏 managedFields', binary: (size: string) => `二进制数据，${size}`,
        secretText: '默认不显示 Secret 的值。每次查看均会记入审计日志。', reveal: '显示值', hide: '隐藏', hidden: '未显示', keys: (count: number) => `${count} 个键`, revealText: (span: string) => `将在 ${span}后自动隐藏`,
        changed: '读取后该对象已发生变化', again: '重新读取', gone: '该对象已不存在',
        command: '命令', args: '参数', ports: '端口', requests: '资源请求', limits: '资源限制', environment: '环境变量', mounts: '挂载', from: (what: string) => `来自 ${what}`, pull: '拉取策略', pod: '单个容器组'
    },
    broken: {title: '该部分内容无法显示', chunk: '页面资源加载失败。k3nest 可能已更新，或连接已中断。', again: '重试', reload: '重新加载页面'},
    sign: {
        title: '登录', name: '用户名', password: '密码', go: '登录', busy: '正在登录', show: '显示密码', hide: '隐藏密码', capsLock: '大写锁定已开启',
        forgotten: '首次使用或忘记密码？',
        forgottenText: '请在运行容器的主机上执行以下命令，生成一次性链接。通过该链接可创建首个管理员、重置密码或应急登录。',
        command: 'docker exec <容器名> k3nest admin link',
        none: '尚未创建管理员',
        broken: '账号数据无法读取，仍可通过一次性链接登录',
        ended: '会话已结束', endedText: (name: string) => `请以 ${name} 重新登录，以继续当前操作。使用其他账号登录将返回首页。`,
        certificate: '浏览器提示证书不受信任？',
        certificateText: 'k3nest 使用自签名证书。在本设备上安装并信任 k3nest 的根证书后，浏览器将不再提示。在 iPhone 上，实时数据也需要信任该证书。',
        certificateGet: '下载根证书（ca.crt）',
        plain: '当前连接未加密，密码可能被同一网络中的其他人截获。',
        waiting: 'k3nest 无响应', waitingText: '系统将每隔数秒自动重试。'
    },
    enter: {
        title: '一次性链接', looking: '正在验证链接', without: '请通过一次性链接访问此页面', expires: (time: string) => `该链接仅可使用一次，有效期至 ${time}。`,
        create: '创建首个管理员', createGo: '创建并登录', password: '重置密码', passwordGo: '设置并登录', whose: '管理员',
        emergency: '应急登录', emergencyText: '无需账号，以管理员身份登录 1 小时，适用于所有账号均无法登录的情况。该操作将记入审计日志。', emergencyGo: '应急登录', or: '或',
        toSignIn: '前往登录'
    },
    password: {
        next: '新密码', again: '确认新密码', differ: '两次输入的密码不一致', rule: '至少 15 个字符，建议使用由多个单词组成的短语', current: '当前密码',
        change: '修改密码', changed: '密码已修改，其他设备上的会话均已结束', own: '设置新密码', ownText: '当前密码由管理员设置，请修改后继续使用。',
        confirm: '密码', confirmText: '该操作需要验证密码。', confirmNote: '验证后 10 分钟内无需重复输入', confirmGo: '继续'
    },
    ends: {
        emergency: '应急会话', left: (span: string) => `剩余 ${span}`, end: '结束会话',
        idle: (span: string) => `长时间未操作，会话将在 ${span}后结束`, stay: '保持登录',
        whole: (span: string) => `会话将在 ${span}后到期，届时需要重新登录`,
        outdated: 'k3nest 已更新', reload: '重新加载页面'
    }
}
