import {CLOSE_SESSION_ENDED} from 'shared/access'
import {api} from '../api/http'
import {look} from '../api/session'
import type {TerminalPlace, Terminals, TerminalTalk} from '../data/model'
import {confirmed} from '../session/Confirm'
import {endingOf, framed, PROTOCOLS, shellPath, sized, STREAMS, type Ending} from '../terminal/protocol'

const targetOf = (place: TerminalPlace): object => 'node' in place ? {type: place.what === 'shell' ? 'nodeShell' : 'nodeLog', node: place.node} : {type: 'kube', path: shellPath(place.namespace, place.pod, place.container)}

/**
 * Open a terminal: a ticket, which says why it is refused, then a WebSocket. A new one is a new shell: nothing here connects
 * again by itself
 */
async function open(place: TerminalPlace, {cols, rows}: { cols: number, rows: number }, take: (data: Uint8Array) => void, signal: AbortSignal): Promise<TerminalTalk | undefined> {
    //A node asks for the password first. Without it there is nothing to open
    const given = await confirmed(() => api<{ ticket: string }>('/api/tickets', {method: 'POST', body: {kind: 'channel', target: targetOf(place)}, signal}))
    if (!given || signal.aborted) return undefined
    const socket: WebSocket = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/channel/${given.ticket}`, [...PROTOCOLS])
    socket.binaryType = 'arraybuffer'
    const stop = (): void => socket.close()
    signal.addEventListener('abort', stop, {once: true})
    const send = (data: Uint8Array<ArrayBuffer>): void => {
        if (socket.readyState === WebSocket.OPEN) socket.send(data)
    }
    let last: Ending | undefined
    //k3nest answers for a node before it has reached it, and sends something empty as soon as it has
    const apart: boolean = 'node' in place
    let begin: () => void = () => undefined
    const ended: Promise<Ending> = new Promise((resolve) => {
        socket.onclose = ({code}: CloseEvent) => {
            signal.removeEventListener('abort', stop)
            //The sign-in comes up over the page, and the text stays below it
            if (code === CLOSE_SESSION_ENDED || !last) void look()
            resolve(last ?? {how: 'lost'})
        }
    })
    socket.onmessage = ({data}: MessageEvent<ArrayBuffer | string>) => {
        const bytes: Uint8Array = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data)
        if (bytes[0] === STREAMS.output || bytes[0] === STREAMS.errors) {
            begin()
            if (bytes.length > 1) take(bytes.subarray(1))
        } else if (bytes[0] === STREAMS.status) last = endingOf(new TextDecoder().decode(bytes.subarray(1)))
    }
    const opened: boolean = await new Promise((resolve) => {
        begin = () => resolve(true)
        socket.onopen = () => {
            send(sized(cols, rows))
            if (!apart) resolve(true)
        }
        void ended.then(() => resolve(false))
    })
    return {opened, ended, send: (text: string) => send(framed(STREAMS.input, text)), resize: (cols: number, rows: number) => send(sized(cols, rows)), close: stop}
}

export const terminals: Terminals = {open}
