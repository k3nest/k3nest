import {after, before, describe, it} from 'node:test'
import assert from 'node:assert'
import {Application} from 'lakutata'
import {config} from '../config/Config.js'

const PORT: number = Number(process.env.TEST_PORT ?? 18083)

const CONTROL_PORT: number = Number(process.env.TEST_CONTROL_PORT ?? 18070)

describe('k3nest', (): void => {

    let app: Application

    before(async (): Promise<void> => {
        //The pages of the build of next
        process.env.NODE_ENV = 'production'
        app = await new Promise<Application>((resolve: (app: Application) => void, reject: (error: Error) => void): void => {
            Application
                .run(config({port: PORT, controlPort: CONTROL_PORT, cluster: false}))
                .onLaunched((launched: Application): void => resolve(launched))
                .onFatalException((error: Error): void => reject(error))
        })
    })

    after(async (): Promise<void> => {
        await app?.dispose()
    })

    it('answers the health check', async (): Promise<void> => {
        const response: Response = await fetch(`http://127.0.0.1:${PORT}/health`)
        assert.strictEqual(response.status, 200)
        assert.deepStrictEqual(await response.json(), {errno: null, errMsg: null, data: {status: 'ok'}})
    })

    it('renders the pages of the UI', async (): Promise<void> => {
        const response: Response = await fetch(`http://127.0.0.1:${PORT}/`)
        assert.strictEqual(response.status, 200)
        assert.match(await response.text(), /<h1>k3nest<\/h1>/)
    })

    it('answers its status on the control channel', async (): Promise<void> => {
        const response: Response = await fetch(`http://127.0.0.1:${CONTROL_PORT}/`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({cmd: 'status'})
        })
        const {success, payload} = await response.json() as { success: boolean, payload: Record<string, unknown> }
        assert.strictEqual(success, true)
        assert.match(String(payload.version), /^\d+\.\d+\.\d+/)
        assert.strictEqual(payload.mode, 'production')
    })

    it('keeps the control channel and the UI apart', async (): Promise<void> => {
        //The UI answers a POST outside of its actions with a page, never with the envelope of the control channel
        const response: Response = await fetch(`http://127.0.0.1:${PORT}/`, {
            method: 'POST',
            headers: {'Content-Type': 'application/json'},
            body: JSON.stringify({cmd: 'status'})
        })
        assert.doesNotMatch(await response.text(), /"success":true/)
        assert.strictEqual((await fetch(`http://127.0.0.1:${CONTROL_PORT}/health`)).status, 404)
    })
})
