import {Exception, exceptionParams, type ILogger} from 'lakutata'
import {describeError, type ExpressResponder, statusOfError} from 'lakutata/adapter/express'
import type {Request, Response} from 'express'
import type {ServerResponse} from 'node:http'
import {reportUnexpected} from '../lib/complain.js'

/**
 * The body of every answer of the API: what the UI needs to say an error in its own words, or the data
 */
export interface Envelope {
    errno: string | null
    errMsg: string | null
    params: Record<string, string | number>
    data: unknown
}

/**
 * What the browser is told about an error. One that was not meant for people may contain anything, such as a command with its
 * output: it goes to the log under a number, and the browser gets the number
 * @param error
 * @param log
 */
export function describe(error: unknown, log: ILogger): { status: number, body: Envelope } {
    const status: number = statusOfError(error)
    if (status === 500 || (status > 500 && !(error instanceof Exception))) {
        const number: string = reportUnexpected(error, log)
        return {status: 500, body: {errno: 'E_INTERNAL', errMsg: `Something went wrong, see the log of the container for ${number}`, params: {number: number}, data: null}}
    }
    const {errno, errMsg} = describeError(error)
    const params: Record<string, string | number> = {}
    if (error instanceof Exception) for (const [name, value] of Object.entries(exceptionParams(error) ?? {})) if (typeof value === 'string' || typeof value === 'number') params[name] = value
    return {status: status, body: {errno: String(errno), errMsg: errMsg, params: params, data: null}}
}

/**
 * Answer with an error, outside of Express too
 * @param response
 * @param error
 * @param log
 */
export function refuse(response: ServerResponse, error: unknown, log: ILogger): void {
    if (response.headersSent) return void response.destroy()
    const {status, body} = describe(error, log)
    if (typeof body.params.seconds === 'number') response.setHeader('Retry-After', body.params.seconds)
    else if (status === 503) response.setHeader('Retry-After', 5)
    response.statusCode = status
    response.setHeader('Content-Type', 'application/json; charset=utf-8')
    response.end(JSON.stringify(body))
}

/**
 * How the actions answer
 * @param log
 */
export function envelope(log: () => ILogger): ExpressResponder {
    return {
        success: (response: Response, data: unknown): void => {
            response.json({errno: null, errMsg: null, params: {}, data: data === undefined ? null : data} satisfies Envelope)
        },
        error: (response: Response, error: unknown, _request: Request, origin: 'action' | 'request'): void => {
            //The parser of the bodies quotes the body, which may contain a password
            const type: string | undefined = (error as { type?: string }).type
            if (origin === 'request' && type?.startsWith('entity.')) {
                response.status(statusOfError(error)).json({errno: 'E_BODY', errMsg: 'The body cannot be read', params: {}, data: null} satisfies Envelope)
                return
            }
            refuse(response, error, log())
        }
    }
}
