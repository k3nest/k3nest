import type {ApplicationOptions} from 'lakutata'
import {buildEntrypoints, buildHTTPServiceProxy} from 'lakutata/com/entrypoint'
import {commanderCLIEntrypoint} from 'lakutata/adapter/commander'
import {readFileSync} from 'node:fs'
import {NodeController} from '../controllers/NodeController.js'
import {StatusController} from '../controllers/StatusController.js'

const manifest: { version: string, description: string } = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'))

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
            supervisor: buildHTTPServiceProxy({url: `http://127.0.0.1:${controlPort}/`}),
            entrypoint: buildEntrypoints({
                controllers: [StatusController, NodeController],
                cli: commanderCLIEntrypoint({bin: 'k3nest', description: manifest.description, version: manifest.version})
            })
        },
        bootstrap: ['entrypoint']
    }
}
