import type {AccessCode} from 'shared/access'
import type {HelmCode} from 'shared/helm'
import type {ApiReasonCode, GatewayCode} from 'shared/live'
import type {Format} from './format'
import {violationsEn, violationsOf, violationsZh} from './podSecurity.ts'

type Params = Record<string, string | number | undefined>
type Say = (params: Params, format: Format) => string

/**
 * What goes wrong in the browser itself
 */
type OwnCode =
    /** No answer at all */
    | 'E_UNREACHABLE_K3NEST'
    /** An answer, but from something else {status} */
    | 'E_FOREIGN_ANSWER'
    /** {seconds} */
    | 'E_SLOW'
    /** A list has more objects than a browser should hold {limit} */
    | 'E_TOO_MANY'
    /** Somebody else changed the same thing meanwhile */
    | 'E_CONFLICT'
    /** The namespace allows no such pods {what}, in the words of Kubernetes */
    | 'E_POD_SECURITY'
    /** A mistake in the page */
    | 'E_PAGE'

/**
 * The codes of Kubernetes that a person meets. Any other one is told in its own words
 */
type KubeCode =
    | 'K8S_Forbidden' | 'K8S_NotFound' | 'K8S_AlreadyExists' | 'K8S_Conflict' | 'K8S_Invalid' | 'K8S_BadRequest' | 'K8S_TooManyRequests' | 'K8S_Timeout' | 'K8S_ServerTimeout' | 'K8S_InternalError'
    | 'K8S_ServiceUnavailable' | 'K8S_MethodNotAllowed' | 'K8S_Expired' | 'K8S_Gone'

export type Code = AccessCode | GatewayCode | HelmCode | ApiReasonCode | OwnCode | KubeCode | 'E_STARTING' | 'E_STOPPING' | 'E_TARGET_UNKNOWN' | 'E_DEVELOPMENT'

const of = (words: Record<string, string>, key: string | number | undefined, otherwise: string): string => words[String(key)] ?? otherwise

const some = (value: string | number | undefined, text: (value: string | number) => string, otherwise: string = ''): string => value === undefined || value === '' ? otherwise : text(value)

/**
 * The words for the codes of k3nest: of the door, of the way to Kubernetes, and of this browser
 */
