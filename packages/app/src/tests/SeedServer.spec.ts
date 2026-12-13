import {after, before, describe, it} from 'node:test'
import assert from 'node:assert'
import {Container} from 'lakutata'
import {Logger} from 'lakutata/com/logger'
import {mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {request} from 'node:http'
import {tmpdir} from 'node:os'
import path from 'node:path'
import {SeedServer} from '../components/SeedServer.js'

const PORT: number = Number(process.env.TEST_SEED_PORT ?? 18084)

const SEED: string = '#cloud-config\nhostname: node1\n'

/**
 * Send a request with its path unchanged: fetch() would normalize the ".."
 * @param method
 * @param target
 */
function send(method: string, target: string): Promise<{ status: number, type?: string, length?: string, body: string }> {
    return new Promise((resolve, reject): void => {
        const call = request({host: '127.0.0.1', port: PORT, method: method, path: target}, (response): void => {
            let body: string = ''
            response.setEncoding('utf8').on('data', (data: string): void => void (body += data)).on('end', (): void => resolve({
                status: response.statusCode!,
                type: response.headers['content-type'],
                length: response.headers['content-length'],
                body: body
            }))
        })
        call.on('error', reject).end()
    })
}

describe('SeedServer', (): void => {
    const directory: string = mkdtempSync(path.join(tmpdir(), 'k3nest-seed-'))
    const container: Container = new Container()

    before(async (): Promise<void> => {
        mkdirSync(path.join(directory, 'seed', 'node1'), {recursive: true})
        writeFileSync(path.join(directory, 'seed', 'node1', 'user-data'), SEED)
        writeFileSync(path.join(directory, 'secret'), 'secret')
        await container.registerNamed('log', Logger, {level: 'error'})
        await container.set(SeedServer, {
            //Not strict: macOS cannot refuse the connections of the other interfaces
            interfaceName: process.platform === 'linux' ? 'lo' : 'lo0',
            port: PORT,
            root: path.join(directory, 'seed'),
            logFile: path.join(directory, 'logs', 'seed-http.log'),
            strict: false
        })
    })

    after(async (): Promise<void> => {
        await container.destroy()
        rmSync(directory, {recursive: true})
    })

    it('serves the files of a node as they are', async (): Promise<void> => {
        assert.deepStrictEqual(await send('GET', '/node1/user-data'), {status: 200, type: 'text/plain', length: String(SEED.length), body: SEED})
        assert.strictEqual((await send('GET', '/node1/user-data?x=1')).body, SEED)
    })

    it('answers HEAD without the content', async (): Promise<void> => {
        assert.deepStrictEqual(await send('HEAD', '/node1/user-data'), {status: 200, type: 'text/plain', length: String(SEED.length), body: ''})
    })

    it('answers the missing files with an empty 404', async (): Promise<void> => {
        for (const target of ['/node1/network-config', '/node9/user-data', '/node1/', '/node1', '/']) {
            const {status, body} = await send('GET', target)
            assert.deepStrictEqual([status, body], [404, ''], target)
        }
    })

    it('reads nothing outside of the seeds', async (): Promise<void> => {
        for (const target of ['/../secret', '/node1/../../secret', '/node1/%2e%2e/secret', '//secret', '/node1/user-data/../user-data']) {
            assert.strictEqual((await send('GET', target)).status, 404, target)
        }
    })

    it('writes the requests to its log', async (): Promise<void> => {
        await send('GET', '/node1/user-data')
        assert.match(readFileSync(path.join(directory, 'logs', 'seed-http.log'), 'utf8'), /^127\.0\.0\.1 GET \/node1\/user-data 200$/m)
    })

    it('refuses the other methods', async (): Promise<void> => {
        for (const method of ['POST', 'PUT', 'DELETE']) assert.strictEqual((await send(method, '/node1/user-data')).status, 405)
    })
})
