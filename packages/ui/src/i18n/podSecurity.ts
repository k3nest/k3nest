/**
 * What a pod has that a level of security does not allow, in the words of Kubernetes, and in ours. Another one is told as it is
 */
const ZH: Record<string, string> = {
    privileged: '使用特权容器', 'hostPath volumes': '通过 hostPath 挂载节点目录', 'host namespaces': '共享节点的网络或进程', hostPort: '通过 hostPort 占用节点端口', 'non-default capabilities': '添加额外的 Linux 权能',
    'forbidden sysctls': '设置不允许的内核参数', 'restricted volume types': '使用不允许的存储卷类型', 'allowPrivilegeEscalation != false': '未禁止特权提升', 'unrestricted capabilities': '未移除全部 Linux 权能',
    'runAsNonRoot != true': '未禁止以 root 用户运行', 'runAsUser=0': '以 root 用户运行', seccompProfile: 'seccomp 配置不符合要求'
}

const EN: Record<string, string> = {
    privileged: 'privileged containers', 'hostPath volumes': 'directories of the node, with hostPath', 'host namespaces': 'the network or the processes of the node', hostPort: 'ports of the node, with hostPort', 'non-default capabilities': 'further Linux capabilities',
    'forbidden sysctls': 'kernel settings that are not allowed', 'restricted volume types': 'volume types that are not allowed', 'allowPrivilegeEscalation != false': 'privilege escalation is not forbidden', 'unrestricted capabilities': 'not all Linux capabilities are dropped',
    'runAsNonRoot != true': 'running as root is not forbidden', 'runAsUser=0': 'running as root', seccompProfile: 'a seccomp profile that does not fit'
}

export const violationsZh = (what: readonly string[]): string => what.map((one: string) => ZH[one] ?? one).join('、')

export const violationsEn = (what: readonly string[]): string => what.map((one: string) => EN[one] ?? one).join(', ')

export const violationsOf = (what: string | number | undefined): string[] => String(what ?? '').split(', ').filter(Boolean)
