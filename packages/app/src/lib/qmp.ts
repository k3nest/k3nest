import {createConnection, type Socket} from 'node:net'
import {createInterface} from 'node:readline'

/**
 * Give a command to QEMU through its QMP socket and return its result
 * @param socketPath
 * @param command such as "system_powerdown"
 * @param timeout in milliseconds
 */
export function qmp(socketPath: string, command: string, timeout: number = 5000): Promise<unknown> {
    return new Promise((resolve: (result: unknown) => void, reject: (error: Error) => void): void => {
        const socket: Socket = createConnection(socketPath)
        const end = (settle: () => void): void => {
            socket.destroy()
            settle()
        }
        socket.setTimeout(timeout, (): void => end((): void => reject(new Error(`QMP: no answer to ${command}`))))
        socket.on('error', (error: Error): void => end((): void => reject(error)))
        socket.on('close', (): void => reject(new Error(`QMP: closed before the answer to ${command}`)))
        let answers: number = 0
        createInterface({input: socket}).on('line', (line: string): void => {
            const message = JSON.parse(line) as { QMP?: unknown, return?: unknown, error?: { desc: string } }
            //The greeting: the commands are accepted once the capabilities are negotiated
            if (message.QMP) return void socket.write('{"execute":"qmp_capabilities"}\n')
            if (message.error) return end((): void => reject(new Error(`QMP: ${message.error!.desc}`)))
            //The events come between the answers
            if (!('return' in message)) return
            if (++answers === 1) return void socket.write(`${JSON.stringify({execute: command})}\n`)
            end((): void => resolve(message.return))
        }).on('error', (): void => undefined)
    })
}
