import {Application, type Module} from 'lakutata'
import {setTimeout as sleep} from 'node:timers/promises'
import {Shutdown} from '../../components/Shutdown.js'

/**
 * An application with the Shutdown component alone, started by Shutdown.spec.ts in a process of its own. It prints READY
 * when it can be stopped. LAUNCH_DELAY: how long its launch lasts after the Shutdown component is created; TASK: what the
 * stop task does (clean, unclean, throw); FAILED=1: a failure is reported before the stop
 */
const print = (text: string): void => void process.stdout.write(`${text}\n`)

Application
    .run({
        id: 'shutdown.test',
        name: 'Shutdown test',
        shutdownSignals: false,
        components: {
            log: {level: 'error'},
            shutdown: {class: Shutdown}
        },
        bootstrap: ['shutdown', async (app: Module): Promise<void> => {
            const shutdown: Shutdown = await app.getObject<Shutdown>('shutdown')
            shutdown.register('task', async (): Promise<boolean> => {
                await sleep(300)
                print('TASK DONE')
                if (process.env.TASK === 'throw') throw new Error('broken')
                return process.env.TASK !== 'unclean'
            })
            if (process.env.FAILED) shutdown.reportFailure('node2 exited on its own')
            //Keeps the process busy, as the servers of the supervisor do
            setInterval((): void => undefined, 1000)
            const delay: number = Number(process.env.LAUNCH_DELAY ?? 0)
            if (delay) {
                print('READY')
                await sleep(delay)
            }
        }]
    })
    .onLaunched((): void => print(process.env.LAUNCH_DELAY ? 'LAUNCHED' : 'READY'))
    .onDone((): void => print('DONE'))
