import {createHash, type Hash} from 'node:crypto'
import {createReadStream, existsSync} from 'node:fs'
import {mkdir, rename, rm, stat} from 'node:fs/promises'
import path from 'node:path'
import {pipeline} from 'node:stream/promises'
import {CommandFailedException} from '../exceptions/CommandFailedException.js'
import {SetupException} from '../exceptions/SetupException.js'
import {run} from './process.js'

const PROGRESS_INTERVAL: number = 10000

/**
 * curl rather than fetch(): it follows the proxy of the environment, tries again, and resumes. A connection that gives
 * less than 1 KiB/s for a minute is dropped
 */
const CURL: string[] = ['-fL', '--retry', '3', '--connect-timeout', '30', '--speed-limit', '1024', '--speed-time', '60']

/**
 * The exit statuses of curl when the server refuses the request, or the part of the file asked for: an HTTP error, no
 * support for ranges, a resume that is not possible
 */
const REFUSED: number[] = [22, 33, 36]

/**
 * The SHA-256 of a file
 * @param file
 * @param signal
 */
export async function checksumOf(file: string, signal?: AbortSignal): Promise<string> {
    const hash: Hash = createHash('sha256')
    await pipeline(createReadStream(file), hash, {signal: signal})
    return hash.digest('hex')
}

/**
 * Find the checksum of a file in a SHA256SUMS file
 * @param sums its content: a checksum, a space, "*" or a space, and a file name on each line
 * @param name
 */
export function findChecksum(sums: string, name: string): string | undefined {
    for (const line of sums.split('\n')) {
        const [, checksum, file] = line.match(/^([0-9a-f]{64}) [ *](.+)$/) ?? []
        if (file === name) return checksum
    }
    return undefined
}

/**
 * Download a text
 * @param url
 * @param signal
 */
export function downloadText(url: string, signal: AbortSignal): Promise<string> {
    return run('curl', [...CURL, '-sS', url], signal).catch((error: Error): never => {
        throw unavailable(url, error)
    })
}

/**
 * What a failed download fails with: the address and the reason, without the command
 */
function unavailable(url: string, error: Error): Error {
    return error instanceof CommandFailedException ? new SetupException('{url} cannot be downloaded: {reason}', {url: url, reason: error.reason}) : error
}

/**
 * Download a file, which appears under its name once it is complete and has the checksum expected. A download that was
 * interrupted goes on where it stopped, when there is a checksum to tell that the parts belong together
 * @param url
 * @param file
 * @param options progress: called every ten seconds with the size downloaded, in MiB
 */
export async function download(url: string, file: string, options: { signal: AbortSignal, checksum?: string, progress?: (size: number) => void }): Promise<void> {
    const partial: string = `${file}.part`
    await mkdir(path.dirname(file), {recursive: true})
    const verified = async (): Promise<boolean> => !options.checksum || await checksumOf(partial, options.signal) === options.checksum
    if (!options.checksum) await rm(partial, {force: true})
    //Stopped between the end of the download and the renaming
    else if (existsSync(partial) && await verified()) return rename(partial, file)
    const resumed: boolean = existsSync(partial)
    const timer: NodeJS.Timeout = setInterval((): void => {
        stat(partial).then(({size}): void => options.progress?.(Math.round(size / 1048576)), (): void => undefined)
    }, PROGRESS_INTERVAL)
    try {
        await run('curl', [...CURL, '--no-progress-meter', '--continue-at', '-', '-o', partial, url], options.signal)
    } catch (error) {
        if (error instanceof CommandFailedException && REFUSED.includes(error.exitStatus ?? 0)) {
            await rm(partial, {force: true})
            //The part that was there cannot be completed
            if (resumed) return download(url, file, options)
        }
        throw unavailable(url, error as Error)
    } finally {
        clearInterval(timer)
    }
    if (!await verified()) {
        await rm(partial)
        //The part that was there belonged to something else
        if (resumed) return download(url, file, options)
        throw new SetupException('{url} does not have the checksum published for it', {url: url})
    }
    await rename(partial, file)
}
