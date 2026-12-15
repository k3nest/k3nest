/**
 * The name under which lucide.dev shows an icon, from the name of its component: Grid3x3 is grid-3x3. It is what is written down,
 * so that who edits the ConfigMap by hand finds it there
 */
export function nameOfIcon(component: string): string {
    return component
        .replace(/([a-z0-9])([A-Z])/g, '$1-$2').replace(/([A-Z])(?=[A-Z])/g, '$1-').replace(/([a-zA-Z])(\d)/g, '$1-$2')
        .toLowerCase().replace(/(\dx)-(\d)/, '$1$2').replace(/^(arrow-(?:down|up)-\d)(\d)$/, '$1-$2')
}

/**
 * What people draw for the layers of an application: these come first
 */
export const COMMON: readonly string[] = [
    'app-window', 'globe', 'monitor', 'smartphone', 'panels-top-left', 'store', 'shopping-cart', 'layout-dashboard', 'waypoints', 'route', 'router', 'door-open',
    'shield', 'shield-check', 'lock', 'key-round', 'boxes', 'box', 'package', 'layers', 'layers-2', 'server', 'server-cog', 'cpu',
    'workflow', 'cable', 'plug', 'webhook', 'message-square', 'messages-square', 'mail', 'bell', 'send', 'radio-tower', 'rabbit', 'zap',
    'database', 'database-zap', 'hard-drive', 'archive', 'folder', 'file-text', 'memory-stick', 'search', 'activity', 'chart-line', 'chart-column', 'gauge',
    'eye', 'scroll-text', 'bug', 'siren', 'timer', 'clock', 'calendar-clock', 'repeat', 'cog', 'settings', 'wrench', 'terminal',
    'cloud', 'cloud-cog', 'network', 'share-2', 'link', 'globe-lock', 'truck', 'warehouse', 'factory', 'building', 'users', 'user-round',
    'credit-card', 'wallet', 'receipt', 'banknote', 'brain-circuit', 'bot', 'sparkles', 'flask-conical', 'git-branch', 'code', 'container', 'rocket'
]

/**
 * The icons have English names. What one may look for in other words, and what it is called there: whole parts of a name
 */
