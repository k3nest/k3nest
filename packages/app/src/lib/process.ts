import {type ChildProcess, execFile, type ExecFileException, spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {CommandFailedException} from '../exceptions/CommandFailedException.js'

/**
 * Run a program to its end and return its standard output. Its arguments appear in the error: never give it a secret
 * @param command
 * @param args
 * @param signal ends the program when aborted
 * @param input what it reads from its standard input
 */
export function run(command: string, args: string[], signal?: AbortSignal, input?: string): Promise<string> {
    return new Promise((resolve: (output: string) => void, reject: (error: Error) => void): void => {
        const child: ChildProcess = execFile(command, args, {signal: signal, maxBuffer: 16 * 1024 * 1024}, (error: ExecFileException | null, stdout: string, stderr: string): void => {
            if (!error) return resolve(stdout)
            if (signal?.aborted) return reject(signal.reason)
            const failure: CommandFailedException = new CommandFailedException('{command} failed: {reason}', {
                command: [command, ...args].join(' '),
                reason: stderr.trim() || error.message
            })
            failure.reason = stderr.trim() || error.message
            if (typeof error.code === 'number') failure.exitStatus = error.code
            reject(failure)
        })
        if (input !== undefined) child.stdin?.end(input)
    })
}

/**
 * Whether a program succeeds
 * @param command
 * @param args
 */
export async function succeeds(command: string, args: string[]): Promise<boolean> {
    return run(command, args).then((): boolean => true, (): boolean => false)
}

/**
 * Follow a text file that another program writes, from its beginning, line by line
 * @param file
 * @param onLine
 * @returns stops following
 */
export function follow(file: string, onLine: (line: string) => void): () => void {
    const tail: ChildProcess = spawn('tail', ['-n', '+1', '-F', file], {stdio: ['ignore', 'pipe', 'ignore']})
    tail.on('error', (): void => undefined)
    createInterface({input: tail.stdout!}).on('line', onLine)
    return (): void => void tail.kill()
}
