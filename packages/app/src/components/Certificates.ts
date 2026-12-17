import {Component, DTO, type ILogger} from 'lakutata'
import {Configurable, Inject} from 'lakutata/decorator/di'
import {X509Certificate} from 'node:crypto'
import {mkdir, readFile, rename} from 'node:fs/promises'
import path from 'node:path'
import {createSecureContext, type SecureContextOptions} from 'node:tls'
import {
    authorityNames,
    canonicalName,
    type CertifiedKey,
    createAuthority,
    createServerCertificate,
    isHostname,
    namesOf,
    pending,
    readCertifiedKey,
    remaining
} from '../lib/certificates.js'
import {writeDurably} from '../lib/durableFile.js'

const DAY: number = 24 * 3600000

/**
 * How long before its end the certificate of the UI is made again, and the CA, which has to outlive it
 */
const RENEW: { server: number, authority: number } = {server: 60 * DAY, authority: 900 * DAY}

/**
 * A CA that is good only later than this was made while the clock was ahead. It is of no use until then, and browsers accept
 * nothing from it
 */
const AHEAD: number = 3600000

/**
 * How often the person's own files are read again, and the certificate made here is looked at
 */
const WATCH: { files: number, self: number } = {files: 60000, self: 6 * 3600000}

/**
 * What the TLS of the UI uses. Either a certificate signed by a small CA, both made here with openssl, in a process of its
 * own; or the files of the person, read again when they change.
 *
 * Emits changed when there is a new certificate: addListener('changed', …)
 */
export class Certificates extends Component {
    @Inject('log')
    protected readonly log: ILogger

    /**
     * Where the CA and the certificate are kept
     */
    @Configurable(DTO.String().required())
    protected readonly directory: string

    /**
     * Without TLS by default (the user's decision): k3nest is mostly opened inside one's own network, where a certificate
     * nobody knows only teaches people to click warnings away
     */
    @Configurable(DTO.String().valid('self', 'files', 'off'))
    protected readonly mode: 'self' | 'files' | 'off' = 'off'

    /**
     * The names and the addresses people open the UI at
     */
    @Configurable(DTO.Array(DTO.String()))
    protected readonly hostnames: string[] = []

    @Configurable(DTO.String().allow('').optional())
    protected readonly certificateFile: string = ''

    @Configurable(DTO.String().allow('').optional())
    protected readonly keyFile: string = ''

    #context: SecureContextOptions | undefined

    #server: X509Certificate | undefined

    #authority: X509Certificate | undefined

    #failure: string | undefined

    /**
     * The files as they were read last
     */
    #read: string = ''

    #timer: NodeJS.Timeout | undefined

    #own: string | undefined

    protected async startup(): Promise<void> {
        if (this.mode === 'off') {
            //The name only stands in links then: a wrong one is no reason to stay closed
            for (const name of this.hostnames) if (!isHostname(name)) this.log.error('"%s" in UI_HOSTNAMES is neither a host name nor an address', name)
            return
        }
        await this.refresh()
        this.#timer = setInterval((): void => void this.refresh(), this.mode === 'files' ? WATCH.files : WATCH.self).unref()
    }

