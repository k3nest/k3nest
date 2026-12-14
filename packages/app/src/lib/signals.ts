/**
 * Wait for something that goes on by itself, as long as a signal is not aborted
 * @param work
 * @param signal
 */
export async function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
    signal.throwIfAborted()
    let abort: () => void
    try {
        return await Promise.race([
            work,
            new Promise<never>((_: unknown, reject: (reason: unknown) => void): void => signal.addEventListener('abort', abort = (): void => reject(signal.reason), {once: true}))
        ])
    } finally {
        signal.removeEventListener('abort', abort!)
    }
}
