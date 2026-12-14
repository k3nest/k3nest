import type {ApplicationOptions} from 'lakutata'
import {buildEntrypoints, buildHTTPServiceProxy} from 'lakutata/com/entrypoint'
import {commanderCLIEntrypoint} from 'lakutata/adapter/commander'
import {readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {AdminController} from '../controllers/AdminController.js'
import {NodeController} from '../controllers/NodeController.js'
import {OperationController} from '../controllers/OperationController.js'
import {StatusController} from '../controllers/StatusController.js'

const manifest: { version: string, description: string } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))

/**
 * The token of the control channel, which the supervisor writes at each start. Without it the supervisor refuses the
 * command, or there is none: the command says so when it asks
 */
function controlToken(): string {
    const files: string[] = process.env.CONTROL_TOKEN_FILE
        ? [process.env.CONTROL_TOKEN_FILE]
        : ['/run/k3nest/control.token', path.join(tmpdir(), 'k3nest-control.token')]
    for (const file of files) {
        try {
            return readFileSync(file, 'utf8')
        } catch {
            //The next one
        }
    }
    return ''
}

/**
 * The options of the k3nest command. It is a separate program that calls the control channel of the supervisor: running a
 * command in the supervisor's own application would launch a second supervisor
 * @param controlPort the port of the control channel
 */
export function config(controlPort: number = Number(process.env.CONTROL_PORT ?? 7070)): ApplicationOptions {
    return {
        id: 'k3nest-cli',
        name: 'k3nest-cli',
        components: {
            //The standard output belongs to the results of the commands
            log: {level: 'error', destinations: [process.stderr]},
            supervisor: buildHTTPServiceProxy({
                url: `http://127.0.0.1:${controlPort}/`,
                headers: {Authorization: `Bearer ${controlToken()}`}
            }),
            entrypoint: buildEntrypoints({
                controllers: [StatusController, NodeController, OperationController, AdminController],
                cli: commanderCLIEntrypoint({bin: 'k3nest', description: manifest.description, version: manifest.version, groups: {node: 'Add, remove and rebuild nodes', admin: 'Get into the management UI without a password'}})
            })
        },
        bootstrap: ['entrypoint']
    }
}
