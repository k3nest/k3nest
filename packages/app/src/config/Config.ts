import type {ApplicationOptions} from 'lakutata'
import type {HelmRepository} from 'shared/helm'
import {buildEntrypoints, httpServiceEntrypoint} from 'lakutata/com/entrypoint'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {ControlToken} from '../components/ControlToken.js'
import {Shutdown} from '../components/Shutdown.js'
import {Tailnet} from '../components/Tailnet.js'
import {ClusterController} from '../controllers/ClusterController.js'
import {ClusterToolController} from '../controllers/ClusterToolController.js'
import {CredentialController} from '../controllers/CredentialController.js'
import {HealthController} from '../controllers/HealthController.js'
import {HelmController} from '../controllers/HelmController.js'
import {KubeToolController} from '../controllers/KubeToolController.js'
import {LanController} from '../controllers/LanController.js'
import {UsageController} from '../controllers/UsageController.js'
import {VolumeController} from '../controllers/VolumeController.js'
import {NodeController} from '../controllers/NodeController.js'
import {NodeToolController} from '../controllers/NodeToolController.js'
import {OperationController} from '../controllers/OperationController.js'
import {ReleaseController} from '../controllers/ReleaseController.js'
import {StatusController} from '../controllers/StatusController.js'
import {TailnetController} from '../controllers/TailnetController.js'
import {TokenController} from '../controllers/TokenController.js'
import {RUN_DIRECTORY} from '../lib/constants.js'
import {ControlGuard} from '../middlewares/ControlGuard.js'
import {REQUIREMENTS} from '../web/access.js'
import {uiEntrypoint} from '../web/entrypoint.js'
import {mcpEntrypoint} from '../web/mcp.js'
import {clusterComponents} from './cluster.js'
import {gatewayComponents, type KubeLocation} from './gateway.js'
import {uiPort, webComponents, webControllers} from './web.js'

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
     * Where the token of the control channel is written
     */
    controlTokenFile?: string
    /**
     * Where the files of the UI are kept: its accounts, its certificates and the audit log
     */
    storage?: string
    /**
     * Where the sockets of the UI are
     */
    run?: string
    /**
     * Whether the supervisor runs the cluster: only where K3NEST_CLUSTER is 1, which the image sets. Elsewhere (the tests,
     * npm run dev) only the UI and the control channel are served, and the network of the machine is left alone
     */
    cluster?: boolean
    /**
     * The Kubernetes API to use where the supervisor does not run the cluster. Without it there is none
     */
    kube?: KubeLocation
    /**
     * The program helm, where it is not the one of the image
     */
    helm?: string
    /**
     * The repositories helm begins with where the supervisor does not run the cluster: none unless they are given
     */
    helmOffers?: readonly HelmRepository[]
    /**
     * Stand-ins for the components of the nodes where the supervisor does not run the cluster, for the tests: with them, the
     * actions on nodes and operations are there
     */
    nodes?: NonNullable<ApplicationOptions['components']>
}

/**
 * The options of the supervisor
 * @param options from the environment by default
 */
export function config(options: SupervisorOptions = {}): ApplicationOptions {
    const {
        cluster = process.env.K3NEST_CLUSTER === '1',
        port = Number(process.env.UI_PORT || uiPort(cluster, process.env)),
        controlPort = Number(process.env.CONTROL_PORT ?? 7070),
        controlTokenFile = process.env.CONTROL_TOKEN_FILE || (cluster ? `${RUN_DIRECTORY}/control.token` : path.join(tmpdir(), 'k3nest-control.token')),
        storage = process.env.STORAGE || (cluster ? '/storage' : path.join(tmpdir(), 'k3nest')),
        run = cluster ? RUN_DIRECTORY : storage,
        kube,
        helm,
        helmOffers,
        nodes
    } = options
    const withNodes: boolean = cluster || !!nodes
    //The programs of an AI come for the cluster
    const programs = cluster || kube ? mcpEntrypoint() : undefined
    return {
        id: 'k3nest',
        name: 'k3nest',
        //The Shutdown component handles the signals: the exit status tells whether every node stopped cleanly, and the
        //default handling always exits with 0
        shutdownSignals: false,
        components: {
            log: {level: 'info'},
            shutdown: {class: Shutdown},
            controlToken: {class: ControlToken, file: controlTokenFile},
            ...(cluster ? clusterComponents(process.env, {UI_PORT: port, CONTROL_PORT: controlPort}) : {
                ...(kube ? gatewayComponents(kube, {directory: path.join(storage, 'helm'), ...(helm ? {program: helm} : {}), ...(helmOffers ? {offers: helmOffers} : {})}) : {}),
                //Its settings only: without the cluster there is no router
                ...(nodes ? {tailnet: {class: Tailnet, directory: path.join(storage, 'tailnet')}} : {}),
                ...nodes
            }),
            ...webComponents({port: port, storage: storage, run: run, cluster: cluster, netPrefix: process.env.NET_PREFIX || '10.89.0'}, process.env),
            entrypoint: buildEntrypoints({
                controllers: [HealthController, withNodes ? ClusterController : StatusController, ...(withNodes ? [NodeController, OperationController, TailnetController, ...programs ? [NodeToolController] : []] : []), ...(cluster ? [ReleaseController, LanController, VolumeController] : []), ...(cluster || kube ? [HelmController, CredentialController, UsageController, TokenController, KubeToolController, ClusterToolController] : []), ...webControllers],
                httpActionGroups: REQUIREMENTS,
                //The UI and its API. Nothing in it listens by itself: see Front
                http: uiEntrypoint(programs?.handler),
                ...programs ? {mcp: programs} : {},
                //The control channel, for the k3nest command inside the container
                service: httpServiceEntrypoint({host: '127.0.0.1', port: controlPort, middlewares: [ControlGuard]})
            })
        },
        //Shutdown first: it handles the signals from then on, during the rest of the launch too. Long work does not
        //belong here: the reconciler does it once the application has launched. The network before anything listens: it refuses
        //to run on the network of the host. What the browsers can reach has to be there before the entrypoint
        bootstrap: [
            'shutdown',
            ...(cluster ? ['network'] : []),
            'controlToken',
            ...(cluster ? ['seedServer', 'imageCache'] : []),
            //helm offers its repositories once it is there: before anybody opens a page of it
            ...(cluster || kube ? ['gateway', 'helm', 'usageHistory'] : []),
            ...(cluster ? ['nodeTopics', 'nodeTerminals'] : []),
            'entrypoint',
            ...(cluster ? ['reconciler'] : [])
        ]
    }
}