export const CODES_EN: Record<Code, Say> = {
    E_HELM_CONFLICT: () => 'Fields of this release were changed by other means',
    E_HELM_PENDING: () => 'An earlier change of this release was never finished',
    E_HELM_EXISTS: () => 'This name is taken',
    E_HELM_OWNED: () => 'Something the chart makes is there already, and does not belong to this release',
    E_HELM_UNKNOWN: () => 'There is no such release',
    E_HELM_TIMEOUT: () => 'Not everything was ready in time',
    E_HELM_REPOSITORY: () => 'The repository or the chart cannot be read',
    E_HELM_VALUES: () => 'The chart does not take these values',
    E_HELM_FORBIDDEN: () => 'Kubernetes does not allow this',
    E_HELM_BUSY: () => 'Helm is making another change. Try again when it is done',
    E_HELM_STOPPED: () => 'This was broken off. What became of it stands in the history of the release',
    E_HELM_FAILED: () => 'Helm could not do it',
    E_SIGN_IN: () => 'Your session has ended',
    E_CREDENTIALS: () => 'The name or the password is not right',
    E_FORBIDDEN: () => 'Your role does not allow this',
    E_CONFIRM: () => 'This needs your password once more',
    E_PAGES_ONLY: () => 'This takes a password, and is only done in the pages',
    E_PASSWORD_CHANGE: () => 'Choose a password of your own first',
    E_ORIGIN: () => 'The request came from a page with another address, and was refused. Open K3Nest at the address it is set up for',
    E_PROXY: () => 'K3Nest does not know the reverse proxy this page came through. Set UI_TRUSTED_PROXIES to its address, and have it send X-Forwarded-Proto',
    E_JSON_ONLY: () => 'K3Nest did not understand the request',
    E_BODY: () => 'K3Nest did not understand the request',
    E_LINK: () => 'This link is wrong, used or too old. Make another one',
    E_PASSWORD: ({reason}) => of({
        tooShort: 'This password is too short', tooLong: 'This password is too long', containsName: 'The password must not contain your name', tooSimple: 'This password is too easy to guess',
        sameAsBefore: 'This is the password you have now'
    }, reason, 'This password cannot be used'),
    E_USERNAME: () => 'This name cannot be used: letters, digits and . _ - @, beginning with a letter or a digit, at most 63 characters',
    E_LOGO: () => 'This file cannot be used: choose a PNG, JPEG, WebP or SVG picture. An SVG can have 130 KiB at most',
    E_NO_ACCESS: () => 'This account has no permissions in K3Nest yet. Ask an administrator',
    E_USER_EXISTS: ({name}) => `There is a user ${name ?? ''} already`,
    E_USER_UNKNOWN: () => 'There is no such user',
    E_LAST_ADMINISTRATOR: () => 'There has to be at least one administrator',
    E_OWN_ACCOUNT: () => 'Your own account cannot be changed or deleted here',
    E_DIRECTORY: () => 'The LDAP server cannot be asked for the account. Try again later, or see the log of the container',
    E_DIRECTORY_PASSWORD: () => 'The password has expired or has to be changed. Change it on the LDAP server first',
    E_DIRECTORY_OUTSIDE: () => 'The accounts are managed by an LDAP server outside. Change them there',
    E_ROLE_OUTSIDE: () => 'The administrator role of this account is set by the LDAP server. Change it there',
    E_TOO_MANY_ATTEMPTS: ({seconds}, format) => `Too many attempts. Try again in ${format.exact(Number(seconds ?? 60) * 1000)}`,
    E_LIMIT: ({what, limit}) => `Too much is open at the same time${some(limit, (most) => ` (${of({requests: 'requests', channels: 'pages', followed: 'lists', watches: 'lists', terminals: 'terminals', logs: 'logs', plans: 'plans', helm: 'questions to Helm'}, what, String(what ?? ''))}, at most ${most})`)}`,
    E_BUSY_SIGN_IN: () => 'Many people are signing in right now. Try again in a moment',
    E_ACCOUNTS: () => 'The accounts cannot be read or written. See the log of the container',
    E_KUBE_PATH: () => 'K3Nest does not pass this address on to Kubernetes',
    E_KUBE_QUERY: ({name}) => `K3Nest does not pass ${some(name, (which) => `the parameter ${which}`, 'a parameter')} on to Kubernetes`,
    E_KUBE_METHOD: () => 'K3Nest does not pass this on to Kubernetes',
    E_KUBE_TYPE: () => 'K3Nest does not pass this on to Kubernetes',
    E_KUBE_TICKET: () => 'This has to be opened as a live connection',
    E_KUBE_DENIED: ({verb, resource, namespace}) => `You may not do this${some(verb, (what) => `: ${what} ${resource ?? ''}`)}${some(namespace, (name) => ` in ${name}`)}`,
    E_SECRETS_NAMESPACE: () => 'Secrets are listed one namespace at a time',
    E_TOO_LARGE: ({limit}, format) => `This is too large${some(limit, (most) => `: at most ${format.bytes(Number(most))}`)}`,
    E_TOPIC_UNKNOWN: () => 'This K3Nest does not tell about it',
    E_INTERNAL: ({number}) => `Something went wrong in K3Nest${some(number, (name) => `. Look for ${name} in the log of the container`)}`,
    E_AUDIT: ({done}) => done ? 'It was changed, but the answer could not be written into the audit log, and is not shown' : 'It was not done, as it could not be written into the audit log',
    E_CLUSTER_CREDENTIAL: () => 'Kubernetes refuses the account of K3Nest. K3Nest gets another one by itself',
    E_CLUSTER_ANSWER: () => 'Kubernetes answered with something unexpected',
    E_CLUSTER_BEHIND: () => 'Something behind Kubernetes refuses it: the node of the pod, or an API that was added',
    E_CLUSTER_DOWN: () => 'The API server does not answer',
    E_CLUSTER_STARTING: () => 'The API server is not there yet',
    E_API_NO_KUBECONFIG: () => 'The control plane node is not set up yet',
    E_API_UNREACHABLE: () => 'Nothing answers at the address of the API server',
    E_API_NOT_READY: () => 'The API server is there, but is not ready',
    E_API_UNUSABLE: () => 'The kubeconfig of the cluster cannot be used',
    E_STOPPING: () => 'K3Nest is stopping',
    E_STARTING: () => 'K3Nest is starting',
    E_TARGET_UNKNOWN: () => 'This K3Nest cannot open this',
    E_DEVELOPMENT: () => 'Not on a development server',
    E_UNREACHABLE_K3NEST: () => 'K3Nest does not answer',
    E_FOREIGN_ANSWER: ({status}) => `Something between this browser and K3Nest answered instead${some(status, (code) => ` (${code})`)}`,
    E_SLOW: ({seconds}) => `No answer within ${seconds ?? 30} seconds`,
    E_TOO_MANY: ({limit}) => `There are ${some(limit, (most) => `more than ${most}: `)}too many to show here`,
    E_CONFLICT: () => 'Somebody else changed this in the meantime',
    E_POD_SECURITY: ({what}) => `Against the security limit of the namespace: ${violationsEn(violationsOf(what))}`,
    E_PAGE: () => 'Something went wrong in this page',
    K8S_Forbidden: () => 'You may not do this',
    K8S_NotFound: ({name}) => `${some(name, (which) => `${which} `, 'It ')}does not exist any more`,
    K8S_AlreadyExists: ({name}) => `${some(name, (which) => `${which} `, 'It ')}exists already`,
    K8S_Conflict: () => 'Somebody else changed this in the meantime',
    K8S_Invalid: () => 'Kubernetes refuses this',
    K8S_BadRequest: () => 'Kubernetes did not understand the request',
    K8S_TooManyRequests: () => 'Kubernetes has too much to do right now',
    K8S_Timeout: () => 'Kubernetes took too long',
    K8S_ServerTimeout: () => 'Kubernetes took too long',
    K8S_InternalError: () => 'Something went wrong in Kubernetes',
    K8S_ServiceUnavailable: () => 'This part of Kubernetes does not answer',
    K8S_MethodNotAllowed: () => 'Kubernetes does not offer this',
    K8S_Expired: () => 'This took too long. Read it again',
    K8S_Gone: () => 'This took too long. Read it again'
}

