import {createPrivateKey, generateKeyPair, type KeyObject, randomBytes, X509Certificate} from 'node:crypto'
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {BlockList, isIP, isIPv4, isIPv6} from 'node:net'
import path from 'node:path'
import {promisify} from 'node:util'
import {run} from './process.js'

/**
 * A certificate with its private key
 */
export interface CertifiedKey {
    certificate: X509Certificate
    /**
     * Both in PEM, in one text: they cannot be mixed up by an interruption between two files
     */
    pem: string
}

/**
 * The days a certificate of the UI is good for. Apple accepts at most 825 from a CA people have installed
 */
export const SERVER_DAYS: number = 820

const AUTHORITY_DAYS: number = 3650

/**
 * The private networks: what any certificate of the CA may name. With those of the carriers (100.64.0.0/10), which overlay
 * networks such as Tailscale use too
 */
const PRIVATE_NETWORKS: readonly [address: string, prefix: number, mask: string][] = [
    ['10.0.0.0', 8, '255.0.0.0'],
    ['172.16.0.0', 12, '255.240.0.0'],
    ['192.168.0.0', 16, '255.255.0.0'],
    ['127.0.0.0', 8, '255.0.0.0'],
    ['100.64.0.0', 10, '255.192.0.0'],
    ['fc00::', 7, 'fe00::'],
    ['::1', 128, 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff']
]

const privateNetworks: BlockList = new BlockList()
for (const [address, prefix] of PRIVATE_NETWORKS) privateNetworks.addSubnet(address, prefix, isIPv4(address) ? 'ipv4' : 'ipv6')

/**
 * Whether a name can be in a certificate: an address, or a host name
 * @param name
 */
export function isHostname(name: string): boolean {
    return !!isIP(name) || (name.length <= 253 && /^(?!-)[a-z0-9-]{1,63}(?<!-)(\.(?!-)[a-z0-9-]{1,63}(?<!-))*$/i.test(name) && !/^[\d.]+$/.test(name))
}

/**
 * The one way to write a name: in lower case, an IPv6 address shortened
 * @param name
 */
export function canonicalName(name: string): string {
    return isIPv6(name) ? new URL(`http://[${name}]`).hostname.slice(1, -1) : name.toLowerCase()
}

/**
 * The names the CA has to be made for: addresses of private networks are in every one
 * @param names
 */
function outside(names: readonly string[]): string[] {
    return names.filter((name: string): boolean => !isIP(name) || !privateNetworks.check(name, isIPv4(name) ? 'ipv4' : 'ipv6'))
}

/**
 * The two parts of a PEM text
 * @param text
 */
export function readCertifiedKey(text: string): CertifiedKey {
    const certificate: X509Certificate = new X509Certificate(text)
    if (!certificate.checkPrivateKey(createPrivateKey(text))) throw new Error('the private key does not belong to the certificate')
    return {certificate: certificate, pem: text}
}

async function newKey(): Promise<string> {
    const {privateKey}: { privateKey: KeyObject } = await promisify(generateKeyPair)('ec', {namedCurve: 'P-256'})
    return privateKey.export({type: 'pkcs8', format: 'pem'}).toString()
}

/**
 * The lines of a section of openssl that lists names
 * @param names
 * @param prefix
 */
function listed(names: readonly string[], prefix: string = ''): string {
    return names.map((name: string, index: number): string => `${prefix}${isIP(name.split('/')[0]) ? 'IP' : 'DNS'}.${index} = ${name}`).join('\n')
}

/**
 * Work with openssl in a directory of its own, which goes away again. The keys are read from files in it: nothing secret is
 * among the arguments
 * @param directory where it is made
 * @param work
 */
async function withFiles<T>(directory: string, work: (file: (name: string) => string) => Promise<T>): Promise<T> {
    const temporary: string = await mkdtemp(path.join(directory, '.openssl-'))
    try {
        return await work((name: string): string => path.join(temporary, name))
    } finally {
        await rm(temporary, {recursive: true, force: true})
    }
}

/**
 * Make a small CA. People install it on their phones, and its key lies in the storage: so that whoever copies it cannot pose
 * as any site towards them, it is good for our names and the private networks only, for web servers only, and for no CA below
 * it
 * @param names the host names and addresses of the UI
 * @param directory for the temporary files
 */
export async function createAuthority(names: readonly string[], directory: string): Promise<CertifiedKey> {
    return withFiles(directory, async (file: (name: string) => string): Promise<CertifiedKey> => {
        const permitted: string[] = [
            ...outside(names).map((name: string): string => isIP(name) ? `${name}/${isIPv4(name) ? '255.255.255.255' : 'ffff:ffff:ffff:ffff:ffff:ffff:ffff:ffff'}` : name),
            ...PRIVATE_NETWORKS.map(([address, , mask]: readonly [string, number, string]): string => `${address}/${mask}`)
        ]
        const key: string = await newKey()
        await writeFile(file('key'), key, {mode: 0o600})
        await writeFile(file('config'), `[req]
prompt = no
string_mask = utf8only
distinguished_name = subject
x509_extensions = authority
[subject]
CN = k3nest ${names.find((name: string): boolean => name !== 'localhost' && name !== '127.0.0.1') ?? randomBytes(3).toString('hex')} (${new Date().toISOString().slice(0, 10)})
[authority]
basicConstraints = critical,CA:TRUE,pathlen:0
keyUsage = critical,keyCertSign,cRLSign
#For web servers only: not for mail, programs or signing in
extendedKeyUsage = serverAuth
subjectKeyIdentifier = hash
nameConstraints = critical,@permitted
[permitted]
${listed(permitted, 'permitted;')}
`)
        await run('openssl', ['req', '-x509', '-new', '-sha256', '-config', file('config'), '-key', file('key'), '-set_serial', `0x${serial()}`, '-days', String(AUTHORITY_DAYS), '-out', file('certificate')])
        return readCertifiedKey(`${key}${await readFile(file('certificate'), 'utf8')}`)
    })
}

/**
 * Make the certificate of the UI
 * @param authority
 * @param names
 * @param directory for the temporary files
 * @param days
 */
export async function createServerCertificate(authority: CertifiedKey, names: readonly string[], directory: string, days: number = SERVER_DAYS): Promise<CertifiedKey> {
    return withFiles(directory, async (file: (name: string) => string): Promise<CertifiedKey> => {
        const key: string = await newKey()
        await writeFile(file('authority'), authority.pem, {mode: 0o600})
        await writeFile(file('key'), key, {mode: 0o600})
        await writeFile(file('config'), `[req]
prompt = no
string_mask = utf8only
distinguished_name = subject
[subject]
CN = k3nest
[server]
basicConstraints = critical,CA:FALSE
keyUsage = critical,digitalSignature
extendedKeyUsage = serverAuth
subjectKeyIdentifier = hash
authorityKeyIdentifier = keyid
subjectAltName = @names
[names]
${listed(names)}
`)
        await run('openssl', ['req', '-new', '-sha256', '-config', file('config'), '-key', file('key'), '-out', file('request')])
        await run('openssl', ['x509', '-req', '-sha256', '-in', file('request'), '-CA', file('authority'), '-CAkey', file('authority'), '-set_serial', `0x${serial()}`,
            '-days', String(days), '-extfile', file('config'), '-extensions', 'server', '-out', file('certificate')])
        return readCertifiedKey(`${key}${await readFile(file('certificate'), 'utf8')}`)
    })
}

/**
 * The names the CA of a file was made for, beyond those any has: they are written next to it, as Node.js does not read the
 * limits of a certificate
 * @param names
 */
export function authorityNames(names: readonly string[]): string[] {
    return outside(names).map(canonicalName).sort()
}

/**
 * The names in a certificate
 * @param certificate
 */
export function namesOf(certificate: X509Certificate): string[] {
    return (certificate.subjectAltName ?? '').split(', ').filter(Boolean).map((name: string): string => canonicalName(name.replace(/^(DNS|IP Address):/, ''))).sort()
}

/**
 * The milliseconds until a certificate is no longer good
 * @param certificate
 */
export function remaining(certificate: X509Certificate): number {
    return Date.parse(certificate.validTo) - Date.now()
}

/**
 * The milliseconds until a certificate is good: more than 0 for one that was made while the clock was ahead
 * @param certificate
 */
export function pending(certificate: X509Certificate): number {
    return Math.max(0, Date.parse(certificate.validFrom) - Date.now())
}

/**
 * 16 random bytes whose first is neither 0 nor makes the number negative
 */
function serial(): string {
    const bytes: Buffer = randomBytes(16)
    bytes[0] = bytes[0] % 0x7f + 1
    return bytes.toString('hex')
}
