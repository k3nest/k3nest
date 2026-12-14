import type {Session} from './types.js'

/**
 * Something done in Kubernetes that has to be remembered. It never holds a value, a body or a command: these may be secret
 */
export interface KubeAuditEntry {
    session: Session
    action: 'kube.write' | 'kube.secret.read' | 'kube.exec.open' | 'kube.exec.close'
    /**
     * The path in Kubernetes, without the query
     */
    target: string
    /**
     * The HTTP status of the answer; 0 when there was none
     */
    result: number
    params?: Record<string, string | number>
}

/**
 * Writes the entries down: the component audit
 */
export interface AuditSink {
    /**
     * Without waiting for it. It never fails
     */
    record(entry: KubeAuditEntry): void

    /**
     * Resolves once it is written, and fails when it cannot be: for what must not happen unnoticed
     */
    confirm(entry: KubeAuditEntry): Promise<void>
}
