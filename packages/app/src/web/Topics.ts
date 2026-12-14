import {Component} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import type {ClusterTopic, LiveTopic} from 'shared/live'
import type {PersonalApi} from '../components/ClusterApi.js'

/**
 * Where a topic of the live channel comes from. Both methods are called for each browser that opens it: they must be cheap,
 * and the state must be in memory
 */
export interface TopicSource<All = unknown, Change = unknown> {
    /**
     * Everything, as it is now
     */
    all(): All

    /**
     * Be told of each change, until the function that is returned is called
     * @param listener called with what changed, or without anything when everything has to be sent again
     */
    subscribe(listener: (change?: Change) => void): () => void
}

/**
 * What k3nest itself tells the browsers about. Who knows about something provides it while the application starts:
 * topics.provide('nodes', {...})
 */
export class Topics extends Component {
    @Inject('clusterApi')
    protected readonly api: PersonalApi

    readonly #sources: Map<LiveTopic, TopicSource> = new Map()

    protected async init(): Promise<void> {
        this.provide('cluster', {
            all: (): ClusterTopic => ({api: this.api.state, ...(this.api.pendingRights.length ? {rights: this.api.pendingRights} : {})}),
            subscribe: (listener: () => void): () => void => {
                //Without what comes with the event
                const changed = (): void => listener()
                this.api.on('state', changed)
                this.api.on('rights', changed)
                return (): void => {
                    this.api.off('state', changed)
                    this.api.off('rights', changed)
                }
            }
        })
    }

    /**
     * Provide a topic, instead of the one that was there
     * @param topic
     * @param source
     */
    public provide<All, Change>(topic: LiveTopic, source: TopicSource<All, Change>): void {
        this.#sources.set(topic, source as TopicSource)
    }

    public get(topic: string): TopicSource | undefined {
        return this.#sources.get(topic as LiveTopic)
    }
}
