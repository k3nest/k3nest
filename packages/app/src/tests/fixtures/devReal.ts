import {type IncomingHttpHeaders, type IncomingMessage, type RequestOptions, createServer, request as httpRequest} from 'node:http'
import {request as httpsRequest} from 'node:https'
import type {Duplex} from 'node:stream'
import {API_PORT, PORT, startPages} from './pages.js'

/**
 * npm run dev: the pages as they are being worked on, with hot reload, in front of a k3nest that really runs. Everything that is
 * done there is real. CLUSTER: where it is, http://localhost by default
 *
 * A k3nest takes orders only from pages it has served itself, and that stays so: this stands between, and speaks for the pages
 * of this machine only
 */
const CLUSTER: URL = new URL(process.env.CLUSTER ?? 'http://localhost')

const OWN: ReadonlySet<string> = new Set([`http://localhost:${PORT}`, `http://127.0.0.1:${PORT}`])

const secure: boolean = CLUSTER.protocol === 'https:'

/**
 * What k3nest calls its cookie there: see cookieName()
 */
const THEIR_COOKIE: string = `${secure ? '__Host-' : ''}k3nest${CLUSTER.port ? `-${CLUSTER.port}` : ''}`

/**
 * What it is called here. Browsers give a cookie to every port of a host: under its own name, signing in here would sign out
 * whoever has the pages of the k3nest itself open
 */
const OUR_COOKIE: string = `k3nest-dev-${PORT}`

function headersFor({cookie, origin, ...headers}: IncomingHttpHeaders): IncomingHttpHeaders {
    const session: string | undefined = (cookie ?? '').split(';').map((part: string): string => part.trim()).find((part: string): boolean => part.startsWith(`${OUR_COOKIE}=`))?.slice(OUR_COOKIE.length + 1)
    return {
        //What the development server adds about itself is not for k3nest
        ...Object.fromEntries(Object.entries(headers).filter(([name]): boolean => !name.startsWith('x-forwarded-'))),
        host: CLUSTER.host,
        //Another page stays another page, and is refused there
        ...(origin === undefined ? {} : {origin: OWN.has(origin) ? CLUSTER.origin : origin}),
        ...(session ? {cookie: `${THEIR_COOKIE}=${session}`} : {})
    }
}

function headersFrom({'set-cookie': cookies, ...headers}: IncomingHttpHeaders): IncomingHttpHeaders {
    return {...headers, ...(cookies ? {'set-cookie': cookies.map((cookie: string): string => cookie.replace(`${THEIR_COOKIE}=`, `${OUR_COOKIE}=`).replace('; Secure', ''))} : {})}
}

const pass = (request: IncomingMessage): ReturnType<typeof httpRequest> => {
    const options: RequestOptions = {hostname: CLUSTER.hostname, port: CLUSTER.port || (secure ? 443 : 80), method: request.method, path: request.url, headers: headersFor(request.headers)}
    return (secure ? httpsRequest : httpRequest)(options)
}

const server = createServer((request, response): void => {
    const passed = pass(request)
    passed.on('response', (answer: IncomingMessage): void => {
        response.writeHead(answer.statusCode!, headersFrom(answer.headers))
        answer.pipe(response)
        answer.on('error', (): unknown => response.destroy())
    })
    //The page says that k3nest does not answer, as it would without this
    passed.on('error', (): unknown => response.headersSent ? response.destroy() : response.writeHead(502).end())
    response.on('close', (): unknown => passed.destroy())
    request.pipe(passed)
})

server.on('upgrade', (request: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const passed = pass(request)
    const answerWith = ({statusCode, statusMessage, rawHeaders}: IncomingMessage): void => {
        const lines: string[] = rawHeaders.flatMap((name: string, i: number): string[] => i % 2 ? [] : [`${name}: ${rawHeaders[i + 1]}`])
        socket.write(`HTTP/1.1 ${statusCode} ${statusMessage}\r\n${lines.join('\r\n')}\r\n\r\n`)
    }
    passed.on('upgrade', (answer: IncomingMessage, other: Duplex, first: Buffer): void => {
        answerWith(answer)
        if (first.length) socket.write(first)
        if (head.length) other.write(head)
        for (const [one, another] of [[socket, other], [other, socket]]) one.on('error', (): unknown => another.destroy()).on('close', (): unknown => another.destroy())
        socket.pipe(other).pipe(socket)
    })
    passed.on('response', (answer: IncomingMessage): void => {
        answerWith(answer)
        answer.pipe(socket)
    })
    passed.on('error', (): unknown => socket.destroy())
    socket.on('error', (): unknown => passed.destroy())
    passed.end()
})

const say = (text: string): void => void process.stdout.write(`${text}\n`)

const version: string | undefined = await fetch(new URL('/health', CLUSTER), {signal: AbortSignal.timeout(5000)}).then((answer: Response): string | undefined => answer.headers.has('x-k3nest') ? 'k3nest' : undefined, (): undefined => undefined)
if (!version) {
    say(`No k3nest answers at ${CLUSTER.origin}. Start its container, name another one with CLUSTER=http://<address>, or use the sample cluster: npm run dev:sample`)
    process.exit(1)
}
server.listen(API_PORT, '127.0.0.1', (): void => {
    startPages()
    say(`The UI is on http://localhost:${PORT} and shows changes at once. Behind it is the k3nest at ${CLUSTER.origin}: what is done there is real`)
})
process.on('SIGINT', (): void => process.exit(0))
process.on('SIGTERM', (): void => process.exit(0))
