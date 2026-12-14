import type {KubeStatus} from 'shared/live'

/**
 * The first byte of each message says which stream it is of. Kubernetes speaks like this, and the terminals of the nodes do
 * the same
 */
export const STREAMS = {input: 0, output: 1, errors: 2, status: 3, size: 4} as const

export const PROTOCOLS: readonly string[] = ['v5.channel.k8s.io', 'v4.channel.k8s.io']

const encoder: TextEncoder = new TextEncoder()

export function framed(stream: number, data: string | Uint8Array): Uint8Array<ArrayBuffer> {
    const bytes: Uint8Array = typeof data === 'string' ? encoder.encode(data) : data
    const message: Uint8Array<ArrayBuffer> = new Uint8Array(bytes.length + 1)
    message[0] = stream
    message.set(bytes, 1)
    return message
}

export const sized = (cols: number, rows: number): Uint8Array<ArrayBuffer> => framed(STREAMS.size, JSON.stringify({Width: cols, Height: rows}))

/**
 * How a terminal ended.
 *  exited    the shell did, with a code
 *  noShell   there is none in the image
 *  gone      the container, or the machine, is not there any more
 *  unreachable   the node does not answer
 *  failed    it could not be started, for a reason
 *  lost      the connection broke, and nobody said why
 */
export interface Ending {
    how: 'exited' | 'noShell' | 'gone' | 'unreachable' | 'failed' | 'lost'
    code?: number
    raw?: string
}

/**
 * What the last message of Kubernetes says
 */
export function endingOf(text: string): Ending {
    let status: KubeStatus
    try {
        status = JSON.parse(text) as KubeStatus
    } catch {
        return {how: 'failed', raw: text}
    }
    if (status.status === 'Success') return {how: 'exited', code: 0}
    const {causes = []} = (status.details ?? {}) as { causes?: { reason?: string, message?: string }[] }
    const code: string | undefined = causes.find(({reason}) => reason === 'ExitCode')?.message
    const raw: string = status.message ?? ''
    //Of k3nest itself, for a node
    if (status.reason === 'E_UNREACHABLE') return {how: 'unreachable', raw}
    //The runtime says this of the program that should have been started, in words of its own
    if (/executable file not found|no such file or directory/i.test(raw) && !code) return {how: 'noShell', raw}
    if (/container (?:not found|is not running|not running)|not found in pod|no running task found/i.test(raw)) return {how: 'gone', raw}
    return code === undefined ? {how: 'failed', raw} : {how: 'exited', code: Number(code)}
}

/**
 * Where a shell in a container is asked for. bash where there is one: it completes names, and remembers what was typed
 */
export function shellPath(namespace: string, pod: string, container: string): string {
    const query: URLSearchParams = new URLSearchParams({container, stdin: 'true', stdout: 'true', tty: 'true'})
    for (const word of ['/bin/sh', '-c', 'TERM=xterm-256color; export TERM; if command -v bash >/dev/null 2>&1; then exec bash; else exec sh; fi']) query.append('command', word)
    return `/api/v1/namespaces/${encodeURIComponent(namespace)}/pods/${encodeURIComponent(pod)}/exec?${query}`
}
