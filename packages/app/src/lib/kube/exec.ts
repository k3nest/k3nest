import type {IncomingMessage} from 'node:http'
import type {RawData, WebSocket} from 'ws'
import type {KubeStatus} from 'shared/live'
import {GatewayException} from '../../exceptions/GatewayException.js'
import {KubeException} from '../../exceptions/KubeException.js'
import {type KubeClient, readStatus} from './client.js'

/**
 * What a command in a container said
 */
export interface ExecOutcome {
    output: string
    errors: string
    /**
     * Its exit status; undefined when it did not end in time, or Kubernetes does not know it
     */
    status?: number
    /**
     * Whether it was cut off at the limit of time or of length
     */
    cut?: 'time' | 'length'
    /**
     * Why it did not run, in the words of Kubernetes
     */
    failure?: string
}

/**
 * The first byte of a message says what it is of: 1 the output, 2 the errors, 3 how it ended
 */
const [OUTPUT, ERRORS, STATUS] = [1, 2, 3]

/**
 * Run a command in a container, without a terminal and without input
 * @param client of the person who runs it
 * @param url of the exec of the pod, with the command in its query
 * @param limits time in milliseconds, length in bytes of both streams together
 * @param signal
 * @param started is called once the command runs
 * @throws KubeException when Kubernetes refuses
 */
export function exec(client: KubeClient, url: string, {time, length}: { time: number, length: number }, signal: AbortSignal, started: () => void): Promise<ExecOutcome> {
    return new Promise((resolve: (outcome: ExecOutcome) => void, reject: (error: Error) => void): void => {
        const socket: WebSocket = client.webSocket(url, 'v4.channel.k8s.io', length + 1024)
        const said: Record<number, Buffer[]> = {[OUTPUT]: [], [ERRORS]: []}
        let size: number = 0
        let ending: Partial<ExecOutcome> = {}
        const finish = (more: Partial<ExecOutcome> = {}): void => {
            clearTimeout(timer)
            signal.removeEventListener('abort', stop)
            const text = (stream: number): string => Buffer.concat(said[stream]).toString('utf8')
            resolve({output: text(OUTPUT), errors: text(ERRORS), ...ending, ...more})
            socket.terminate()
        }
        const fail = (error: Error): void => {
            clearTimeout(timer)
            signal.removeEventListener('abort', stop)
            reject(error)
            socket.terminate()
        }
        const stop = (): void => fail(Object.assign(new Error('The call was ended'), {name: 'AbortError'}))
        //What runs in the container goes on: Kubernetes has no way to end it, as with kubectl exec
        const timer: NodeJS.Timeout = setTimeout((): void => finish({cut: 'time'}), time)
        signal.addEventListener('abort', stop)
        if (signal.aborted) stop()
        socket.on('open', started)
        socket.on('message', (data: RawData): void => {
            const message: Buffer = data as Buffer
            const stream: number = message[0]
            const content: Buffer = message.subarray(1)
            if (stream === STATUS) {
                ending = outcomeOf(content.toString('utf8'))
                return
            }
            if (!said[stream]) return
            const room: number = length - size
            said[stream].push(content.subarray(0, room))
            size += content.length
            if (content.length > room) finish({cut: 'length'})
        })
        socket.on('close', (): void => finish())
        socket.on('error', (error: Error): void => fail(new GatewayException('E_CLUSTER_ANSWER', 'The command could not be run: {reason}', {reason: error.message})))
        socket.on('unexpected-response', (_request: unknown, answer: IncomingMessage): void => void readStatus(answer).then((status: KubeStatus): void => fail(new KubeException(status)), fail))
    })
}

function outcomeOf(text: string): Partial<ExecOutcome> {
    try {
        const status = JSON.parse(text) as KubeStatus & { status?: string, details?: { causes?: { reason?: string, message?: string }[] } }
        if (status.status === 'Success') return {status: 0}
        const code: string | undefined = status.details?.causes?.find(({reason}): boolean => reason === 'ExitCode')?.message
        return code ? {status: Number(code)} : {failure: status.message ?? text}
    } catch {
        return {failure: text}
    }
}
