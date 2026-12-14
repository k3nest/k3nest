import {Component} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import type {KubePipe} from './KubePipe.js'
import {KUBE_ROUTE, type KubeProxy} from './KubeProxy.js'
import type {LiveChannel} from './LiveChannel.js'
import type {RawRoute, Target, TargetHandler} from './types.js'

/**
 * What lets persons in: it checks the session, the origin and the permission of each request before it hands it on
 */
export interface RawRoutes {
    mount(prefix: string, route: RawRoute): void
}

/**
 * What gives out the tickets for what a browser cannot send the key of its session with
 */
export interface TicketTypes {
    accept<T extends Target>(type: string, handler: TargetHandler<T>): void
}

/**
 * Puts the way to Kubernetes behind the door of the UI. Nothing of it is reachable before: it has to be created before the
 * entrypoint listens
 */
export class Gateway extends Component {
    @Inject('guard')
    protected readonly guard: RawRoutes

    @Inject('tickets')
    protected readonly tickets: TicketTypes

    @Inject('kubeProxy')
    protected readonly proxy: KubeProxy

    @Inject('kubePipe')
    protected readonly pipe: KubePipe

    @Inject('liveChannel')
    protected readonly live: LiveChannel

    protected async init(): Promise<void> {
        this.guard.mount(KUBE_ROUTE, this.proxy)
        this.tickets.accept('kube', this.pipe)
        this.tickets.accept('live', this.live)
    }
}
