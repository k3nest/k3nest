//Compresses the built pages once, next to the files: the supervisor serves them and never compresses anything itself, as
//anybody who finds its port can ask for them as often as they like
import {readdirSync, readFileSync, writeFileSync} from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {brotliCompressSync, constants, gzipSync} from 'node:zlib'

const directory = fileURLToPath(new URL('../out', import.meta.url))

//Below this it is not worth a second file
const SMALLEST = 1024

const KINDS = new Set(['.html', '.js', '.css', '.txt', '.svg', '.json', '.map', '.webmanifest'])

let [files, before, after] = [0, 0, 0]
for (const entry of readdirSync(directory, {recursive: true, withFileTypes: true})) {
    if (!entry.isFile() || !KINDS.has(path.extname(entry.name))) continue
    const file = path.join(entry.parentPath, entry.name)
    const content = readFileSync(file)
    if (content.length < SMALLEST) continue
    const brotli = brotliCompressSync(content, {params: {[constants.BROTLI_PARAM_QUALITY]: 11, [constants.BROTLI_PARAM_SIZE_HINT]: content.length}})
    if (brotli.length >= content.length) continue
    writeFileSync(`${file}.br`, brotli)
    writeFileSync(`${file}.gz`, gzipSync(content, {level: 9}))
    files++
    before += content.length
    after += brotli.length
}
console.log(`Compressed ${files} files, ${Math.round(before / 1024)} KiB to ${Math.round(after / 1024)} KiB`)
