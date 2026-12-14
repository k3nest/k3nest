import type {LogQuestion, LogReader} from '../logs/follow'
import {pause} from '../api/http'

const PATHS: readonly string[] = ['/api/orders', '/api/orders/5821', '/api/cart', '/health', '/api/users/me', '/api/stock?sku=41', '/api/price']

/**
 * The same line for the same second, so that going back in time finds what was there
 */
function lineAt(pod: string, time: number, broken: boolean): string {
    const chance: number = [...`${pod}${time}`].reduce((sum: number, letter: string) => (sum * 33 + letter.charCodeAt(0)) % 99991, 7)
    const stamp: string = new Date(time + chance % 900).toISOString().replace('Z', `${String(chance % 1000).padStart(3, '0')}Z`)
    if (broken) return `${stamp} ${['starting', 'reading /etc/app/config.yaml', 'ERROR cannot reach postgres:5432: connection refused', 'panic: no database, giving up'][chance % 4]}`
    if (chance % 47 === 0) return `${stamp} ERROR upstream timed out after 3000 ms path=/api/price trace=${chance.toString(16)}`
    if (chance % 19 === 0) return `${stamp} WARN slow query took=${800 + chance % 900}ms rows=${chance % 300}`
    return `${stamp} INFO method=GET path=${PATHS[chance % PATHS.length]} status=200 took=${1 + chance % 80}ms`
}

const lines = ({pod, tail = 100, previous}: LogQuestion, until: number): string[] => Array.from({length: Math.min(tail, 3000)}, (_, i: number) => lineAt(pod, until - (Math.min(tail, 3000) - i) * 1000, !!previous))

/**
 * Logs of programs that do not exist
 */
export const demoLogs: LogReader = {
    read: async (question: LogQuestion) => {
        await pause(200)
        return lines(question, Math.floor(Date.now() / 1000) * 1000)
    },
    follow: async (question: LogQuestion, take: (lines: string[]) => void, signal: AbortSignal) => {
        await pause(200, signal)
        let time: number = Math.floor(Date.now() / 1000) * 1000
        if (!question.since) take(lines(question, time))
        while (!signal.aborted) {
            await pause(1000, signal)
            time += 1000
            if (!document.hidden) take([lineAt(question.pod, time, false)])
        }
    }
}
