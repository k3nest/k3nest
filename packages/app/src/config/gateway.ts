import type {ApplicationOptions} from 'lakutata'
import type {HelmRepository} from 'shared/helm'
import {ClusterApi} from '../components/ClusterApi.js'
import {ClusterRoles} from '../components/ClusterRoles.js'
import {Credentials} from '../components/Credentials.js'
import {Helm} from '../components/Helm.js'
import {PersonalKube} from '../components/PersonalKube.js'
import {UsageHistory} from '../components/UsageHistory.js'
import {Gateway} from '../web/Gateway.js'
import {KubePipe} from '../web/KubePipe.js'
import {KubeProxy} from '../web/KubeProxy.js'
import {LiveChannel} from '../web/LiveChannel.js'
import {Topics} from '../web/Topics.js'

/**
 * Where the Kubernetes API is, and the kubeconfig of its administrator
 */
export interface KubeLocation {
    address: string
    port?: number
    kubeconfig: string
}

/**
 * Where Helm keeps its repositories and charts, and the program itself
 */
export interface HelmPlace {
    directory: string
    program?: string
    /**
     * The repositories a cluster begins with: OFFERED in the container, none in the tests unless they say so
     */
    offers?: readonly HelmRepository[]
}

/**
 * The components between the browsers and the Kubernetes API. clusterApi connects once it is created. gateway needs the
 * components guard, tickets and audit, and has to be created before the entrypoint: without it, no browser reaches Kubernetes
 * @param location
 * @param helm
 * @param publicPort at which the API server is reached from outside
 */
export function gatewayComponents(location: KubeLocation, helm: HelmPlace, publicPort: number = 6443): NonNullable<ApplicationOptions['components']> {
    return {
        clusterRoles: {class: ClusterRoles},
        clusterApi: {class: ClusterApi, ...location},
        credentials: {class: Credentials, publicPort: publicPort},
        topics: {class: Topics},
        kubeProxy: {class: KubeProxy},
        kubePipe: {class: KubePipe},
        liveChannel: {class: LiveChannel},
        personalKube: {class: PersonalKube},
        gateway: {class: Gateway},
        helm: {class: Helm, ...helm},
        usageHistory: {class: UsageHistory}
    }
}
