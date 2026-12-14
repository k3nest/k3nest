import type {ILogger} from 'lakutata'
import type {IncomingMessage, OutgoingHttpHeaders, ServerResponse} from 'node:http'
import {pipeline} from 'node:stream/promises'
import type {KubeStatus} from 'shared/live'
import {GatewayException} from '../exceptions/GatewayException.js'
import {KubeException} from '../exceptions/KubeException.js'
import {reportUnexpected} from '../lib/complain.js'

/**
 * How long nothing may move between a browser and the supervisor in an answer, in milliseconds
 */
export const STALLED: number = 120000

/**
 * On every answer of Kubernetes. It may hold anything somebody wrote: a browser must never take it for a page of k3nest,
 * nor keep it. no-transform keeps what compresses away from it
 */
const SAFE_HEADERS: OutgoingHttpHeaders = {
    'Cache-Control': 'no-store, no-transform',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': 'sandbox'
}

/**
 * What is passed on of the headers of Kubernetes. The pages take the time of now from date: Kubernetes runs in a virtual
 * machine, with a clock of its own, and all ages are counted by it
 */
const PASSED_HEADERS: readonly string[] = ['content-type', 'content-encoding', 'content-length', 'date', 'warning', 'retry-after', 'audit-id']

/**
 * What a browser may be told about an error. One that nobody expected may say anything: it goes to the log under a number,
 * and the browser gets the number
 * @param error
 * @param log
 */
export function tellable(error: unknown, log: ILogger): GatewayException | KubeException {
    if (error instanceof GatewayException || error instanceof KubeException) return error
    const number: string = reportUnexpected(error, log)
    return new GatewayException('E_INTERNAL', 'Something went wrong in k3nest, see the log of the container for {number}', {number: number})
}

/**
 * An error in the form of Kubernetes: who asks for something of Kubernetes has one form to read
 * @param error
 */
export function statusOfError(error: GatewayException | KubeException): KubeStatus {
    if (error instanceof KubeException) return error.status
    const {errno, statusCode, message, params} = error
    const down: boolean = statusCode === 503
    return {
        kind: 'Status',
        apiVersion: 'v1',
        status: 'Failure',
        code: statusCode,
        reason: errno,
        message: message,
        details: {...(down ? {retryAfterSeconds: 2} : {}), params: params}
    }
}

/**
 * Answer with an error. An answer that has begun is broken off: its reader must not take it for complete
 * @param response
 * @param error
 */
export function refuse(response: ServerResponse, error: GatewayException | KubeException): void {
    if (response.headersSent || response.destroyed) return void response.destroy()
    const status: KubeStatus = statusOfError(error)
    const body: string = JSON.stringify(status)
    response.writeHead(status.code, {
        ...SAFE_HEADERS,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        ...(status.details?.retryAfterSeconds ? {'Retry-After': String(status.details.retryAfterSeconds)} : {}),
        //What was not read of the request is not read any more: the next one could not be told from it
        ...(response.req.complete ? {} : {Connection: 'close'})
    }).end(body)
}

/**
 * Pass an answer of Kubernetes on, byte for byte. A slow reader slows Kubernetes down, not the supervisor
 * @param answer
 * @param response
 * @param headers more of them
 */
export async function passOn(answer: IncomingMessage, response: ServerResponse, headers: OutgoingHttpHeaders = {}): Promise<void> {
    const passed: OutgoingHttpHeaders = Object.fromEntries(PASSED_HEADERS.filter((name: string): boolean => answer.headers[name] !== undefined).map((name: string): [string, string | string[]] => [name, answer.headers[name]!]))
    response.writeHead(answer.statusCode!, {...passed, ...SAFE_HEADERS, ...headers})
    await pipeline(answer, response)
}
