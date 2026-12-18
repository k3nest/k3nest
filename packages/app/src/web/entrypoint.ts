import type {ILogger, Module} from 'lakutata'
import {expressHTTPEntrypoint} from 'lakutata/adapter/express'
import type {Express, NextFunction, Request, Response} from 'express'
import type {IncomingMessage, Server as HTTPServer, ServerResponse} from 'node:http'
import {PermissionGuard} from '../middlewares/PermissionGuard.js'
import type {Front} from './Front.js'
import {envelope} from './responder.js'

/**
 * The HTTP actions, behind the front door
 * @param programs what answers the programs of an AI behind the same door: see mcpEntrypoint()
 */
export function uiEntrypoint(programs?: (request: IncomingMessage, response: ServerResponse) => void): ReturnType<typeof expressHTTPEntrypoint> {
    let front: Front
    let log: ILogger
    return expressHTTPEntrypoint({
        //Both belong to the front door: the adapter gives its server to it, instead of listening on an interface
        interface: 'ui',
        interfaceListening: {
            listenOnAll: async (_selectors: unknown, server: unknown): Promise<Front[]> => {
                await front.open(server as HTTPServer)
                return [front]
            }
        },
        //Who is slow to say what they want holds a connection of the process that owns the virtual machines
        server: {headersTimeout: 10000, requestTimeout: 120000, connectionsCheckingInterval: 2000},
        body: {limit: '256kb'},
        //The query of a write is no input: what is typed into a form must not work from an address either, as those are logged
        input: (request: Request): Record<string, unknown> => ['GET', 'HEAD'].includes(request.method) ? {...request.query} : {...request.body},
        respond: envelope((): ILogger => log),
        middlewares: [PermissionGuard],
        before: async (app: Express, {module, server}: { module: Module, server: HTTPServer }): Promise<void> => {
            front = await module.getObject<Front>('front')
            log = await module.getObject('log') as unknown as ILogger
            await front.install(app, server, programs)
        },
        fallback: (request: Request, response: Response, next: NextFunction): void => front.serve(request, response, next)
    })
}
