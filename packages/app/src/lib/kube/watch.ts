import type {IncomingMessage} from 'node:http'
import {setTimeout as sleep} from 'node:timers/promises'
import type {KubeStatus} from 'shared/live'
import {KubeException} from '../../exceptions/KubeException.js'
import {type KubeClient, type KubeList, readStatus} from './client.js'
import {Lines} from './lines.js'

/**
 * What every object has
 */
export interface KubeObject {
    metadata: {
        name: string
        namespace?: string
        uid?: string
        resourceVersion?: string
        labels?: Record<string, string>
    }
}

export interface Follower<T> {
    /**
     * All of them, at first and each time the events between cannot be had any more
     */
    all(items: T[]): void
    changed(item: T): void
    removed(item: T): void
    /**
     * It is tried again by itself
     */
    failed?(error: Error): void
}

interface WatchEvent<T> {
    type: 'ADDED' | 'MODIFIED' | 'DELETED' | 'BOOKMARK' | 'ERROR'
    object: T | KubeStatus
}

const LONGEST_LINE: number = 4 * 1024 * 1024

/**
 * After how long the API server ends a watch, in seconds. One that hangs does not hang for ever
 */
const LASTS: number = 600

const LONGEST_PAUSE: number = 15000

/**
 * The versions between are not kept any more: the list has to be read again
 */
class GoneError extends Error {
}

/**
 * Follow a list for as long as the signal lets it: read it, then have its changes told. For the small lists the supervisor
 * needs itself: the objects are held in memory
 * @param client
 * @param path of the list, without a query
 * @param query selectors
 * @param follower
 * @param signal
 */
export async function follow<T extends KubeObject>(client: KubeClient, path: string, query: Record<string, string>, follower: Follower<T>, signal: AbortSignal): Promise<void> {
    let version: string | undefined
    let pause: number = 0
    while (!signal.aborted) {
        try {
            if (pause) await sleep(pause, undefined, {signal: signal})
            if (version === undefined) {
                const list: KubeList<T> = await client.list<T>(path, query, signal)
                follower.all(list.items)
                version = list.resourceVersion
            }
            for await (const {type, object} of events<T>(client, path, {...query, resourceVersion: version}, signal)) {
                if (signal.aborted) return
                const item: T = object as T
                if (type === 'DELETED') follower.removed(item)
                else if (type !== 'BOOKMARK') follower.changed(item)
                version = item.metadata.resourceVersion ?? version
                pause = 0
            }
            //An API server that ends every watch at once is not asked again without a pause
            pause ||= 100
        } catch (error) {
            if (signal.aborted) return
            //Only the list tells what is there now
            version = undefined
            const gone: boolean = error instanceof GoneError || (error instanceof KubeException && error.code === 410)
            pause = Math.min(LONGEST_PAUSE, pause * 2 || (gone ? 100 : 1000))
            if (!gone) follower.failed?.(error as Error)
        }
    }
}

async function* events<T>(client: KubeClient, path: string, query: Record<string, string>, signal: AbortSignal): AsyncGenerator<WatchEvent<T>> {
    const parameters: URLSearchParams = new URLSearchParams({...query, watch: '1', allowWatchBookmarks: 'true', timeoutSeconds: String(LASTS)})
    const answer: IncomingMessage = await client.send({url: `${path}?${parameters}`, headers: {Accept: 'application/json'}, signal: signal})
    if (answer.statusCode !== 200) throw new KubeException(await readStatus(answer))
    const lines: Lines = new Lines(LONGEST_LINE)
    for await (const chunk of answer) {
        for (const line of lines.push(chunk as Buffer)) {
            const event: WatchEvent<T> = JSON.parse(line.toString('utf8'))
            if (event.type !== 'ERROR') {
                yield event
                continue
            }
            const status: KubeStatus = event.object as KubeStatus
            if (status.code === 410) throw new GoneError('The version is gone')
            throw new KubeException(status)
        }
    }
}
