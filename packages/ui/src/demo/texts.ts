import type {Language} from '../lib/look'

const en = {
    title: 'Demonstration', note: 'Made-up data. This panel is not in the product.', workloads: 'Workloads', scene: 'What happens', calm: 'Calm', usual: 'Usual', everything: 'Everything', lostNode: 'Lost node',
    layers: 'Layers', live: 'Changes', link: 'Connection', up: 'Up', browser: 'k3nest lost', api: 'API lost', yes: 'With', no: 'Without', on: 'Live', off: 'Still', open: 'Demonstration panel', decide: 'Newest operation', wait: 'Has to wait', interrupt: 'Interrupted', fail: 'Fails'
}

const zh: typeof en = {
    title: '演示', note: '数据是虚构的。正式版本里没有这个面板。', workloads: '工作负载', scene: '情形', calm: '平静', usual: '平常', everything: '全部', lostNode: '节点失联',
    layers: '分层', live: '变化', link: '连接', up: '正常', browser: 'k3nest 断开', api: 'API 断开', yes: '有', no: '没有', on: '实时', off: '静止', open: '演示面板', decide: '最新的操作', wait: '要等待', interrupt: '被中断', fail: '失败'
}

/**
 * What only the panel of the demonstration says
 */
export const TEXTS: Record<Language, typeof en> = {en, zh}
