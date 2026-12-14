import {CLOSE_SESSION_ENDED} from 'shared/access'
import {api, ApiError, kube} from '../api/http'
import {look} from '../api/session'
import {LineCutter} from '../logs/book'
import type {LogQuestion, LogReader} from '../logs/follow'

function pathOf({namespace, pod, container, tail, since, previous}: LogQuestion, follow: boolean): string {
    const query: URLSearchParams = new URLSearchParams({container, timestamps: 'true'})
    if (follow) query.set('follow', 'true')
    if (tail !== undefined) query.set('tailLines', String(tail))
    if (since) query.set('sinceTime', since)
    if (previous) query.set('previous', 'true')
    return `/api/v1/namespaces/${encodeURIComponent(namespace)}/pods/${encodeURIComponent(pod)}/log?${query}`
}

const ticketFor = async (kind: 'channel' | 'download', path: string, signal?: AbortSignal): Promise<string> =>
    (await api<{ ticket: string }>('/api/tickets', {method: 'POST', body: {kind, target: {type: 'kube', path}}, polling: true, signal})).ticket

async function read(question: LogQuestion, signal: AbortSignal): Promise<string[]> {
    const cutter: LineCutter = new LineCutter()
    const response: Response = await kube(pathOf(question, false), {signal, timeout: 60_000})
    return [...cutter.cut(await response.arrayBuffer()), ...cutter.end()]
}

/**
 * The logs of Kubernetes: a ticket and a WebSocket for each that is followed
 */
export const logs: LogReader = {
    read,
    follow: async (question: LogQuestion, take: (lines: string[]) => void, signal: AbortSignal): Promise<void> => {
        const ticket: string = await ticketFor('channel', pathOf(question, true), signal)
        const {opened, code} = await new Promise<{ opened: boolean, code: number }>((resolve) => {
            const socket: WebSocket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/channel/${ticket}`, 'binary.k8s.io')
            const cutter: LineCutter = new LineCutter()
            let opened: boolean = false
            const stop = (): void => socket.close()
            signal.addEventListener('abort', stop, {once: true})
            socket.binaryType = 'arraybuffer'
            socket.onopen = () => {
                opened = true
                take([])
            }
            socket.onmessage = ({data}: MessageEvent<ArrayBuffer | string>) => {
                const lines: string[] = cutter.cut(typeof data === 'string' ? new TextEncoder().encode(data) : data)
                if (lines.length && !signal.aborted) take(lines)
            }
            socket.onclose = ({code}: CloseEvent) => {
                signal.removeEventListener('abort', stop)
                const rest: string[] = cutter.end()
                if (rest.length && !signal.aborted) take(rest)
                resolve({opened, code})
            }
        })
        if (signal.aborted || opened && code === 1000) return
        //A WebSocket that ends badly does not say why. It may be the session, or the container: both can be asked
        if (code === CLOSE_SESSION_ENDED || opened) await look()
        if (!opened) await read({...question, tail: 1, since: undefined}, signal)
        throw new ApiError({code: 'E_UNREACHABLE_K3NEST'})
    }
}

/**
 * Let the browser save the whole log of a container as a file
 */
export async function download(question: LogQuestion): Promise<void> {
    const link: HTMLAnchorElement = document.createElement('a')
    link.href = `/api/download/${await ticketFor('download', pathOf(question, false))}`
    link.download = ''
    link.click()
}
