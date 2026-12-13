import {readFileSync} from 'node:fs'

/**
 * The version of k3nest, the one every package of the workspace has
 */
export const VERSION: string = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')).version
