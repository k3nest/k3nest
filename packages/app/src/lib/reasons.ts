import {exceptionParams} from 'lakutata'
import type {Reason} from 'shared'

/**
 * How much of the original text of an error is kept, in characters
 */
const RAW_LIMIT: number = 2000

/**
 * An error as the UI, the command and the files know it: a code, its parameters, and the original text
 * @param error
 */
export function reasonOf(error: unknown): Reason {
    const {errno, message} = error as { errno?: unknown, message?: string }
    const params: Record<string, string | number> = Object.fromEntries(Object.entries(exceptionParams(error as Error) ?? {})
        .filter((entry): entry is [string, string | number] => typeof entry[1] === 'string' || typeof entry[1] === 'number')
        .map(([name, value]): [string, string | number] => [name, typeof value === 'string' ? value.slice(0, RAW_LIMIT) : value]))
    return {
        code: typeof errno === 'string' ? errno : 'E_UNEXPECTED',
        ...(Object.keys(params).length ? {params: params} : {}),
        raw: (message ?? String(error)).slice(0, RAW_LIMIT)
    }
}