export const CODES_ZH: Record<Code, Say> = {
    E_HELM_CONFLICT: () => '该 Release 的部分字段已被其他方式修改',
    E_HELM_PENDING: () => '该 Release 的上次操作尚未完成',
    E_HELM_EXISTS: () => '名称已被占用',
    E_HELM_OWNED: () => '该 Chart 包含的资源在集群中已存在，且不属于该 Release',
    E_HELM_UNKNOWN: () => '该 Release 不存在',
    E_HELM_TIMEOUT: () => '部分资源未能在时限内就绪',
    E_HELM_REPOSITORY: () => '仓库或 Chart 读取失败',
    E_HELM_VALUES: () => '参数值不符合该 Chart 的要求',
    E_HELM_FORBIDDEN: () => 'Kubernetes 拒绝了该操作：权限不足',
    E_HELM_BUSY: () => 'Helm 正在执行其他操作，请等待完成后重试',
    E_HELM_STOPPED: () => '执行已中断，结果请查看该 Release 的修订历史',
    E_HELM_FAILED: () => 'Helm 执行失败',
    E_SIGN_IN: () => '会话已结束',
    E_CREDENTIALS: () => '用户名或密码错误',
    E_FORBIDDEN: () => '当前角色无权执行此操作',
    E_CONFIRM: () => '该操作需要验证密码',
    E_PAGES_ONLY: () => '该操作需要验证密码，仅可在 K3Nest 页面中执行',
    E_PASSWORD_CHANGE: () => '请先修改密码',
    E_ORIGIN: () => '请求来源与 K3Nest 的访问地址不一致，已拒绝',
    E_PROXY: () => '无法识别当前使用的反向代理。请将其地址加入 UI_TRUSTED_PROXIES，并配置其发送 X-Forwarded-Proto 请求头。',
    E_JSON_ONLY: () => '请求格式无效',
    E_BODY: () => '请求格式无效',
    E_LINK: () => '链接无效、已使用或已过期，请重新生成',
    E_PASSWORD: ({reason}) => of({
        tooShort: '密码长度不足', tooLong: '密码过长', containsName: '密码不得包含用户名', tooSimple: '密码过于简单', sameAsBefore: '新密码不得与当前密码相同'
    }, reason, '密码不符合要求'),
    E_USERNAME: () => '用户名无效：须以中文、字母或数字开头，仅可包含中文、字母、数字和 . _ - @，不超过 63 个字符',
    E_LOGO: () => '无法使用该文件，请选择 PNG、JPEG、WebP 或 SVG 图片。SVG 文件不得超过 130 KiB。',
    E_NO_ACCESS: () => '该账号尚未获得 K3Nest 的访问权限，请联系管理员',
    E_USER_EXISTS: ({name}) => `用户 ${name ?? ''} 已存在`,
    E_USER_UNKNOWN: () => '用户不存在',
    E_LAST_ADMINISTRATOR: () => '至少须保留一个管理员',
    E_OWN_ACCOUNT: () => '不能更改或删除当前登录的账号',
    E_DIRECTORY: () => '无法从 LDAP 服务器获取账号信息，请稍后重试或查看容器日志',
    E_DIRECTORY_PASSWORD: () => '密码已过期或须修改，请先在 LDAP 服务器上修改密码',
    E_DIRECTORY_OUTSIDE: () => '账号由外部 LDAP 服务器管理，请在该服务器上操作',
    E_ROLE_OUTSIDE: () => '该账号的管理员角色由 LDAP 服务器决定，请在该服务器上更改',
    E_TOO_MANY_ATTEMPTS: ({seconds}, format) => `尝试次数过多，请在 ${format.exact(Number(seconds ?? 60) * 1000)}后重试`,
    E_LIMIT: ({what, limit}) => `同时打开的数量超出限制${some(limit, (most) => `（${of({requests: '请求', channels: '页面', followed: '列表', watches: '列表', terminals: '终端', logs: '日志', plans: '计划', helm: 'Helm 查询'}, what, String(what ?? ''))}最多 ${most} 个）`)}`,
    E_BUSY_SIGN_IN: () => '当前登录请求过多，请稍后重试',
    E_ACCOUNTS: () => '账号数据读写失败，请查看容器日志',
    E_KUBE_PATH: () => 'K3Nest 不支持转发该请求路径',
    E_KUBE_QUERY: ({name}) => `K3Nest 不支持转发参数${some(name, (which) => ` ${which}`)}`,
    E_KUBE_METHOD: () => 'K3Nest 不支持转发该操作',
    E_KUBE_TYPE: () => 'K3Nest 不支持转发该操作',
    E_KUBE_TICKET: () => '该请求需通过实时连接发起',
    E_KUBE_DENIED: ({verb, resource, namespace}) => `权限不足${some(verb, (what) => `：${some(namespace, (name) => `命名空间 ${name}，`)}${what} ${resource ?? ''}`)}`,
    E_SECRETS_NAMESPACE: () => 'Secret 仅支持按命名空间查看',
    E_TOO_LARGE: ({limit}, format) => `内容超出大小限制${some(limit, (most) => `（最大 ${format.bytes(Number(most))}）`)}`,
    E_TOPIC_UNKNOWN: () => '当前版本的 K3Nest 不提供该信息',
    E_INTERNAL: ({number}) => `K3Nest 内部错误${some(number, (name) => `，详见容器日志中编号为 ${name} 的记录`)}`,
    E_AUDIT: ({done}) => done ? '操作已完成，但审计日志写入失败，因此不显示结果' : '审计日志写入失败，操作未执行',
    E_CLUSTER_CREDENTIAL: () => 'Kubernetes 拒绝了 K3Nest 的服务账号，系统将自动更新凭据',
    E_CLUSTER_ANSWER: () => '无法识别 Kubernetes 返回的内容',
    E_CLUSTER_BEHIND: () => 'API Server 的后端组件拒绝了请求（容器组所在的节点或扩展 API）',
    E_CLUSTER_DOWN: () => 'API Server 无响应',
    E_CLUSTER_STARTING: () => 'API Server 正在启动',
    E_API_NO_KUBECONFIG: () => '控制平面节点尚未完成安装',
    E_API_UNREACHABLE: () => '无法连接 API Server',
    E_API_NOT_READY: () => 'API Server 尚未就绪',
    E_API_UNUSABLE: () => '集群的 kubeconfig 无效',
    E_STOPPING: () => 'K3Nest 正在停止',
    E_STARTING: () => 'K3Nest 正在启动',
    E_TARGET_UNKNOWN: () => '当前版本的 K3Nest 不支持该请求',
    E_DEVELOPMENT: () => '开发服务器不支持该功能',
    E_UNREACHABLE_K3NEST: () => 'K3Nest 无响应',
    E_FOREIGN_ANSWER: ({status}) => `收到的响应并非来自 K3Nest，请检查中间的代理或网络设备${some(status, (code) => `（状态码 ${code}）`)}`,
    E_SLOW: ({seconds}) => `请求超时（${seconds ?? 30} 秒）`,
    E_TOO_MANY: ({limit}) => `${some(limit, (most) => `数量超过 ${most} 个`, '数量过多')}，无法在此处显示`,
    E_CONFLICT: () => '该资源在此期间已被修改',
    E_POD_SECURITY: ({what}) => `不符合命名空间的容器组安全限制：${violationsZh(violationsOf(what))}`,
    E_PAGE: () => '页面发生错误',
    K8S_Forbidden: () => '权限不足',
    K8S_NotFound: ({name}) => `${some(name, (which) => `${which} `, '该资源')}不存在`,
    K8S_AlreadyExists: ({name}) => `${some(name, (which) => `${which} `, '该资源')}已存在`,
    K8S_Conflict: () => '该资源在此期间已被修改',
    K8S_Invalid: () => 'Kubernetes 校验未通过',
    K8S_BadRequest: () => 'Kubernetes 无法处理该请求',
    K8S_TooManyRequests: () => 'Kubernetes 当前负载过高',
    K8S_Timeout: () => 'Kubernetes 响应超时',
    K8S_ServerTimeout: () => 'Kubernetes 响应超时',
    K8S_InternalError: () => 'Kubernetes 内部错误',
    K8S_ServiceUnavailable: () => 'Kubernetes 服务不可用',
    K8S_MethodNotAllowed: () => 'Kubernetes 不支持该操作',
    K8S_Expired: () => '数据已过期，请重新加载',
    K8S_Gone: () => '数据已过期，请重新加载'
}
