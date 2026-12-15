import {createHash} from 'node:crypto'
import {type IncomingHttpHeaders, type IncomingMessage, request as httpRequest} from 'node:http'
import {request as httpsRequest, type RequestOptions} from 'node:https'
import type {Duplex} from 'node:stream'
import type {SignedIn} from 'shared/access'

export const PASSWORD: string = 'correct horse battery'

export interface Answer {
    status: number
    headers: IncomingHttpHeaders
    text: string
    /**
     * The body of an answer of the API
     */
    body: { errno: string | null, errMsg: string | null, params: Record<string, string | number>, data: any }
}

export interface Request {
    method?: string
    body?: unknown
    headers?: Record<string, string | undefined>
    /**
     * Where the page is from
     */
    origin?: string
    /**
     * The page is left, and the connection closed
     */
    signal?: AbortSignal
}

/**
 * As much of a browser as the door looks at: it keeps the cookie, and its page sends the key
 */
export class Browser {
    public cookie: string = ''

    public key: string = ''

    constructor(public readonly port: number, protected readonly secure: boolean = true, protected readonly host: string = `localhost:${port}`) {
    }

    public get origin(): string {
        return `${this.secure ? 'https' : 'http'}://${this.host}`
    }

    public async send(path: string, {method = 'GET', body, headers = {}, origin = this.origin, signal}: Request = {}): Promise<Answer> {
        const content: string | undefined = body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body)
        const answer: Answer = await new Promise((resolve: (answer: Answer) => void, reject: (error: Error) => void): void => {
            const request = (this.secure ? httpsRequest : httpRequest)(this.options(path, {
                method: method,
                ...(signal ? {signal: signal} : {}),
                headers: {
                    ...(method === 'GET' ? {} : {Origin: origin, 'Sec-Fetch-Site': origin === this.origin ? 'same-origin' : 'cross-site'}),
                    ...(content === undefined ? {} : {'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(content))}),
                    ...this.identity,
                    ...headers
                }
            }), (response: IncomingMessage): void => {
                let text: string = ''
                response.setEncoding('utf8').on('data', (data: string): void => void (text += data)).on('error', reject).on('end', (): void => {
                    const json: boolean = !!text && /json/.test(response.headers['content-type'] ?? '')
                    resolve({status: response.statusCode!, headers: response.headers, text: text, body: json ? JSON.parse(text) : {}})
                })
            })
            request.on('error', reject).end(content)
        })
        const [cookie] = answer.headers['set-cookie'] ?? []
        if (cookie) this.cookie = /Max-Age=0/.test(cookie) ? '' : cookie.split(';')[0]
        return answer
    }

    /**
     * Send the beginning of a body, and the rest when it is asked for
     * @param path
     * @param options
     * @param leave whether the browser leaves once the answer has begun
     * @returns sends the rest, and gives the answer
     */
    public async hold(path: string, {method = 'POST', body}: Request, leave: boolean = false): Promise<() => Promise<Pick<Answer, 'status' | 'headers' | 'text'>>> {
        const content: string = JSON.stringify(body)
        const request = (this.secure ? httpsRequest : httpRequest)(this.options(path, {
            method: method,
            headers: {Origin: this.origin, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(content)), ...this.identity}
        }))
        const answer: Promise<Pick<Answer, 'status' | 'headers' | 'text'>> = new Promise((resolve, reject): void => {
            request.on('error', reject).on('response', (response: IncomingMessage): void => {
                let text: string = ''
                const done = (): void => resolve({status: response.statusCode!, headers: response.headers, text: text})
                if (leave) return void response.on('error', (): void => undefined).once('data', (): void => {
                    request.destroy()
                    done()
                })
                response.setEncoding('utf8').on('data', (data: string): void => void (text += data)).on('error', reject).on('end', done)
            })
        })
        answer.catch((): void => undefined)
        await new Promise<void>((resolve: () => void): unknown => request.write(content.slice(0, 1), resolve))
        //The door has let it in by then
        await new Promise((resolve): unknown => setTimeout(resolve, 60))
        return (): Promise<Pick<Answer, 'status' | 'headers' | 'text'>> => {
            request.end(content.slice(1))
            return answer
        }
    }

    /**
     * Do something that signs in, and keep the key
     * @param path
     * @param body
     */
    public async enter(path: string, body: unknown): Promise<Answer> {
        const answer: Answer = await this.send(path, {method: 'POST', body: body})
        if (answer.status === 200 && answer.body.data.key) this.key = (answer.body.data as SignedIn).key
        return answer
    }

    /**
     * Open a WebSocket
     * @param path
     * @param headers
     * @returns its socket, or the status of the refusal
     */
    public upgrade(path: string, headers: Record<string, string | undefined> = {}): Promise<Duplex | number> {
        return new Promise((resolve: (outcome: Duplex | number) => void, reject: (error: Error) => void): void => {
            const request = (this.secure ? httpsRequest : httpRequest)(this.options(path, {
                method: 'GET',
                headers: {
                    Origin: this.origin, Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': Buffer.alloc(16).toString('base64'),
                    Cookie: this.cookie, ...headers
                }
            }))
            request.on('upgrade', (_response: IncomingMessage, socket: Duplex, head: Buffer): void => {
                //What came together with the answer, as it mostly does without TLS
                if (head.length) socket.unshift(head)
                resolve(socket.on('error', (): void => undefined))
            })
            request.on('response', (response: IncomingMessage): void => {
                response.resume()
                resolve(response.headers['x-k3nest'] === '1' ? response.statusCode! : -1)
            })
            request.on('error', reject).end()
        })
    }

    protected get identity(): Record<string, string> {
        return {...(this.cookie ? {Cookie: this.cookie} : {}), ...(this.key ? {'X-K3nest-Key': this.key} : {})}
    }

    protected options(path: string, options: RequestOptions): RequestOptions {
        const headers: Record<string, string> = Object.fromEntries(Object.entries({Host: this.host, ...options.headers}).filter((entry): entry is [string, string] => entry[1] !== undefined))
        return {host: '127.0.0.1', port: this.port, path: path, agent: false, rejectUnauthorized: false, servername: 'localhost', ...options, headers: headers}
    }
}

/**
 * The answer a WebSocket server gives to take over
 * @param key the Sec-WebSocket-Key of the request
 */
export function switchingProtocols(key: string): string {
    const accept: string = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64')
    return `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
}
