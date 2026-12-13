import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {type InterfaceListener, listenOn} from '@lakutata/netif'
import {appendFile, mkdir, readFile, writeFile} from 'node:fs/promises'
import {createServer, type IncomingMessage, type ServerResponse} from 'node:http'
import path from 'node:path'

/**
 * The paths served, /<node>/<file>: without dots, so nothing outside of the root can be read
 */
const SEED_PATH: RegExp = /^\/[a-z0-9-]+\/[a-z-]+$/

/**
 * Serves the cloud-init seeds of the nodes, as plain files, on the bridge only. They carry the cluster token: in strict
 * mode it does not listen unless the system refuses the connections coming through the other interfaces
 */
export class SeedServer extends Component {
    @Inject('log')
    protected readonly log: ILogger

    /**
     * The interface listened on; it may appear later
     */
    @Configurable(DTO.String().required())
    protected readonly interfaceName: string

    @Configurable(DTO.Number().port().required())
    protected readonly port: number

    /**
     * The directory of the seeds, with a directory for each node
     */
    @Configurable(DTO.String().required())
    protected readonly root: string

    /**
     * The file the requests are written to, emptied at each start
     */
    @Configurable(DTO.String().required())
    protected readonly logFile: string

    @Configurable(DTO.Boolean())
    protected readonly strict: boolean = true

    #listener: InterfaceListener | undefined

    protected async startup(): Promise<void> {
        await mkdir(path.dirname(this.logFile), {recursive: true})
        await writeFile(this.logFile, '')
        const server = createServer((request: IncomingMessage, response: ServerResponse): void => {
            void this.serve(request, response)
        })
        this.#listener = await listenOn(this.interfaceName, server, {port: this.port, family: 'IPv4', strict: this.strict})
        this.#listener.on('error', (error: Error): void => this.log.error('Seed server: %s', error.message))
        this.#listener.on('listening', (): void => this.logListening())
        if (this.addresses.length) this.logListening()
        else this.log.info('Seed server waiting for the interface %s', this.interfaceName)
    }

    protected async destroy(): Promise<void> {
        await this.#listener?.close()
    }

    /**
     * The addresses listened on: none until the interface has one
     */
    public get addresses(): string[] {
        return (this.#listener?.addresses ?? []).map((address): string => address.address)
    }

    protected logListening(): void {
        this.log.info('Seed server listening on %s port %d (%s)', this.interfaceName, this.port, this.addresses.join(', '))
    }

    protected async serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
        const pathname: string = (request.url ?? '/').split('?')[0]
        let status: number = 200
        let content: Buffer = Buffer.alloc(0)
        if (request.method !== 'GET' && request.method !== 'HEAD') status = 405
        else if (!SEED_PATH.test(pathname)) status = 404
        else {
            try {
                content = await readFile(path.join(this.root, pathname))
            } catch {
                //cloud-init asks for optional files too: what is missing has to be a real 404
                status = 404
            }
        }
        response.writeHead(status, {'Content-Type': 'text/plain', 'Content-Length': content.length, Connection: 'close'})
        response.end(request.method === 'HEAD' ? undefined : content)
        const line: string = `${request.socket.remoteAddress ?? '?'} ${request.method} ${pathname} ${status}`
        this.log.info('[seed-http] %s', line)
        await appendFile(this.logFile, `${line}\n`).catch((error: Error): void => this.log.warn('Seed server log: %s', error.message))
    }
}
