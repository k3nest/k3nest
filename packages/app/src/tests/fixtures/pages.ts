import {type ChildProcess, spawn, spawnSync} from 'node:child_process'
import {createRequire} from 'node:module'
import {fileURLToPath} from 'node:url'

/**
 * The port people open while working on the UI
 */
export const PORT: number = Number(process.env.PORT ?? 8080)

/**
 * BUILT=1: serve the pages as they were built, as the product does. Otherwise the development server of Next.js shows each
 * change at once
 */
export const BUILT: boolean = process.env.BUILT === '1'

/**
 * Where the API is: behind the development server, which passes it on
 */
export const API_PORT: number = BUILT ? PORT : PORT + 2

const packageOf = (name: string): string => fileURLToPath(new URL(`../../../../${name}`, import.meta.url))

/**
 * Start the development server of the pages, and compile the shared package again when it changes: the pages take it as it
 * was compiled. They end with this process
 */
export function startPages(): void {
    if (BUILT) return
    const require = createRequire(packageOf('ui/package.json'))
    const start = (module: string, args: string[], cwd: string): ChildProcess => spawn(process.execPath, [require.resolve(module), ...args], {cwd: cwd, stdio: 'inherit', env: {...process.env, NODE_ENV: 'development', API_PORT: String(API_PORT), PORT: String(PORT)}})
    spawnSync(process.execPath, ['scripts/licences.mjs'], {cwd: packageOf('ui'), stdio: 'inherit'})
    const children: ChildProcess[] = [
        start('typescript/bin/tsc', ['--watch', '--preserveWatchOutput'], packageOf('shared')),
        start('next/dist/bin/next', ['dev', '--hostname', '127.0.0.1', '--port', String(PORT)], packageOf('ui'))
    ]
    process.on('exit', (): void => children.forEach((child: ChildProcess): unknown => child.kill()))
    children[1].on('exit', (code: number | null): never => process.exit(code ?? 1))
}
