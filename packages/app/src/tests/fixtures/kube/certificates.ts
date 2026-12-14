import {execFileSync} from 'node:child_process'
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import path from 'node:path'

/**
 * What the stand-in of Kubernetes and its administrator show each other, as PEM
 */
export interface TestCertificates {
    authority: string
    certificate: string
    key: string
    administrator: string
    administratorKey: string
}

/**
 * Make an authority for the tests and its certificates. They are made each time, so that no key is in the repository: not even
 * one that opens nothing
 */
export function makeCertificates(): TestCertificates {
    const directory: string = mkdtempSync(path.join(tmpdir(), 'k3n-tls-'))
    const file = (name: string): string => path.join(directory, name)
    const read = (name: string): string => readFileSync(file(name), 'utf8')
    const openssl = (...args: string[]): void => {
        execFileSync('openssl', args, {stdio: 'pipe'})
    }
    const sign = (name: string, subject: string, extensions: string): void => {
        writeFileSync(file(`${name}.ext`), `basicConstraints = critical,CA:FALSE\nkeyUsage = critical,digitalSignature\n${extensions}\n`)
        openssl('ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', file(`${name}.key`))
        openssl('req', '-new', '-sha256', '-key', file(`${name}.key`), '-subj', subject, '-out', file(`${name}.csr`))
        openssl('x509', '-req', '-sha256', '-days', '2', '-in', file(`${name}.csr`), '-CA', file('authority.pem'), '-CAkey', file('authority.key'), '-set_serial', `0x${Date.now().toString(16)}${name.length}`,
            '-extfile', file(`${name}.ext`), '-out', file(`${name}.pem`))
    }
    try {
        openssl('ecparam', '-name', 'prime256v1', '-genkey', '-noout', '-out', file('authority.key'))
        openssl('req', '-x509', '-new', '-sha256', '-days', '2', '-key', file('authority.key'), '-subj', '/CN=k3nest test authority', '-out', file('authority.pem'))
        sign('server', '/CN=k3s', 'extendedKeyUsage = serverAuth\nsubjectAltName = DNS:localhost,IP:127.0.0.1')
        sign('administrator', '/O=system:masters/CN=system:admin', 'extendedKeyUsage = clientAuth')
        return {authority: read('authority.pem'), certificate: read('server.pem'), key: read('server.key'), administrator: read('administrator.pem'), administratorKey: read('administrator.key')}
    } finally {
        rmSync(directory, {recursive: true, force: true})
    }
}
