import {after, afterEach, before, describe, it} from 'node:test'
import assert from 'node:assert'
import {X509Certificate} from 'node:crypto'
import {existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs'
import type {AddressInfo} from 'node:net'
import {connect, createServer, type Server} from 'node:tls'
import {type CertifiedKey, createAuthority, createServerCertificate, isHostname, namesOf, remaining} from '../lib/certificates.js'
import {SupervisorProcess} from './fixtures/SupervisorProcess.js'
import {newStorage} from './fixtures/UI.js'

const DAY: number = 24 * 3600000

/**
 * The certificate a server shows to a client that trusts one CA only, or why the client refuses it
 * @param port
 * @param host the name the client asks for
 * @param authority
 */
function shown(port: number, host: string, authority: X509Certificate): Promise<X509Certificate | string> {
    return new Promise((resolve): void => {
        const socket = connect({port: port, host: '127.0.0.1', ca: authority.toString(), servername: host}, (): void => {
            const certificate: X509Certificate = socket.getPeerX509Certificate()!
            socket.destroy()
            resolve(certificate)
        }).on('error', (error: NodeJS.ErrnoException): void => resolve(error.code ?? error.message))
    })
}

describe('Certificates', {timeout: 60000}, (): void => {

    let directory: string

    before((): void => void (directory = newStorage()))

    after((): void => rmSync(directory, {recursive: true, force: true}))

    describe('the small CA', (): void => {

        let authority: CertifiedKey

        before(async (): Promise<void> => void (authority = await createAuthority(['localhost', '127.0.0.1', 'nas.lan', '203.0.113.7'], directory)))

        const accepted = async (name: string): Promise<true | string> => {
            const {pem, certificate} = await createServerCertificate(authority, [name], directory)
            const server: Server = createServer({key: pem, cert: certificate.toString()}, (socket): void => void socket.on('error', (): void => undefined).end())
            await new Promise<void>((resolve): unknown => server.listen(0, '127.0.0.1', resolve))
            //The name is checked apart from the chain: an address is not sent as a server name
            const outcome: X509Certificate | string = await new Promise((resolve): void => {
                const socket = connect({port: (server.address() as AddressInfo).port, host: '127.0.0.1', ca: authority.certificate.toString(), checkServerIdentity: (): undefined => undefined}, (): void => {
                    resolve(socket.getPeerX509Certificate()!)
                    socket.destroy()
                }).on('error', (error: Error): void => resolve(error.message))
            })
            server.close()
            return typeof outcome === 'string' ? outcome : true
        }

        it('is good for our names and the private networks', async (): Promise<void> => {
            for (const name of ['nas.lan', 'localhost', '127.0.0.1', '192.168.1.20', '10.1.2.3', '172.20.0.1', '100.100.1.2', '203.0.113.7', 'fd00::1']) assert.strictEqual(await accepted(name), true, name)
        })

        it('is good for nothing else, whoever has its key', async (): Promise<void> => {
            for (const name of ['bank.example', 'lan', 'notnas.lan', '8.8.8.8', '172.32.0.1', '2001:db8::1']) assert.strictEqual(await accepted(name), 'permitted subtree violation', name)
        })

        it('signs no other CA, and only for as long as a phone accepts', async (): Promise<void> => {
            const {certificate} = authority
            assert.strictEqual(certificate.ca, true)
            assert.deepStrictEqual(certificate.keyUsage, ['1.3.6.1.5.5.7.3.1'], 'for web servers only')
            assert.ok(certificate.checkIssued(certificate))
            const server: CertifiedKey = await createServerCertificate(authority, ['localhost', 'nas.lan', '192.168.1.20'], directory)
            assert.strictEqual(server.certificate.ca, false)
            assert.ok(server.certificate.verify(certificate.publicKey))
            assert.deepStrictEqual(server.certificate.keyUsage, ['1.3.6.1.5.5.7.3.1'])
            assert.deepStrictEqual(namesOf(server.certificate), ['192.168.1.20', 'localhost', 'nas.lan'])
            assert.ok(remaining(server.certificate) <= 825 * DAY && remaining(server.certificate) > 800 * DAY)
            assert.ok(remaining(certificate) > 3000 * DAY)
        })

        it('leaves no key behind', (): void => assert.deepStrictEqual(readdirSync(directory), []))

        it('knows what a name is', (): void => {
            for (const name of ['nas', 'nas.lan', 'k3nest-1.home.arpa', '192.168.1.1', 'fd00::1']) assert.ok(isHostname(name), name)
            for (const name of ['', 'nas lan', 'nas.lan:8443', '-nas', 'nas..lan', '1.2.3', 'nas\nCN = x', '*.lan', 'https://nas.lan', 'x'.repeat(64)]) assert.ok(!isHostname(name), name)
        })
    })

    describe('of the UI', (): void => {

        let ui: SupervisorProcess

        afterEach(async (): Promise<void> => ui.stop())

        const authority = (): X509Certificate => new X509Certificate(readFileSync(`${ui.storage}/ui/tls/ca.pem`))

        const restart = async (hostnames: string): Promise<void> => {
            await ui.stop(true)
            ui = await SupervisorProcess.start({storage: ui.storage, env: {UI_HOSTNAMES: hostnames}})
        }

        it('are kept, and follow the names', async (): Promise<void> => {
            ui = await SupervisorProcess.start({env: {UI_HOSTNAMES: 'nas.lan'}})
            const [first, ca] = [await shown(ui.port, 'nas.lan', authority()), authority()]
            assert.ok(typeof first !== 'string', String(first))
            assert.deepStrictEqual(namesOf(first), ['127.0.0.1', 'localhost', 'nas.lan'])
            for (const file of ['ca.pem', 'server.pem']) assert.strictEqual(statSync(`${ui.storage}/ui/tls/${file}`).mode & 0o777, 0o600)
            const served: string = (await ui.browser().send('/ca.crt')).text
            assert.strictEqual(new X509Certificate(served).fingerprint256, ca.fingerprint256)
            assert.doesNotMatch(served, /PRIVATE/)
            assert.match((await ui.control({cmd: 'admin.link'})).payload.url, /^https:\/\/nas\.lan:/)

            await restart('nas.lan')
            assert.strictEqual((await shown(ui.port, 'nas.lan', ca) as X509Certificate).fingerprint256, first.fingerprint256)

            //Any private address is in the CA already: devices that trust it go on
            await restart('nas.lan 192.168.1.20')
            const second: X509Certificate | string = await shown(ui.port, 'nas.lan', ca)
            assert.ok(typeof second !== 'string', String(second))
            assert.deepStrictEqual(namesOf(second), ['127.0.0.1', '192.168.1.20', 'localhost', 'nas.lan'])

            await restart('nas.lan,k3nest.home')
            assert.notStrictEqual(authority().fingerprint256, ca.fingerprint256)
            assert.ok(existsSync(`${ui.storage}/ui/tls/ca.pem.old`))
            assert.match(ui.output, /not good for k3nest\.home.*install \/ca\.crt again/)
            assert.ok(typeof await shown(ui.port, 'k3nest.home', authority()) !== 'string')
        })

        it('are made again before they end, while the UI runs', async (): Promise<void> => {
            ui = await SupervisorProcess.start()
            const file: string = `${ui.storage}/ui/tls/server.pem`
            const ending: CertifiedKey = await createServerCertificate({certificate: authority(), pem: readFileSync(`${ui.storage}/ui/tls/ca.pem`, 'utf8')}, ['localhost', '127.0.0.1'], `${ui.storage}/run`, 30)
            writeFileSync(file, ending.pem)
            await ui.call('certificates', 'refresh')
            const renewed: X509Certificate | string = await shown(ui.port, 'localhost', authority())
            assert.ok(typeof renewed !== 'string')
            assert.ok(remaining(renewed) > 800 * DAY)
            assert.strictEqual(new X509Certificate(readFileSync(file)).fingerprint256, renewed.fingerprint256)
            writeFileSync(file, 'damaged')
            await ui.call('certificates', 'refresh')
            assert.ok(typeof await shown(ui.port, 'localhost', authority()) !== 'string')
            //The address of the container in the local network is one of the names, under the CA that people have installed
            const trusted: string = authority().fingerprint256
            await ui.call('certificates', 'locate', '192.168.1.48')
            assert.match(new X509Certificate(readFileSync(file)).subjectAltName!, /192\.168\.1\.48/)
            assert.strictEqual(authority().fingerprint256, trusted)
        })

        it('are made again when they are good only later', async (): Promise<void> => {
            ui = await SupervisorProcess.start()
            const first: X509Certificate = authority()
            await ui.stop(true)
            //A minute is the difference of two clocks, not a wrong one
            ui = await SupervisorProcess.start({storage: ui.storage, clock: -60000})
            assert.strictEqual(authority().fingerprint256, first.fingerprint256)
            assert.match(ui.output, /New certificate of the UI/)
            await ui.stop(true)
            //Made while the clock was ten days ahead
            ui = await SupervisorProcess.start({storage: ui.storage, clock: -10 * DAY})
            assert.match(ui.output, /The CA of the UI is good only from .* A new one is made/)
            assert.ok(existsSync(`${ui.storage}/ui/tls/ca.pem.old`))
        })

        it('do not replace a damaged CA that devices may trust', async (): Promise<void> => {
            ui = await SupervisorProcess.start()
            await ui.stop(true)
            writeFileSync(`${ui.storage}/ui/tls/ca.pem`, 'damaged')
            ui = await SupervisorProcess.start({storage: ui.storage})
            assert.strictEqual(await ui.call('front', 'listening'), false)
            assert.match(ui.output, /ca\.pem is damaged.*Remove it/)
            assert.strictEqual(readFileSync(`${ui.storage}/ui/tls/ca.pem`, 'utf8'), 'damaged')
        })

        it('can be the person\'s own, read again when they change', async (): Promise<void> => {
            const storage: string = newStorage()
            mkdirSync(`${storage}/own`)
            const [certificateFile, keyFile] = [`${storage}/own/cert.pem`, `${storage}/own/key.pem`]
            const own: CertifiedKey = await createAuthority(['nas.lan'], storage)
            const put = async (days: number): Promise<CertifiedKey> => {
                const made: CertifiedKey = await createServerCertificate(own, ['nas.lan'], storage, days)
                writeFileSync(certificateFile, made.certificate.toString())
                writeFileSync(keyFile, made.pem.slice(0, made.pem.indexOf('-----BEGIN CERT')))
                return made
            }
            ui = await SupervisorProcess.start({storage: storage, env: {UI_TLS: 'files', UI_TLS_CERT_FILE: certificateFile, UI_TLS_KEY_FILE: keyFile}})
            assert.strictEqual(await ui.call('front', 'listening'), false)
            assert.match(ui.output, /stays closed until it has a certificate/)
            const first: CertifiedKey = await put(100)
            await ui.call('certificates', 'refresh')
            while (!ui.port) ui.port = await ui.call('front', 'port') ?? 0
            const now = async (): Promise<string> => (await shown(ui.port, 'nas.lan', own.certificate) as X509Certificate).fingerprint256
            assert.strictEqual(await now(), first.certificate.fingerprint256)
            assert.strictEqual((await ui.browser().send('/ca.crt')).status, 404)
            assert.ok(!existsSync(`${storage}/ui/tls`))
            const second: CertifiedKey = await put(10)
            await ui.call('certificates', 'refresh')
            assert.strictEqual(await now(), second.certificate.fingerprint256)
            assert.match(String(await ui.call('certificates', 'failure')), /ends on/)
            //Only one of the two has been replaced yet
            writeFileSync(keyFile, first.pem.slice(0, first.pem.indexOf('-----BEGIN CERT')))
            await ui.call('certificates', 'refresh')
            assert.strictEqual(await now(), second.certificate.fingerprint256)
            assert.match(String(await ui.call('certificates', 'failure')), /does not belong/)
        })
    })
})
