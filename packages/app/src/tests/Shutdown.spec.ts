import {describe, it} from 'node:test'
import assert from 'node:assert'
import {spawn} from 'node:child_process'
import {fileURLToPath} from 'node:url'

const FIXTURE: string = fileURLToPath(new URL('./fixtures/ShutdownApp.js', import.meta.url))

type Outcome = { code: number | null, signal: NodeJS.Signals | null, output: string }

/**
 * Start the fixture, send it signals once it is ready, and wait until it ends
 * @param env
 * @param signals
 */
function stopped(env: Record<string, string>, signals: NodeJS.Signals[] = ['SIGTERM']): Promise<Outcome> {
    return new Promise((resolve: (outcome: Outcome) => void): void => {
        const child = spawn(process.execPath, [FIXTURE], {env: {...process.env, ...env}, stdio: ['ignore', 'pipe', 'inherit']})
        let output: string = ''
        let sent: boolean = false
        child.stdout.on('data', (data: Buffer): void => {
            output += data.toString()
            if (sent || !output.includes('READY')) return
            sent = true
            signals.forEach((signal: NodeJS.Signals, index: number): unknown => setTimeout((): unknown => child.kill(signal), index * 100))
        })
        child.on('close', (code: number | null, signal: NodeJS.Signals | null): void => resolve({code: code, signal: signal, output: output}))
    })
}

describe('Shutdown', {timeout: 60000}, (): void => {

    it('runs the stop tasks and exits with 0 when they stop cleanly', async (): Promise<void> => {
        const {code, signal, output} = await stopped({})
        assert.deepStrictEqual([code, signal], [0, null])
        assert.match(output, /TASK DONE[\s\S]*DONE/)
    })

    it('exits with 1 when a task does not stop cleanly', async (): Promise<void> => {
        assert.strictEqual((await stopped({TASK: 'unclean'})).code, 1)
    })

    it('exits with 1 when a task fails', async (): Promise<void> => {
        assert.strictEqual((await stopped({TASK: 'throw'})).code, 1)
    })

    it('exits with 1 when a failure was reported before the stop', async (): Promise<void> => {
        assert.strictEqual((await stopped({FAILED: '1'})).code, 1)
    })

    it('stops cleanly during the launch', async (): Promise<void> => {
        const {code, signal, output} = await stopped({LAUNCH_DELAY: '5000'})
        assert.deepStrictEqual([code, signal], [0, null])
        assert.match(output, /TASK DONE/)
        assert.doesNotMatch(output, /LAUNCHED/)
    })

    it('ignores the signals that follow the first one', async (): Promise<void> => {
        const {code, signal, output} = await stopped({}, ['SIGTERM', 'SIGTERM', 'SIGINT'])
        assert.deepStrictEqual([code, signal], [0, null])
        assert.strictEqual(output.match(/TASK DONE/g)?.length, 1)
    })
})
