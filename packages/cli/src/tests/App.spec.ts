import {after, before, describe, it} from 'node:test'
import assert from 'node:assert'
import {execFile, type ExecFileException} from 'node:child_process'
import {createServer, type Server} from 'node:http'
import type {AddressInfo} from 'node:net'
import {fileURLToPath} from 'node:url'

const TOOL: string = fileURLToPath(new URL('../App.js', import.meta.url))

type Outcome = { code: number, stdout: string, stderr: string }

/**
 * Run the command
 * @param port the port of the control channel
 * @param args
 */
function k3nest(port: number, ...args: string[]): Promise<Outcome> {
    return new Promise((resolve: (outcome: Outcome) => void): void => {
        execFile(process.execPath, [TOOL, ...args], {env: {...process.env, CONTROL_PORT: String(port)}}, (error: ExecFileException | null, stdout: string, stderr: string): void => resolve({
            code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
            stdout: stdout,
            stderr: stderr
        }))
    })
}

describe('k3nest command', (): void => {
    //Stands in for the supervisor
    const messages: unknown[] = []
    const supervisor: Server = createServer((request, response): void => {
        let body: string = ''
        request.setEncoding('utf8').on('data', (data: string): void => void (body += data)).on('end', (): void => {
            messages.push(JSON.parse(body))
            response.setHeader('Content-Type', 'application/json')
            response.end(JSON.stringify({success: true, error: null, payload: {version: '1.2.3', mode: 'production', uptime: 5}}))
        })
    })
    let port: number

    before(async (): Promise<void> => {
        await new Promise<void>((resolve: () => void): unknown => supervisor.listen(0, '127.0.0.1', resolve))
        port = (supervisor.address() as AddressInfo).port
    })

    after((): unknown => supervisor.close())

    it('prints the status of the supervisor', async (): Promise<void> => {
        const {code, stdout, stderr} = await k3nest(port, 'status')
        assert.strictEqual(code, 0, stderr)
        assert.deepStrictEqual(JSON.parse(stdout), {version: '1.2.3', mode: 'production', uptime: 5})
        assert.deepStrictEqual(messages, [{cmd: 'status'}])
    })

    it('asks for a node to be rebuilt', async (): Promise<void> => {
        messages.length = 0
        assert.strictEqual((await k3nest(port, 'rebuild', 'node2')).code, 0)
        assert.strictEqual((await k3nest(port, 'rebuild', 'node2', '--force')).code, 0)
        assert.notStrictEqual((await k3nest(port, 'rebuild')).code, 0)
        assert.deepStrictEqual(messages, [{cmd: 'rebuild', node: 'node2', force: false}, {cmd: 'rebuild', node: 'node2', force: true}])
    })

    it('fails when the supervisor does not answer', async (): Promise<void> => {
        //A port nothing listens on
        const {code, stdout, stderr} = await k3nest(1, 'status')
        assert.strictEqual(code, 1)
        assert.strictEqual(stdout, '')
        assert.match(stderr, /error/i)
    })
})
