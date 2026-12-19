//Collects the licences of everything k3nest is made of, from what is really installed: what the supervisor and the k3nest
//command load, and what is built into the pages. Nothing here is written by hand but the names of what does not come from npm
import {createHash} from 'node:crypto'
import {cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import path from 'node:path'
import {fileURLToPath} from 'node:url'

const root = fileURLToPath(new URL('../../..', import.meta.url))
const target = fileURLToPath(new URL('../public/licence-texts', import.meta.url))

const lock = JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8')).packages

/**
 * What people know, at the top. The framework k3nest is built on comes first
 */
const MAIN = ['lakutata', '@lakutata/ldap-engine', '@lakutata/mcp', '@lakutata/netif', 'express', 'ssh2', 'ws', 'commander', 'next', 'react', 'react-aria-components', '@codemirror/view', 'lucide-react', 'yaml']

/**
 * Programs in the image, as Debian names their licences in /usr/share/doc/<package>/copyright (the Dockerfile puts those of
 * the programs that are not from Debian there), and what the first start downloads
 */
const SYSTEM = [
    {name: 'Node.js', licence: 'MIT'}, {name: 'QEMU', licence: 'GPL-2.0'}, {name: 'EDK II (qemu-efi-aarch64)', licence: 'BSD-2-Clause-Patent'}, {name: 'dnsmasq', licence: 'GPL-2.0 / GPL-3.0'}, {name: 'iptables', licence: 'GPL-2.0'}, {name: 'nftables', licence: 'GPL-2.0'},
    {name: 'iproute2', licence: 'GPL-2.0'}, {name: 'iputils', licence: 'BSD-3-Clause / GPL-2.0+'}, {name: 'OpenSSH', licence: 'BSD'}, {name: 'OpenSSL', licence: 'Apache-2.0'}, {name: 'curl', licence: 'curl'}, {name: 'tini', licence: 'MIT'},
    {name: 'ca-certificates', licence: 'MPL-2.0 / GPL-2.0+'}, {name: 'Helm', licence: 'Apache-2.0'}, {name: 'Tailscale', licence: 'BSD-3-Clause'}, {name: 'headscale', licence: 'BSD-3-Clause'}, {name: 'k3s', licence: 'Apache-2.0', downloaded: true}, {name: 'Ubuntu Cloud Image', licence: '', downloaded: true}
]

/**
 * Where Node.js would find a package, as the lock file has it
 */
function find(from, name) {
    for (let at = from; ; at = at.slice(0, Math.max(0, at.lastIndexOf('node_modules/') - 1))) {
        const key = `${at ? `${at}/` : ''}node_modules/${name}`
        if (lock[key]) return lock[key].link ? lock[key].resolved : key
        if (!at.includes('node_modules/')) return at ? find('', name) : undefined
    }
}

const bundled = new Set()

function follow(key) {
    if (!key || bundled.has(key) || key.includes('/@types/')) return
    bundled.add(key)
    for (const name of Object.keys({...lock[key].dependencies, ...lock[key].peerDependencies})) follow(find(key, name))
}

//The packages of the pages are devDependencies, as nothing of them runs in the supervisor. Next.js is a tool for the most part:
//of what it needs itself nothing reaches the pages
for (const name of Object.keys(lock['packages/ui'].devDependencies)) {
    if (name.startsWith('@types/') || name === 'shared') continue
    if (name === 'next') bundled.add('node_modules/next')
    else follow(find('packages/ui', name))
}
const shipped = Object.keys(lock).filter((key) => key.includes('node_modules/') && !lock[key].dev && !lock[key].link)
const keys = [...new Set([...shipped, ...bundled])].filter((key) => existsSync(path.join(root, key, 'package.json')))

rmSync(target, {recursive: true, force: true})
mkdirSync(target, {recursive: true})

const packages = keys.map((key) => {
    const directory = path.join(root, key)
    const {name, version, license, licenses} = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'))
    const named = license?.type ?? license ?? licenses?.map(({type}) => type).join(' / ')
    const texts = readdirSync(directory).filter((file) => /^(licen[sc]e|copying|notice|third.?party)/i.test(file) && !/\.(js|ts|json)$/i.test(file)).sort().map((file) => readFileSync(path.join(directory, file), 'utf8').trim())
    const licence = named ?? (/\bMIT\b|Permission is hereby granted, free of charge/.test(texts[0] ?? '') ? 'MIT' : /Apache License/.test(texts[0] ?? '') ? 'Apache-2.0' : '')
    //Without a file of its own there is only what it says of itself
    const text = texts.length ? texts.join(`\n\n${'-'.repeat(80)}\n\n`) : `${name} ${version}\n\nLicence named in its package.json: ${licence}`
    const file = `${name.replace(/^@/, '').replace(/\W+/g, '-')}-${createHash('sha256').update(text).digest('hex').slice(0, 6)}.txt`
    writeFileSync(path.join(target, file), `${text}\n`)
    return {name, version, licence, file}
})
cpSync(fileURLToPath(new URL('../app/fonts/OFL.txt', import.meta.url)), path.join(target, 'jetbrains-mono.txt'))
packages.push({name: 'JetBrains Mono', version: '', licence: 'OFL-1.1', file: 'jetbrains-mono.txt'})

const unique = [...new Map(packages.map((one) => [`${one.name}@${one.version}`, one])).values()].sort((one, other) => one.name.localeCompare(other.name, 'en') || other.version.localeCompare(one.version, 'en', {numeric: true}))
const missing = MAIN.filter((name) => !unique.some((one) => one.name === name))
if (missing.length) throw new Error(`Not installed: ${missing.join(', ')}`)
writeFileSync(path.join(target, 'index.json'), JSON.stringify({main: [...MAIN, 'JetBrains Mono'], packages: unique, system: SYSTEM}))
console.log(`Licences of ${unique.length} packages`)
