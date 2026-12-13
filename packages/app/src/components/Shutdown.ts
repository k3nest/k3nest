import {Application, Component, type ILogger} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'

/**
 * Stops something when the supervisor stops, and tells whether it stopped cleanly
 */
export type StopTask = () => Promise<boolean>

/**
 * Handles SIGTERM and SIGINT: runs the registered stop tasks in parallel, then exits. The exit status is 0 only when every
 * task stopped cleanly and no failure was reported before the stop
 */
export class Shutdown extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject(Application)
    protected readonly app: Application

    readonly #tasks: Map<string, StopTask> = new Map()

    readonly #failures: string[] = []

    #stopping: boolean = false

    //Ignored once the stop has begun, as a second signal must not interrupt the power-off of the guests
    readonly #onSignal = (signal: NodeJS.Signals): void => {
        if (this.#stopping) return
        void this.stop(signal)
    }

    protected async init(): Promise<void> {
        process.on('SIGTERM', this.#onSignal)
        process.on('SIGINT', this.#onSignal)
    }

    protected async destroy(): Promise<void> {
        process.off('SIGTERM', this.#onSignal)
        process.off('SIGINT', this.#onSignal)
    }

    /**
     * Whether a stop was requested: nothing new may be started from then on
     */
    public get stopping(): boolean {
        return this.#stopping
    }

    /**
     * Add something to stop
     * @param name shown in the log
     * @param task
     */
    public register(name: string, task: StopTask): void {
        this.#tasks.set(name, task)
    }

    /**
     * Report a failure that happened before the stop, such as a node that exited on its own: the exit status is not 0
     * @param reason
     */
    public reportFailure(reason: string): void {
        this.#failures.push(reason)
    }

    /**
     * Stop everything and exit
     * @param reason shown in the log
     */
    public async stop(reason: string): Promise<void> {
        if (this.#stopping) return
        this.#stopping = true
        this.log.info('Stop requested (%s)', reason)
        await Promise.all([...this.#tasks].map(async ([name, task]: [string, StopTask]): Promise<void> => {
            try {
                if (!await task()) this.reportFailure(`${name} did not stop cleanly`)
            } catch (error) {
                this.reportFailure(`${name} failed to stop: ${(error as Error).message}`)
            }
        }))
        for (const failure of this.#failures) this.log.error(failure)
        this.app.exit(this.#failures.length ? 1 : 0)
    }
}
