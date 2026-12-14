import type {Reason} from 'shared'
import {pause, reasonOf} from '../api/http.ts'
import {stamped, type LogBook, type Stamped} from './book.ts'

/**
 * The log of one container
 */
export interface LogSource {
    namespace: string
    pod: string
    container: string
    /**
     * Nothing more will come: it is read once
     */
    ended?: boolean
}

export interface LogQuestion extends LogSource {
    /**
     * How many of the last lines
     */
    tail?: number
    /**
     * From this time on, as it stands in a line
     */
    since?: string
    /**
     * The container before this one, which has ended
     */
    previous?: boolean
}

/**
 * How logs are read: from Kubernetes, or made up for the demonstration
 */
export interface LogReader {
    /**
     * Read what is there
     */
    read(question: LogQuestion, signal: AbortSignal): Promise<string[]>
    /**
     * Follow until it ends or the signal
     * @returns when it has ended in an orderly way, as the container did
     * @throws ApiError
     */
    follow(question: LogQuestion, take: (lines: string[]) => void, signal: AbortSignal): Promise<void>
}

/**
 * How one of the logs is doing
 */
export interface FollowState {
    /**
     * waiting: nothing is written right now, as the container has ended or has not begun. It is looked at again
     */
    state: 'opening' | 'live' | 'waiting' | 'refused'
    reason?: Reason
}

const WAITS: readonly number[] = [1500, 3000, 6000, 12_000, 30_000]

/**
 * Follow one container for as long as it is there: through its restarts, and through a connection that breaks
 */
export async function followOne(reader: LogReader, question: LogQuestion, index: number, book: LogBook, onState: (state: FollowState) => void, onLines: () => void, signal: AbortSignal): Promise<void> {
    let last: string = ''
    const take = (lines: string[]): void => {
        onState({state: 'live'})
        //Going on begins at a whole second: what was there already comes again
        const fresh: Stamped[] = lines.map(stamped).filter(({stamp}: Stamped) => !stamp || !last || stamp.length === last.length && stamp > last || Date.parse(stamp) > Date.parse(last))
        if (!fresh.length) return
        last = fresh.findLast(({stamp}: Stamped) => stamp)?.stamp ?? last
        book.add(index, fresh)
        onLines()
    }
    for (let attempt: number = 0; !signal.aborted; attempt++) {
        const began: number = Date.now()
        try {
            await reader.follow(last ? {...question, tail: undefined, since: last} : question, take, signal)
            if (signal.aborted) return
            if (Date.now() - began > 20_000) attempt = 0
            onState({state: 'waiting'})
        } catch (error) {
            if (signal.aborted) return
            const reason: Reason = reasonOf(error)
            const over: boolean = ['K8S_Forbidden', 'E_KUBE_DENIED', 'E_FORBIDDEN', 'K8S_NotFound', 'E_LIMIT'].includes(reason.code)
            onState({state: over ? 'refused' : 'waiting', reason})
            if (over) return
        }
        await pause(WAITS[Math.min(attempt, WAITS.length - 1)], signal).catch(() => undefined)
    }
}

/**
 * The lines before the ones that are there
 * @param have how many lines of it are there
 * @param oldest the time of the first one
 */
export async function readEarlier(reader: LogReader, source: LogSource, have: number, more: number, oldest: number, signal: AbortSignal): Promise<Stamped[]> {
    const lines: Stamped[] = (await reader.read({...source, tail: have + more}, signal)).map(stamped)
    return lines.filter(({at}: Stamped) => at < oldest).slice(-more)
}
