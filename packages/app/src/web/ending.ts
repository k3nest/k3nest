import type {ServerResponse} from 'node:http'
import type {Duplex} from 'node:stream'
import type {Session} from './types.js'

/**
 * A signal for what is done for a browser: aborted when its session ends, or its connection or answer closes. Not
 * AbortSignal.any(): that leaves something behind at the signal of the session each time (seen with Node.js 24.11), and a
 * session answers millions of requests for somebody who wants it to
 * @param session
 * @param stream
 */
export function endingWith({signal}: Session, stream: ServerResponse | Duplex): AbortSignal {
    const ending: AbortController = new AbortController()
    const end = (): void => ending.abort(signal.reason)
    const gone = (): void => {
        signal.removeEventListener('abort', end)
        ending.abort(new Error('The browser is gone'))
    }
    signal.addEventListener('abort', end)
    stream.once('close', gone)
    if (signal.aborted) end()
    if (stream.closed) gone()
    return ending.signal
}

/**
 * The same for a call of a program: aborted when its session ends, such as when its token is revoked, or when it is called off. What is
 * returned has to be let go of when the call is over
 * @param session
 * @param signal of the call
 */
export function endingOf({signal: session}: Session, signal: AbortSignal): { signal: AbortSignal, release: () => void } {
    const ending: AbortController = new AbortController()
    const end = (): void => ending.abort((session.aborted ? session : signal).reason)
    for (const each of [session, signal]) each.addEventListener('abort', end)
    if (session.aborted || signal.aborted) end()
    return {signal: ending.signal, release: (): void => {
        for (const each of [session, signal]) each.removeEventListener('abort', end)
    }}
}
