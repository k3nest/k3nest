import type {Request, RequestHandler, Response} from 'express'
import {createHash} from 'node:crypto'
import type {Dirent} from 'node:fs'
import {readdir, readFile} from 'node:fs/promises'
import path from 'node:path'
import {Readable} from 'node:stream'
import {pipeline} from 'node:stream/promises'
import {fileURLToPath} from 'node:url'

/**
 * Where the build of the ui package is
 */
export const UI_DIRECTORY: string = fileURLToPath(new URL('../../../ui/out', import.meta.url))

/**
 * The encodings the build of the ui package makes of each file, and how their names end
 */
const ENCODINGS: readonly [encoding: string, ending: string][] = [['br', '.br'], ['gzip', '.gz']]

/**
 * The pages of the UI
 */
export interface StaticPages {
    handler: RequestHandler
    /**
     * The name of the build: an open page that belongs to another one has to be loaded again
     */
    build: string
}

interface StaticFile {
    readonly type: string
    readonly headers: Record<string, string>
    readonly content: Buffer
    /**
     * Its compressed forms, the smallest first
     */
    readonly encoded: ReadonlyMap<string, Buffer>
}

/**
 * The pieces a file is given out in, in bytes: what a connection holds whose answer is not read
 */
const PIECE: number = 64 * 1024

function* pieces(content: Buffer): Generator<Buffer> {
    for (let begin: number = 0; begin < content.length; begin += PIECE) yield content.subarray(begin, begin + PIECE)
}

/**
 * What a page may do: run its own scripts and nothing injected into it, and talk to k3nest only. Styles are not limited, as
 * components write them while they run
 * @param html
 */
export function contentSecurityPolicy(html: string): string {
    const hashes: Set<string> = new Set()
    for (const [, attributes, script] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
        if (!/\ssrc\s*=/i.test(attributes) && script) hashes.add(`'sha256-${createHash('sha256').update(script).digest('base64')}'`)
    }
    return [
        'default-src \'none\'',
        ['script-src \'self\'', ...hashes].join(' '),
        'style-src \'self\' \'unsafe-inline\'',
        'img-src \'self\' data:',
        'font-src \'self\'',
        'connect-src \'self\'',
        'manifest-src \'self\'',
        'worker-src \'self\'',
        'base-uri \'none\'',
        'form-action \'self\'',
        'frame-ancestors \'none\''
    ].join('; ')
}

/**
 * Read the pages of the UI and serve them. They are made when the package is built and hold no data: the browser asks for it.
 * Nothing is rendered here, nor compressed, as anybody can ask for these files as often as they like, and this process owns
 * the virtual machines. What is served is what was there at the start, from memory, a few megabytes: no name that comes from
 * outside is looked for on the disk, and the few threads for files stay free for the supervisor
 * @param directory
 */
export async function staticPages(directory: string = UI_DIRECTORY): Promise<StaticPages> {
    const files: Map<string, StaticFile> = new Map()
    const build: ReturnType<typeof createHash> = createHash('sha256')
    const names: Set<string> = new Set((await readdir(directory, {recursive: true, withFileTypes: true}))
        .filter((entry: Dirent): boolean => entry.isFile())
        .map((entry: Dirent): string => path.relative(directory, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
        .sort())
    let pages: number = 0
    for (const name of names) {
        //A compressed form of another file, not a file of its own
        if (ENCODINGS.some(([, ending]: readonly [string, string]): boolean => name.endsWith(ending) && names.has(name.slice(0, -ending.length)))) continue
        const content: Buffer = await readFile(path.join(directory, name))
        const encoded: Map<string, Buffer> = new Map()
        for (const [encoding, ending] of ENCODINGS) if (names.has(name + ending)) encoded.set(encoding, await readFile(path.join(directory, name + ending)))
        const headers: Record<string, string> = {
            //The files of a build have its hash in their names. The pages point to them: after an upgrade, an old page
            //would ask for files that are gone, with the hashes of scripts it does not have
            'Cache-Control': name.startsWith('_next/static/') ? 'public, max-age=31536000, immutable' : 'no-store',
            ...(encoded.size ? {Vary: 'Accept-Encoding'} : {})
        }
        if (name.endsWith('.html')) {
            const html: string = content.toString('utf8')
            headers['Content-Security-Policy'] = contentSecurityPolicy(html)
            build.update(html)
            pages++
        }
        const file: StaticFile = {type: path.posix.extname(name), headers: headers, content: content, encoded: encoded}
        files.set(`/${name}`, file)
        if (path.posix.basename(name) === 'index.html') files.set(`/${name.slice(0, -'index.html'.length)}`, file)
    }
    if (!pages) throw new Error(`${directory} has no pages`)

    const send = (file: StaticFile, request: Request, response: Response): void => {
        //The smallest the browser takes, whatever it names first
        const [encoding, content] = [...file.encoded].find(([name]: [string, Buffer]): boolean => !!request.acceptsEncodings(name)) ?? [undefined, file.content]
        response.set(file.headers).type(file.type)
        if (encoding) response.set('Content-Encoding', encoding)
        response.set('Content-Length', String(content.length))
        if (request.method === 'HEAD') return void response.end()
        //One piece after the other, as fast as they are read. Whoever leaves before the end is no error
        pipeline(Readable.from(pieces(content)), response).catch((): void => undefined)
    }
    const handler: RequestHandler = (request: Request, response: Response): void => {
        const file: StaticFile | undefined = request.method === 'GET' || request.method === 'HEAD' ? files.get(request.path) : undefined
        if (file) return send(file, request, response)
        //A page is asked for without its last slash, as somebody types it. Only a name that exists ever gets into the answer
        if (files.has(`${request.path}/`)) return void response.set('Cache-Control', 'no-store').redirect(308, `${request.path}/${request.url.slice(request.path.length)}`)
        const missing: StaticFile | undefined = files.get('/404.html')
        response.status(404)
        if (missing) return send(missing, request, response)
        response.set('Cache-Control', 'no-store').type('text').send('Not found')
    }
    return {handler: handler, build: build.digest('hex').slice(0, 12)}
}
