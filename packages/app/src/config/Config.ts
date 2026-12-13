import type {ApplicationOptions} from 'lakutata'
import {buildEntrypoints, httpServiceEntrypoint} from 'lakutata/com/entrypoint'
import {expressHTTPEntrypoint, jsonEnvelope} from 'lakutata/adapter/express'
import compression from 'compression'
import renderUI, {type UIHandler} from 'ui'
import {SeedServer} from '../components/SeedServer.js'
import {Shutdown} from '../components/Shutdown.js'
import {HealthController} from '../controllers/HealthController.js'
import {StatusController} from '../controllers/StatusController.js'

export interface SupervisorOptions {
    /**
     * The port of the management UI and its API
     */
    port?: number
    /**
     * The port of the control channel, which the k3nest command calls
     */
    controlPort?: number
    /**
     * Whether the supervisor runs the cluster: only where K3NEST_CLUSTER is 1, which the image sets. Elsewhere (the tests,
     * npm run dev) only the UI and the control channel are served, and the network of the machine is left alone
     */
    cluster?: boolean
}

/**
 * The options of the supervisor
 * @param options from the environment by default
 */
export function config(options: SupervisorOptions = {}): ApplicationOptions {
    const {
        port = Number(process.env.PORT ?? 8080),
        controlPort = Number(process.env.CONTROL_PORT ?? 7070),
        cluster = process.env.K3NEST_CLUSTER === '1'
    } = options
    //The pages are compiled on demand in development, served from the build of next in production
    const ui: UIHandler = renderUI({dev: process.env.NODE_ENV !== 'production'})
    return {
        id: 'k3nest',
        name: 'k3nest',
        //The Shutdown component handles the signals: the exit status tells whether every node stopped cleanly, and the
        //default handling always exits with 0
        shutdownSignals: false,
        components: {
            log: {level: 'info'},
            shutdown: {class: Shutdown},
            ...(cluster ? {
                //Not an adapter of the entrypoint: every HTTP adapter serves all the HTTP actions, so the bridge would
                //serve the API of the UI and the port of the UI the seeds, which carry the cluster token
                seedServer: {
                    class: SeedServer,
                    interfaceName: 'k3br0',
                    port: Number(process.env.SEED_PORT ?? 8000),
                    root: '/run/k3nest/seed'
                }
            } : {}),
            entrypoint: buildEntrypoints({
                controllers: [HealthController, StatusController],
                http: expressHTTPEntrypoint({
                    port: port,
                    //Loopback only until the UI has authentication: on all the interfaces, the guests and their pods
                    //would reach it at the address of the bridge
                    host: '127.0.0.1',
                    respond: jsonEnvelope(),
                    before: (app, {server}): void => {
                        app.use(compression())
                        ui.attach(server)
                    },
                    //The paths outside of the actions are the pages of the Next.js application
                    fallback: ui
                }),
                //The control channel, for the k3nest command inside the container
                service: httpServiceEntrypoint({host: '127.0.0.1', port: controlPort})
            })
        },
        //Shutdown first: it handles the signals from then on, during the rest of the launch too. Long work does not
        //belong here, it starts once the application has launched
        bootstrap: ['shutdown', ...(cluster ? ['seedServer'] : []), 'entrypoint']
    }
}