const WORDS: readonly [words: string, names: string][] = [
    //What an application is made of
    ['数据库 数据 持久 存储 db sql storage persistence', 'database hard-drive archive cylinder'], ['缓存 内存 cache memory redis', 'memory-stick zap database-zap'], ['服务器 主机 机器 host machine', 'server pc-case computer'],
    ['服务 微服务 组件 模块 service component module', 'boxes box blocks component package puzzle'], ['层 分层 叠加 layer stack', 'layers layers-2 layers-plus rows-3'], ['网关 入口 路由 gateway entry routing', 'waypoints route router door-open split signpost log-in'],
    ['前端 网页 页面 展现 界面 frontend page ui', 'app-window panels-top-left layout-dashboard globe monitor'], ['后端 接口 backend api', 'server-cog braces code plug webhook'], ['中间件 集成 连接 middleware integration connect', 'workflow cable plug link unplug combine'],
    ['消息 队列 通信 聊天 queue chat', 'message-square messages-square mail send rabbit inbox list-ordered'], ['监控 观测 指标 monitoring metrics', 'activity gauge chart-line eye heart-pulse radar monitor-check'], ['日志 记录 log history', 'scroll-text file-text logs rewind notebook-text'],
    ['告警 报警 警告 通知 alert warning notification', 'bell siren triangle-exclamation-point octagon-exclamation-point bell-ring megaphone'], ['任务 定时 计划 调度 时间 job cron schedule time', 'timer clock calendar-clock alarm-clock list-checks repeat hourglass'], ['网络 互联 拓扑 topology', 'network share-2 waypoints wifi ethernet-port globe'],
    ['云 云端 cloud', 'cloud cloud-cog cloudy'], ['容器 集装箱 镜像 docker image', 'container package box'], ['节点 集群 cluster node', 'server network boxes hexagon circle-dot'], ['负载均衡 分流 balance', 'scale split shuffle git-fork'], ['代理 隧道 proxy tunnel vpn', 'train-front-tunnel globe-lock arrow-left-right shield route'],
    ['配置 设置 参数 config setting', 'settings settings-2 cog sliders-horizontal wrench'], ['文件 文档 file document', 'file files file-text folder book'], ['文件夹 目录 directory', 'folder folder-open folder-tree'], ['对象存储 备份 归档 backup', 'archive database-backup save cloud-upload hard-drive'],
    ['搜索 检索 查找 find', 'search text-search scan-search telescope'], ['代码 开发 程序 dev program', 'code braces terminal git-branch square-terminal'], ['测试 实验 test lab', 'flask-conical test-tube bug microscope'], ['部署 发布 上线 deploy release', 'rocket upload ship package-check'],
    ['终端 命令 命令行 shell command', 'terminal square-terminal command'], ['流程 工作流 流水线 pipeline flow', 'workflow git-branch git-merge route'], ['事件 钩子 event hook', 'webhook zap calendar radio'], ['流 实时 stream realtime', 'waves-horizontal radio activity'],
    ['人工智能 智能 模型 大模型 机器人 ai model robot', 'brain brain-circuit bot sparkles cpu'], ['计算 处理器 芯片 compute chip', 'cpu circuit-board microchip calculator'], ['显卡 图形 gpu', 'gpu cpu monitor'], ['虚拟机 vm', 'monitor server box'],
    //Who and what for
    ['用户 会员 人 客户 user member customer', 'user users user-round users-round contact'], ['账号 登录 认证 身份 account login identity auth', 'log-in key-round id-card fingerprint-pattern user-check badge-check'], ['权限 授权 密钥 permission secret', 'key key-round lock shield-check'],
    ['安全 防护 防火墙 security firewall', 'shield shield-check lock brick-wall-fire brick-wall'], ['密码 锁 password', 'lock key lock-keyhole'], ['电商 商城 购物 商品 购物车 shop product', 'shopping-cart shopping-bag store package tag'], ['店铺 商店 门店', 'store shopping-bag'],
    ['订单 账单 发票 order bill invoice', 'receipt clipboard-list file-text scroll'], ['支付 付款 收款 pay payment', 'credit-card wallet banknote hand-coins qr-code'], ['钱 金额 资金 财务 金融 money finance', 'banknote coins wallet piggy-bank landmark circle-dollar-sign'], ['银行 政府 bank government', 'landmark building'],
    ['优惠券 促销 折扣 coupon discount', 'ticket ticket-percent badge-percent percent gift'], ['库存 仓库 仓储 inventory', 'warehouse boxes package forklift'], ['物流 配送 快递 运输 delivery logistics', 'truck package ship plane map-pin'], ['供应商 合作 partner supplier', 'handshake factory building'],
    ['工厂 制造 生产 工业 industry', 'factory cog hammer wrench'], ['报表 统计 分析 图表 report statistics analysis', 'chart-column chart-line chart-pie chart-area trending-up'], ['大屏 仪表盘 看板 dashboard board', 'layout-dashboard gauge presentation monitor kanban'],
    ['内容 文章 新闻 博客 content article news blog', 'newspaper file-text book-open pen-line rss'], ['图片 照片 相册 photo', 'image images camera gallery-horizontal'], ['视频 电影 直播 影像 movie live', 'video film clapperboard tv play'], ['音乐 音频 声音 music audio', 'eighth-note eighth-notes list-music headphones volume-2 mic audio-lines'],
    ['游戏 娱乐 game', 'gamepad-2 gamepad dice-5 joystick puzzle'], ['邮件 邮箱 email', 'mail inbox mailbox at-sign'], ['电话 短信 呼叫 客服 phone sms support', 'phone message-square-text headset headphones'], ['手机 移动端 平板 mobile', 'smartphone tablet tablet-smartphone'],
    ['电脑 桌面 显示器 desktop screen', 'monitor laptop computer'], ['打印 printer', 'printer'], ['扫码 二维码 条码 barcode', 'qr-code scan-barcode barcode scan-line'], ['地图 位置 定位 导航 map location', 'map map-pin navigation compass locate'],
    ['教育 学习 学校 课程 education school', 'graduation-cap school book-open library'], ['医疗 健康 医院 medical health', 'heart-pulse stethoscope hospital pill cross'], ['汽车 交通 出行 车 traffic', 'car bus train-front person-cycling traffic-cone'], ['旅行 酒店 机票 travel hotel', 'plane hotel luggage ticket'],
    ['餐饮 外卖 食物 美食 food restaurant', 'utensils coffee pizza chef-hat'], ['房子 家 住宅 首页 home', 'house building'], ['公司 企业 办公 楼 company office', 'building briefcase'], ['合同 签名 contract', 'signature file-pen-line handshake'],
    ['日历 日程 预约 booking', 'calendar calendar-days calendar-check'], ['团队 组织 部门 team organization', 'users network building'], ['物联网 设备 传感器 iot device sensor', 'radio-tower cpu thermometer router microchip'], ['天气 气象 weather', 'sun cloud-rain cloud-sun wind'],
    ['语言 翻译 国际化 language translate', 'languages globe'], ['法律 合规 审计 law audit', 'scale gavel clipboard-check stamp'], ['评价 评论 收藏 喜欢 星 rating favorite', 'star heart thumbs-up bookmark message-circle'], ['推荐 猜你喜欢 recommend', 'sparkles thumbs-up star'],
    //Signs and things
    ['工具 维修 运维 tool ops', 'wrench hammer tool-case settings construction'], ['箱子 盒子 包 包裹', 'box package archive boxes'], ['标签 分类 category', 'tag tags folder-tree shapes'], ['链接 网址 url', 'link link-horizontal external-link'],
    ['上传 upload', 'upload cloud-upload'], ['下载 download', 'download cloud-download'], ['同步 刷新 重试 sync', 'refresh-cw refresh-ccw repeat rotate-cw folder-sync'], ['交换 转换 切换 exchange convert', 'arrow-left-right arrow-right-left replace shuffle'],
    ['开关 电源 power switch', 'power toggle-left toggle-right'], ['闪电 快 性能 fast performance', 'zap gauge rocket bolt'], ['火 热门 hot', 'flame'], ['水 液体', 'droplet droplets waves-horizontal'], ['山 自然', 'mountain trees leaf'], ['树 植物 环保 plant', 'tree-pine trees leaf sprout'],
    ['动物 宠物 animal pet', 'cat dog bird fish rabbit turtle squirrel paw-print snail'], ['花 flower', 'flower flower-2'], ['太阳 亮', 'sun'], ['月亮 夜', 'moon moon-star'], ['地球 世界 全球 world', 'globe earth'], ['旗 里程碑 milestone', 'flag milestone goal'],
    ['目标 target', 'target crosshair goal'], ['奖 成就 排名 award rank', 'trophy award medal crown'], ['礼物 gift', 'gift'], ['灯 想法 创意 idea', 'lightbulb lamp'], ['书 知识 book knowledge', 'book book-open library notebook'], ['笔 编辑 写 edit write', 'pen pencil square-pen pen-line'],
    ['门 door', 'door-open door-closed'], ['桥 bridge', 'waypoints cable arrow-left-right'], ['船 港口 航运 harbor', 'ship anchor sailboat'], ['火箭 rocket', 'rocket'], ['飞机', 'plane'], ['火车 地铁', 'train-front train-track'], ['雷达 卫星 signal', 'radar satellite satellite-dish signal'],
    ['圆 圆形', 'circle circle-dot'], ['方 方形 矩形', 'square rectangle-horizontal'], ['三角', 'triangle'], ['六边形 蜂巢 hive', 'hexagon'], ['形状 图形', 'shapes square circle triangle hexagon pentagon octagon diamond'], ['立方体 三维 3d', 'box cuboid rotate-3d'],
    ['箭头 方向', 'arrow-up arrow-down arrow-left arrow-right move'], ['加 新增 添加', 'plus circle-plus'], ['完成 成功 正确 success', 'check circle-check badge-check'], ['错误 失败 关闭', 'x circle-x ban'], ['帮助 问题 疑问', 'circle-question-mark life-buoy info'],
    ['表格 列表 table', 'table list sheet columns-3 rows-3'], ['树形 层级 hierarchy', 'list-tree folder-tree network git-fork'], ['筛选 过滤', 'funnel list-filter'], ['数学 公式', 'sigma calculator pi square-function'], ['数字 编号', 'hash binary'], ['温度', 'thermometer'],
    ['电池 能源 电力 energy', 'battery battery-charging plug-zap zap'], ['垃圾 回收 删除', 'trash trash-off recycle'], ['剪刀 剪切', 'scissors'], ['魔法 自动 automation', 'wand wand-sparkles bot workflow'], ['虫 缺陷', 'bug'], ['婴儿 儿童', 'baby'], ['衣服 服装', 'shirt']
]

