import type {ApplicationOptions} from 'lakutata'
import {buildEntrypoints, httpServiceEntrypoint} from 'lakutata/com/entrypoint'
import {expressHTTPEntrypoint, jsonEnvelope} from 'lakutata/adapter/express'
import compression from 'compression'
import renderUI, {type UIHandler} from 'ui'
import {BaseImages} from '../components/BaseImages.js'
import {ClusterSpec} from '../components/ClusterSpec.js'
import {Dnsmasq} from '../components/Dnsmasq.js'
import {GuestAccess} from '../components/GuestAccess.js'
import {Host} from '../components/Host.js'
import {K3sReleases} from '../components/K3sReleases.js'
import {Kubeconfig} from '../components/Kubeconfig.js'
import {Network} from '../components/Network.js'
import {Nodes} from '../components/Nodes.js'
import {Provisioner} from '../components/Provisioner.js'
import {Reconciler} from '../components/Reconciler.js'
import {Secrets} from '../components/Secrets.js'
import {Seeds} from '../components/Seeds.js'
import {SeedServer} from '../components/SeedServer.js'
import {Shutdown} from '../components/Shutdown.js'
import {ClusterController} from '../controllers/ClusterController.js'
import {HealthController} from '../controllers/HealthController.js'
import {StatusController} from '../controllers/StatusController.js'
import {BRIDGE, RUN_DIRECTORY} from '../lib/constants.js'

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

type Environment = Record<string, string | undefined>

/**
 * The options of the cluster set in the environment of the container; the others keep their defaults, in ClusterSpec. An
 * empty variable counts as not set
 * @param env
 */
export function clusterOptions(env: Environment): Record<string, string | number> {
    const number = (value: string | undefined): number | undefined => value ? Number(value) : undefined
    const options: Record<string, string | number | undefined> = {
        storage: env.STORAGE,
        nodes: number(env.NODES),
        guestArch: env.GUEST_ARCH,
        nodeCpus: number(env.NODE_CPUS),
        nodeMemory: number(env.NODE_MEM),
        nodeDisk: env.NODE_DISK,
        netPrefix: env.NET_PREFIX,
        netDomain: env.NET_DOMAIN,
        vhost: env.VHOST,
        seedPort: number(env.SEED_PORT),
        apiPort: number(env.API_PORT),
        k3sVersion: env.K3S_VERSION,
        k3sDownloadUrl: env.K3S_DOWNLOAD_URL,
        k3sInstallerUrl: env.K3S_INSTALLER_URL,
        ubuntuRelease: env.UBUNTU_RELEASE,
        shutdownTimeout: number(env.SHUTDOWN_TIMEOUT),
        baseImageUrl: env.BASE_IMAGE_URL,
        baseImageSumsUrl: env.BASE_IMAGE_SUMS_URL
    }
    return Object.fromEntries(Object.entries(options).filter((entry): entry is [string, string | number] => entry[1] !== undefined && entry[1] !== ''))
}

/**
 * The components of the cluster
 * @param env
 */
function clusterComponents(env: Environment): NonNullable<ApplicationOptions['components']> {
    const spec: Record<string, string | number> = clusterOptions(env)
    return {
        spec: {class: ClusterSpec, ...spec},
        host: {class: Host},
        baseImages: {class: BaseImages},
        secrets: {class: Secrets},
        network: {class: Network},
        dnsmasq: {class: Dnsmasq},
        seeds: {class: Seeds},
        nodes: {class: Nodes},
        guestAccess: {class: GuestAccess},
        k3sReleases: {class: K3sReleases},
        provisioner: {class: Provisioner},
        kubeconfig: {class: Kubeconfig},
        //Not an adapter of the entrypoint: every HTTP adapter serves all the HTTP actions, so the bridge would serve the
        //API of the UI to the guests and their pods
        seedServer: {
            class: SeedServer,
            interfaceName: BRIDGE,
            port: spec.seedPort ?? 8000,
            root: `${RUN_DIRECTORY}/seed`,
            logFile: `${spec.storage ?? '/storage'}/logs/seed-http.log`
        },
        reconciler: {class: Reconciler}
    }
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
            ...(cluster ? clusterComponents(process.env) : {}),
            entrypoint: buildEntrypoints({
                controllers: [HealthController, cluster ? ClusterController : StatusController],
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
        //belong here: the reconciler does it once the application has launched
        bootstrap: ['shutdown', ...(cluster ? ['seedServer'] : []), 'entrypoint', ...(cluster ? ['reconciler'] : [])]
    }
}
