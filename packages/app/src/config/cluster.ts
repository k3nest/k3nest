import type {ApplicationOptions} from 'lakutata'
import {OFFERED} from '../lib/helm.js'
import {CACHE_PORT, CACHE_SIZE, CACHED_REGISTRIES, REGISTRY_NAME, upstreamOf} from '../lib/imageCache.js'
import {ApiAccess} from '../components/ApiAccess.js'
import {BaseImages} from '../components/BaseImages.js'
import {ClusterNodes} from '../components/ClusterNodes.js'
import {ClusterSpec} from '../components/ClusterSpec.js'
import {Dnsmasq} from '../components/Dnsmasq.js'
import {Host} from '../components/Host.js'
import {HostCapacity} from '../components/HostCapacity.js'
import {K3sReleases} from '../components/K3sReleases.js'
import {Kubeconfig} from '../components/Kubeconfig.js'
import {LanAddresses} from '../components/LanAddresses.js'
import {Machines} from '../components/Machines.js'
import {Network} from '../components/Network.js'
import {NodeAccess} from '../components/NodeAccess.js'
import {NodeLifecycle} from '../components/NodeLifecycle.js'
import {NodeRegistry} from '../components/NodeRegistry.js'
import {NodeViews} from '../components/NodeViews.js'
import {Operations} from '../components/Operations.js'
import {Provisioner} from '../components/Provisioner.js'
import {Reconciler} from '../components/Reconciler.js'
import {Secrets} from '../components/Secrets.js'
import {Seeds} from '../components/Seeds.js'
import {ImageCache} from '../components/ImageCache.js'
import {SeedServer} from '../components/SeedServer.js'
import {ExternalMachines} from '../components/ExternalMachines.js'
import {HeadscaleHost} from '../components/HeadscaleHost.js'
import {Tailnet} from '../components/Tailnet.js'
import {Structure} from '../components/Structure.js'
import {ClusterRecovery} from '../components/ClusterRecovery.js'
import {OutsideConnection} from '../components/OutsideConnection.js'
import {TailnetRouter} from '../components/TailnetRouter.js'
import {VolumeMoves} from '../components/VolumeMoves.js'
import {BRIDGE, RUN_DIRECTORY} from '../lib/constants.js'
import {NodeTerminals} from '../web/NodeTerminals.js'
import {NodeTopics} from '../web/NodeTopics.js'
import {gatewayComponents} from './gateway.js'
import {list} from './web.js'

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
        guestArch: env.GUEST_ARCH,
        nodeCpus: number(env.NODE_CPUS),
        nodeMemory: number(env.NODE_MEM),
        nodeDisk: env.NODE_DISK,
        netPrefix: env.NET_PREFIX,
        netDomain: env.NET_DOMAIN,
        podRange: env.POD_CIDR,
        serviceRange: env.SERVICE_CIDR,
        vhost: env.VHOST,
        seedPort: number(env.SEED_PORT),
        cachePort: number(env.IMAGE_CACHE_PORT),
        cacheSize: number(env.IMAGE_CACHE_SIZE),
        cacheRegistries: env.IMAGE_CACHE_REGISTRIES?.split(',').map((name: string): string => name.trim()).join(','),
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
 * @param ownPorts the ports the supervisor listens on, by the option of each
 */
export function clusterComponents(env: Environment, ownPorts: { UI_PORT: number, CONTROL_PORT: number }): NonNullable<ApplicationOptions['components']> {
    const spec: Record<string, string | number> = clusterOptions(env)
    return {
        spec: {class: ClusterSpec, ...spec, given: Object.keys(spec)},
        host: {class: Host},
        baseImages: {class: BaseImages},
        secrets: {class: Secrets},
        network: {class: Network, ownPorts: ownPorts, uiPort: Number(env.UI_PUBLIC_PORT) || ownPorts.UI_PORT, uiHostnames: list(env.UI_HOSTNAMES)},
        registry: {class: NodeRegistry},
        lanAddresses: {class: LanAddresses},
        dnsmasq: {class: Dnsmasq},
        seeds: {class: Seeds},
        machines: {class: Machines},
        nodeAccess: {class: NodeAccess},
        kubernetes: {class: ApiAccess},
        clusterNodes: {class: ClusterNodes},
        capacity: {class: HostCapacity},
        k3sReleases: {class: K3sReleases},
        provisioner: {class: Provisioner},
        operations: {class: Operations},
        lifecycle: {class: NodeLifecycle},
        nodeViews: {class: NodeViews},
        kubeconfig: {class: Kubeconfig},
        //The network of the external nodes: the settings, and the container as the router of the virtual machines in it
        tailnet: {class: Tailnet, directory: `${spec.storage ?? '/storage'}/cluster/tailnet`},
        tailnetRouter: {class: TailnetRouter},
        externalMachines: {class: ExternalMachines},
        headscaleHost: {class: HeadscaleHost},
        structure: {class: Structure},
        recovery: {class: ClusterRecovery},
        volumeMoves: {class: VolumeMoves},
        outsideConnection: {class: OutsideConnection},
        //Not an adapter of the entrypoint: every HTTP adapter serves all the HTTP actions, so the bridge would serve the
        //API of the UI to the guests and their pods
        seedServer: {
            class: SeedServer,
            interfaceName: BRIDGE,
            port: spec.seedPort ?? 8000,
            root: `${RUN_DIRECTORY}/seed`,
            logFile: `${spec.storage ?? '/storage'}/logs/seed-http.log`
        },
        //Its own listener on the bridge, as the seeds have: the nodes and their pods reach it
        imageCache: {
            class: ImageCache,
            interfaceName: BRIDGE,
            port: Number(spec.cachePort ?? CACHE_PORT),
            root: `${spec.storage ?? '/storage'}/cache/images`,
            logFile: `${spec.storage ?? '/storage'}/logs/image-cache.log`,
            limit: Number(spec.cacheSize ?? CACHE_SIZE) * 1024 ** 3,
            registries: String(spec.cacheRegistries ?? CACHED_REGISTRIES.join(',')).split(',').filter((name: string): boolean => REGISTRY_NAME.test(name)).map((name: string) => ({name: name, url: upstreamOf(name)}))
        },
        reconciler: {class: Reconciler},
        nodeTopics: {class: NodeTopics},
        nodeTerminals: {class: NodeTerminals},
        //The address of node 1. The one in the kubeconfig is for programs outside of the container
        ...gatewayComponents({address: `${spec.netPrefix ?? '10.89.0'}.11`, kubeconfig: `${spec.storage ?? '/storage'}/cluster/kubeconfig`}, {directory: `${spec.storage ?? '/storage'}/helm`, offers: OFFERED}, Number(env.API_PUBLIC_PORT) || Number(env.API_PORT) || 6443)
    }
}