const has = (name: string, part: string): boolean => `-${name}-`.includes(`-${part}-`)

/**
 * The icons that fit what was typed, in their order: by their English name, or by another word for them. With several words all
 * have to fit
 */
export function findIcons(text: string, names: readonly string[]): readonly string[] {
    const typed: string[] = text.trim().toLowerCase().split(/\s+/).filter(Boolean)
    if (!typed.length) return names
    const wishes = typed.map((word: string) => {
        //"支付服务" holds two words, and "数" is the beginning of one
        const latin: boolean = /^[\x20-\x7e]+$/.test(word)
        const parts: string[] = WORDS.filter(([words]) => words.split(' ').some((known: string) => latin ? known.startsWith(word) : known.includes(word) || word.includes(known))).flatMap(([, fits]) => fits.split(' '))
        return (name: string): number => name === word ? 0 : has(name, word) ? 1 : latin && name.includes(word) ? 2 : parts.includes(name) ? 3 : parts.some((part: string) => has(name, part)) ? 4 : Infinity
    })
    const found: [string, number][] = names.map((name: string) => [name, Math.max(...wishes.map((wish) => wish(name)))])
    return found.filter(([, far]) => far < Infinity).sort(([, a], [, b]) => a - b).map(([name]) => name)
}

/**
 * Every part that WORDS speaks of, for the test that there is an icon of this name
 */
export const PARTS: readonly string[] = [...new Set(WORDS.flatMap(([, names]) => names.split(' ')))]
