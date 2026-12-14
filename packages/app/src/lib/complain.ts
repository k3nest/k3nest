import type {ILogger} from 'lakutata'
import {randomBytes} from 'node:crypto'
import {Allowance} from './allowance.js'

/**
 * The lines of one kind within a minute. Requests cause them: whoever sends many must not fill the log of the container
 */
const allowance: Allowance = new Allowance(30)

/**
 * Write an error to the log, and count those that are too many
 * @param log
 * @param text
 * @param values
 */
export function complain(log: ILogger, text: string, ...values: unknown[]): void {
    for (const {kind, over} of allowance.settle()) log.error('%s: %d more like it', kind, over)
    if (allowance.take(text)) log.error(text, ...values)
}

/**
 * Write an error nobody expected to the log, under a number. It may say anything, such as a command with its output: the
 * browser is told the number only
 * @param error
 * @param log
 * @returns the number
 */
export function reportUnexpected(error: unknown, log: ILogger): string {
    const number: string = randomBytes(4).toString('hex')
    for (const {kind, over} of allowance.settle()) log.error('%s: %d more like it', kind, over)
    if (allowance.take('Errors')) log.error(error as Error, 'Error %s: %s', number, (error as Error)?.message)
    return number
}
