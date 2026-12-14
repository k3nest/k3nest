import {Component} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import type {NodeView, Operation} from 'shared'
import type {ClusterTopic} from 'shared/live'
import type {NodeViews} from '../components/NodeViews.js'
import type {Operations} from '../components/Operations.js'
import type {Reconciler} from '../components/Reconciler.js'
import type {Topics, TopicSource} from './Topics.js'

/**
 * Tells the browsers about the nodes and the operations, and what the supervisor is doing. It has to be created before the
 * entrypoint listens
 */
export class NodeTopics extends Component {
    @Inject('topics')
    protected readonly topics: Topics

    @Inject('nodeViews')
    protected readonly views: NodeViews

    @Inject('operations')
    protected readonly operations: Operations

    @Inject('reconciler')
    protected readonly reconciler: Pick<Reconciler, 'phase' | 'events'>

    protected async init(): Promise<void> {
        this.topics.provide<NodeView[], NodeView>('nodes', {
            all: (): NodeView[] => this.views.all,
            subscribe: (listener): () => void => {
                //All of them each time: there are few, and one that is gone is seen as well
                const changed = (): void => listener()
                this.views.events.on('changed', changed)
                return (): void => void this.views.events.off('changed', changed)
            }
        })
        this.topics.provide<Operation[], Operation>('operations', {
            all: (): Operation[] => this.operations.all,
            subscribe: (listener): () => void => {
                this.operations.events.on('changed', listener)
                return (): void => void this.operations.events.off('changed', listener)
            }
        })
        const cluster = this.topics.get('cluster') as TopicSource<ClusterTopic>
        this.topics.provide<ClusterTopic, never>('cluster', {
            all: (): ClusterTopic => ({...cluster.all(), phase: this.reconciler.phase}),
            subscribe: (listener): () => void => {
                const changed = (): void => listener()
                const stop: () => void = cluster.subscribe(changed)
                this.reconciler.events.on('phase', changed)
                return (): void => {
                    stop()
                    this.reconciler.events.off('phase', changed)
                }
            }
        })
    }
}