    protected async destroy(): Promise<void> {
        clearInterval(this.#timer)
    }

    /**
     * Whether the UI does TLS itself
     */
    public get enabled(): boolean {
        return this.mode !== 'off'
    }

    /**
     * What TLS needs; undefined while there is no certificate
     */
    public get context(): SecureContextOptions | undefined {
        return this.#context
    }

    /**
     * Why there is no certificate, or why the one in use could not be replaced
     */
    public get failure(): string | undefined {
        return this.#failure
    }

    /**
     * The certificate of the UI
     */
    public get server(): X509Certificate | undefined {
        return this.#server
    }

    /**
     * The CA, for people to install it on their devices; undefined with the person's own certificate
     */
    public get authority(): X509Certificate | undefined {
        return this.#authority
    }

    /**
     * The name to show in a link to the UI
     */
    public get hostname(): string {
        return this.hostnames.find(isHostname) ?? this.#own ?? 'localhost'
    }

    /**
     * Whether the person said at which name the UI is opened
     */
    public get named(): boolean {
        return this.hostnames.some(isHostname)
    }

    /**
     * Take the address of the container itself in the local network, where it has one: people open the UI at it
     * @param address
     */
    public async locate(address: string | undefined): Promise<void> {
        if (address === this.#own) return
        this.#own = address
        if (this.mode === 'self') await this.refresh()
    }

    /**
     * Read the certificate, or make a new one when it is time. The one in use goes on when that fails
     */
    public async refresh(): Promise<void> {
        try {
            if (this.mode === 'files') await this.readFiles()
            else await this.ensure()
            this.#failure = undefined
        } catch (error) {
            const reason: string = (error as Error).message
            //Once, not every time it is looked at
            if (reason !== this.#failure) this.log.error('The certificate of the UI: %s', reason)
            this.#failure = reason
        }
    }

    protected async readFiles(): Promise<void> {
        if (!this.certificateFile || !this.keyFile) throw new Error('UI_TLS=files needs UI_TLS_CERT_FILE and UI_TLS_KEY_FILE')
        const [certificate, key] = await Promise.all([readFile(this.certificateFile, 'utf8'), readFile(this.keyFile, 'utf8')])
        const read: string = `${key}\n${certificate}`
        if (read === this.#read) return this.warnOfEnd()
        const server: X509Certificate = readCertifiedKey(read).certificate
        this.use(server, {cert: certificate, key: key})
        this.#read = read
        this.log.info('The certificate of the UI: %s, until %s', namesOf(server).join(', '), server.validTo)
        this.warnOfEnd()
    }

    /**
     * Nobody but the person can renew their own certificate
     */
    protected warnOfEnd(): void {
        if (pending(this.#server!)) throw new Error(`${this.certificateFile} is good only from ${this.#server!.validFrom}. Is the clock of this machine right?`)
        const left: number = remaining(this.#server!)
        if (left < 14 * DAY) throw new Error(left < 0 ? `${this.certificateFile} ended on ${this.#server!.validTo}` : `${this.certificateFile} ends on ${this.#server!.validTo}`)
    }

    /**
     * Have a CA and a certificate that are good for the names and for a while
     */
    protected async ensure(): Promise<void> {
        await mkdir(this.directory, {recursive: true, mode: 0o700})
        const names: string[] = ['localhost', '127.0.0.1', ...this.#own ? [this.#own] : [], ...this.hostnames]
            .map(canonicalName)
            .filter((name: string, index: number, all: string[]): boolean => all.indexOf(name) === index)
        for (const name of names) if (!isHostname(name)) throw new Error(`"${name}" in UI_HOSTNAMES is neither a host name nor an address`)
        const authority: CertifiedKey = await this.ensureAuthority(names)
        this.#authority = authority.certificate
        const file: string = path.join(this.directory, 'server.pem')
        //Nobody has to do anything about a new one, so a damaged one is replaced
        let server: CertifiedKey | undefined = await this.read(file).catch((error: Error): undefined => {
            this.log.warn('%s: a new one is made', error.message)
            return undefined
        })
        const good: boolean = !!server
            && server.certificate.verify(authority.certificate.publicKey)
            && remaining(server.certificate) > RENEW.server
            && !pending(server.certificate)
            && namesOf(server.certificate).join() === [...names].sort().join()
        if (!good) {
            server = await createServerCertificate(authority, names, this.directory)
            await writeDurably(file, server.pem)
            this.log.info('New certificate of the UI for %s, SHA-256 %s', names.join(', '), server.certificate.fingerprint256)
        }
        if (server!.certificate.fingerprint256 !== this.#server?.fingerprint256) this.use(server!.certificate, {cert: server!.certificate.toString(), key: server!.pem})
    }

    /**
     * The CA. A new one means that people have to install it again: it is made only where there is none, where it would end
     * before the certificates it signs, or where it is not good for a new name
     * @param names
     */
    protected async ensureAuthority(names: string[]): Promise<CertifiedKey> {
        const file: string = path.join(this.directory, 'ca.pem')
        //A damaged one is an error: to throw it away is not decided here
        const existing: CertifiedKey | undefined = await this.read(file).catch((error: Error): never => {
            throw new Error(`${error.message}. Remove it to have a new CA made, which people then have to install again`)
        })
        const needed: string[] = authorityNames(names)
        if (existing) {
            const permitted: string[] = (/^# names: (.*)$/m.exec(existing.pem)?.[1] ?? '').split(' ')
            const missing: string[] = needed.filter((name: string): boolean => !permitted.includes(name))
            const ahead: boolean = pending(existing.certificate) > AHEAD
            if (!missing.length && !ahead && remaining(existing.certificate) > RENEW.authority) return existing
            await rename(file, `${file}.old`)
            this.log.warn('The CA of the UI %s. A new one is made: devices that trust the old one have to install /ca.crt again', missing.length ? `is not good for ${missing.join(', ')}` : ahead ? `is good only from ${existing.certificate.validFrom}` : 'ends soon')
        }
        const authority: CertifiedKey = await createAuthority(names, this.directory)
        await writeDurably(file, `# names: ${needed.join(' ')}\n${authority.pem}`)
        this.log.info('New CA of the UI, SHA-256 %s', authority.certificate.fingerprint256)
        return authority
    }

    protected async read(file: string): Promise<CertifiedKey | undefined> {
        const text: string | undefined = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException): undefined => {
            if (error.code === 'ENOENT') return undefined
            throw error
        })
        if (text === undefined) return undefined
        try {
            return readCertifiedKey(text)
        } catch (error) {
            throw new Error(`${file} is damaged: ${(error as Error).message}`)
        }
    }

    /**
     * Take a certificate into use, once TLS accepts it
     * @param server
     * @param context
     */
    protected use(server: X509Certificate, context: SecureContextOptions): void {
        createSecureContext(context)
        this.#server = server
        this.#context = {...context, minVersion: 'TLSv1.2'}
        this.emit('changed')
    }
}
