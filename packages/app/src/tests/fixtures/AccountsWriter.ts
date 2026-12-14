import {createDirectory, createLDAPServer, type Directory, type LDAPServerEngine} from '@lakutata/ldap-engine'
import {AccountsFile} from '../../lib/accountsFile.js'

/**
 * A directory on a file, without the rest of the supervisor. Started as a program it adds users until it is killed, and
 * prints each one once it is told that it was added
 */
export const SUFFIX: string = 'dc=test'

const ADMIN: string = `cn=admin,${SUFFIX}`

export async function openDirectory(file: string): Promise<{ directory: Directory, server: LDAPServerEngine }> {
    const entries: AccountsFile = new AccountsFile(SUFFIX, file)
    const server: LDAPServerEngine = createLDAPServer({backends: [entries], access: {admins: [ADMIN]}})
    const exists: boolean = await entries.open(server.schema)
    await server.start()
    const directory: Directory = createDirectory(server.connect({as: ADMIN}))
    if (!exists) await directory.add(SUFFIX, {objectClass: ['dcObject', 'organization'], dc: 'test', o: 'test'})
    return {directory: directory, server: server}
}

const [, program, file, prefix] = process.argv
if (program?.endsWith('AccountsWriter.js')) {
    const {directory} = await openDirectory(file)
    for (let index: number = 0; ; index++) {
        const name: string = `${prefix}-${index}`
        await directory.createUser(SUFFIX, {uid: name, cn: name, sn: name})
        process.stdout.write(`${name}\n`)
    }
}
