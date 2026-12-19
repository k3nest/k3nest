import {createDirectory, createLDAPClient, createLDAPServer, type Directory, type LDAPPool, type LDAPServerEngine, MemoryBackend} from '@lakutata/ldap-engine'
import assert from 'node:assert'
import {readdirSync, readFileSync, writeFileSync} from 'node:fs'
import {createServer} from 'node:net'
import {after, afterEach, before, describe, it} from 'node:test'
import type {UsersView, UserView} from 'shared/access'
import {outsideOptions} from '../config/web.js'
import {namespacesOf} from '../controllers/UserController.js'
import {type Answer, type Browser, PASSWORD} from './fixtures/Browser.js'
import {SupervisorProcess} from './fixtures/SupervisorProcess.js'

const NEXT: string = 'another horse battery'

const BASE: string = 'dc=example,dc=com'

const ADMIN: string = `cn=admin,${BASE}`

describe('The users', {timeout: 60000}, (): void => {
    let ui: SupervisorProcess

    const codes = async (answer: Promise<Answer>): Promise<[number, string | null]> => {
        const {status, body} = await answer
        return [status, body.errno]
    }

    const viewOf = async (browser: Browser): Promise<UsersView> => (await browser.send('/api/users')).body.data

    const userOf = async (browser: Browser, name: string): Promise<UserView> => (await viewOf(browser)).users.find((user: UserView): boolean => user.name === name)!

    const signedIn = async (name: string, password: string = PASSWORD): Promise<Browser> => {
        const browser: Browser = ui.browser()
        const {status, text} = await browser.enter('/api/session', {username: name, password: password})
        assert.strictEqual(status, 200, text)
        return browser
    }

    const log = async (): Promise<string> => {
        await ui.call('audit', 'written')
        return readdirSync(`${ui.storage}/audit`).map((file: string): string => readFileSync(`${ui.storage}/audit/${file}`, 'utf8')).join('')
    }

    describe('of the built-in directory', (): void => {
        let alice: Browser

        const post = (url: string, body: object, method: string = 'POST'): Promise<Answer> => alice.send(url, {method: method, body: body})

        before(async (): Promise<void> => {
            ui = await SupervisorProcess.start()
            alice = await ui.administrator()
        })

        after(async (): Promise<void> => ui.stop())

        it('are made with a password they have to change, and with their rights', async (): Promise<void> => {
            assert.strictEqual((await post('/api/users', {name: 'Olga', displayName: ' 奥尔加 ', password: PASSWORD, role: 'operator', namespaces: ['shop', 'blog', 'shop']})).status, 200)
            const view: UsersView = await viewOf(alice)
            assert.deepStrictEqual([view.mode, view.servers, view.users.map(({name}: UserView): string => name)], ['builtin', undefined, ['admin', 'alice', 'olga']])
            const {id, ...olga} = await userOf(alice, 'olga')
            assert.deepStrictEqual(olga, {name: 'olga', displayName: '奥尔加', access: {role: 'operator', namespaces: ['blog', 'shop']}})
            assert.strictEqual((await userOf(alice, 'alice')).self, true)
            const browser: Browser = await signedIn('olga')
            assert.strictEqual((await browser.send('/api/session')).body.data.mustChangePassword, true)
            assert.strictEqual((await browser.enter('/api/profile/password', {current: PASSWORD, next: NEXT})).status, 200)
            const {identity} = (await browser.send('/api/session')).body.data
            assert.deepStrictEqual([identity.role, identity.namespaces, identity.displayName], ['operator', ['blog', 'shop'], '奥尔加'])
            assert.deepStrictEqual(await codes(browser.send('/api/users')), [403, 'E_FORBIDDEN'])
        })

        it('are refused with a reason when they cannot be made', async (): Promise<void> => {
            const order = {name: 'paul', password: PASSWORD, role: 'viewer'}
            const refused: [object, number, string][] = [
                [{...order, name: 'olga'}, 409, 'E_USER_EXISTS'],
                [{...order, name: 'a b'}, 400, 'E_USERNAME'],
                [{...order, password: 'short'}, 400, 'E_PASSWORD'],
                [{...order, password: undefined}, 400, 'E_PASSWORD'],
                [{...order, role: 'king'}, 400, 'E_INVALID_VALUE'],
                [{...order, role: 'operator', namespaces: ['kube-system']}, 400, 'E_INVALID_VALUE'],
                [{...order, role: 'operator', namespaces: ['a:b']}, 400, 'E_INVALID_VALUE']
            ]
            for (const [body, status, errno] of refused) assert.deepStrictEqual(await codes(post('/api/users', body)), [status, errno], JSON.stringify(body))
            assert.strictEqual((await viewOf(alice)).users.length, 3)
            //Only an operator has namespaces
            assert.strictEqual((await post('/api/users', {...order, namespaces: ['shop']})).status, 200)
            assert.deepStrictEqual((await userOf(alice, 'paul')).access, {role: 'viewer', namespaces: []})
        })

        it('lose what is open when their rights or their password change', async (): Promise<void> => {
            const {id} = await userOf(alice, 'olga')
            let olga: Browser = await signedIn('olga', NEXT)
            assert.strictEqual((await post(`/api/users/${id}/access`, {role: 'operator', namespaces: ['shop']}, 'PUT')).status, 200)
            assert.deepStrictEqual(await codes(olga.send('/api/session')), [401, 'E_SIGN_IN'])
            olga = await signedIn('olga', NEXT)
            assert.deepStrictEqual((await olga.send('/api/session')).body.data.identity.namespaces, ['shop'])
            assert.strictEqual((await post(`/api/users/${id}/password`, {password: PASSWORD})).status, 200)
            assert.deepStrictEqual(await codes(olga.send('/api/session')), [401, 'E_SIGN_IN'])
            assert.strictEqual((await (await signedIn('olga')).send('/api/session')).body.data.mustChangePassword, true)
        })

        it('do nothing to themselves, and nobody takes the last administrator away', async (): Promise<void> => {
            const [{id: own}, {id: admin}] = [await userOf(alice, 'alice'), await userOf(alice, 'admin')]
            assert.deepStrictEqual(await codes(post(`/api/users/${own}/access`, {role: 'viewer'}, 'PUT')), [409, 'E_OWN_ACCOUNT'])
            assert.deepStrictEqual(await codes(post(`/api/users/${own}/password`, {password: NEXT})), [409, 'E_OWN_ACCOUNT'])
            assert.deepStrictEqual(await codes(alice.send(`/api/users/${own}`, {method: 'DELETE'})), [409, 'E_OWN_ACCOUNT'])
            assert.strictEqual((await alice.send(`/api/users/${admin}`, {method: 'DELETE'})).status, 200)
            assert.deepStrictEqual(await codes(alice.send(`/api/users/${admin}`, {method: 'DELETE'})), [404, 'E_USER_UNKNOWN'])
            const emergency: Browser = ui.browser()
            await emergency.enter('/api/enter', {secret: await ui.link(), action: 'emergency'})
            assert.deepStrictEqual(await codes(emergency.send(`/api/users/${own}`, {method: 'DELETE'})), [409, 'E_LAST_ADMINISTRATOR'])
            assert.deepStrictEqual(await codes(emergency.send(`/api/users/${own}/access`, {method: 'PUT', body: {role: 'viewer'}})), [409, 'E_LAST_ADMINISTRATOR'])
        })

        it('leave nothing to a new account of the same name', async (): Promise<void> => {
            const {id} = await userOf(alice, 'olga')
            assert.strictEqual((await alice.send(`/api/users/${id}`, {method: 'DELETE'})).status, 200)
            assert.deepStrictEqual(await codes(ui.browser().enter('/api/session', {username: 'olga', password: PASSWORD})), [403, 'E_CREDENTIALS'])
            assert.strictEqual((await post('/api/users', {name: 'olga', password: PASSWORD, role: 'operator', namespaces: []})).status, 200)
            const again: UserView = await userOf(alice, 'olga')
            assert.notStrictEqual(again.id, id)
            assert.deepStrictEqual(again.access, {role: 'operator', namespaces: []})
        })

        it('are in the audit log, without their passwords', async (): Promise<void> => {
            const text: string = await log()
            for (const action of ['user.add', 'user.access', 'user.password', 'user.remove']) assert.match(text, new RegExp(`"action":"${action.replace('.', '\\.')}"[^\\n]*"target":"(olga|admin)"`), action)
            //Who did it, and what was given: not the one in the place of the other
            assert.match(text, /"given":"operator","namespaces":"shop blog shop"[^\n]*"action":"user\.add","result":"done"[^\n]*"name":"alice","role":"administrator"[^\n]*"target":"olga"/)
            assert.match(text, /"action":"user\.remove","result":"refused"[^\n]*"reason":"E_LAST_ADMINISTRATOR"/)
            const many: string[] = Array.from({length: 100}, (_: unknown, i: number): string => `team-${String(i).padEnd(50, 'x')}`)
            const pieces: string[] = Object.values(namespacesOf(many))
            assert.ok(pieces.every((piece: string): boolean => piece.length <= 300))
            assert.deepStrictEqual(pieces.join(' ').split(' '), many)
            for (const secret of [PASSWORD, NEXT]) assert.ok(!text.includes(secret))
        })

        it('take what looks like a hash for a password like any other', async (): Promise<void> => {
            const strange: string = '{CRYPT}$6$rounds=999999999$saltsalt$abcdefghijklmnop'
            assert.strictEqual((await post('/api/users', {name: 'quinn', password: strange, role: 'viewer'})).status, 200)
            assert.doesNotMatch(readFileSync(`${ui.storage}/ui/accounts.ldif`, 'utf8'), new RegExp(Buffer.from('{CRYPT}').toString('base64').slice(0, 8)))
            const started: number = Date.now()
            assert.deepStrictEqual(await codes(ui.browser().enter('/api/session', {username: 'quinn', password: 'wrong'})), [403, 'E_CREDENTIALS'])
            await signedIn('quinn', strange)
            assert.ok(Date.now() - started < 5000)
        })

        it('are not changed for somebody who has signed out, and what is done is noted', async (): Promise<void> => {
            const bob: Browser = await ui.person('bob', 'administrator')
            const adding: Promise<Answer> = bob.send('/api/users', {method: 'POST', body: {name: 'ruth', password: PASSWORD, role: 'administrator'}})
            await bob.send('/api/session', {method: 'DELETE'})
            await adding
            const there: boolean = !!await userOf(alice, 'ruth')
            const text: string = await log()
            //Either it was not begun, or there is an entry of it
            assert.strictEqual(/"action":"user\.add","result":"done"[^\n]*"name":"bob"[^\n]*"target":"ruth"/.test(text), there)
        })

        it('are lost to nobody when their rights cannot be read: a link still opens the UI', async (): Promise<void> => {
            await ui.stop(true)
            writeFileSync(`${ui.storage}/ui/rights.json`, '{"broken')
            ui = await SupervisorProcess.start({storage: ui.storage})
            assert.strictEqual((await ui.browser().send('/api/setup')).body.data.state, 'accountsUnavailable')
            assert.deepStrictEqual(await codes(ui.browser().enter('/api/session', {username: 'alice', password: PASSWORD})), [503, 'E_ACCOUNTS'])
            const emergency: Browser = ui.browser()
            assert.strictEqual((await emergency.enter('/api/enter', {secret: await ui.link(), action: 'emergency'})).status, 200)
            assert.strictEqual(readFileSync(`${ui.storage}/ui/rights.json`, 'utf8'), '{"broken', 'it is left as it was')
            assert.match((await ui.control({cmd: 'admin.restoreAccounts'})).payload, /restored as they were at/)
            assert.ok((await userOf(await signedIn('alice'), 'alice')).self)
        })
    })

    describe('of an LDAP server outside', (): void => {
        let server: LDAPServerEngine
        let client: LDAPPool
        let directory: Directory
        let port: number

        const env = (more: Record<string, string> = {}): Record<string, string> => ({LDAP_URL: `ldap://127.0.0.1:${port}`, LDAP_BASE_DN: BASE, LDAP_BIND_DN: ADMIN, LDAP_BIND_PASSWORD: 'service secret', ...more})

        const emergency = async (): Promise<Browser> => {
            const browser: Browser = ui.browser()
            assert.strictEqual((await browser.enter('/api/enter', {secret: await ui.link(), action: 'emergency'})).status, 200)
            return browser
        }

        /**
         * Make somebody who has chosen the password: one that an administrator gives has to be changed
         */
        const make = async (uid: string, names: { cn?: string, displayName?: string } = {}): Promise<void> => {
            const dn: string = await directory.createUser(`ou=people,${BASE}`, {uid: uid, cn: uid, sn: uid, ...names}, PASSWORD)
            await client.modify(dn, {operation: 'delete', attribute: 'pwdReset'})
        }

        const enter = (name: string, password: string = PASSWORD): Promise<[number, string | null]> => codes(ui.browser().enter('/api/session', {username: name, password: password}))

        before(async (): Promise<void> => {
            server = createLDAPServer({backends: [new MemoryBackend(BASE)], access: {admins: [ADMIN], adminPasswords: {[ADMIN]: 'service secret'}}, plaintextBind: 'loopback', passwordPolicy: {default: {mustChange: true}}, bindThrottle: {maxFailures: 0, ipMaxFailures: 0, delay: 0}})
            port = await server.listen({port: 0, host: '127.0.0.1'})
            client = createLDAPClient({url: `ldap://127.0.0.1:${port}`, bindDN: ADMIN, password: 'service secret'})
            directory = createDirectory(client)
            await directory.add(BASE, {objectClass: ['dcObject', 'organization'], dc: 'example', o: 'Example'})
            await directory.createOrganizationalUnit(BASE, {ou: 'people'})
            for (const [uid, cn] of [['Wang.Wei', '王伟'], ['liu', '刘洋'], ['zhao', '赵敏']]) await make(uid, {cn: cn, displayName: cn})
        })

        afterEach(async (): Promise<void> => ui?.stop())

        after(async (): Promise<void> => {
            await client.close()
            await server.close()
        })

        it('come in once somebody has given them a role', async (): Promise<void> => {
            ui = await SupervisorProcess.start({env: env()})
            assert.deepStrictEqual((await ui.browser().send('/api/setup')).body.data, {state: 'noAdministrator', mode: 'external'})
            assert.deepStrictEqual(await enter('liu'), [403, 'E_NO_ACCESS'])
            assert.deepStrictEqual(await enter('liu', 'wrong'), [403, 'E_CREDENTIALS'])
            assert.deepStrictEqual(await enter('nobody'), [403, 'E_CREDENTIALS'])
            assert.deepStrictEqual(await enter('*'), [403, 'E_CREDENTIALS'])
            assert.deepStrictEqual(await enter('admin', 'k3nest'), [403, 'E_CREDENTIALS'], 'the first account is one of the built-in directory')
            const link: Browser = await emergency()
            assert.deepStrictEqual((await link.send(`/api/directory?text=${encodeURIComponent('伟')}`)).body.data.map(({name, displayName}: UserView): string[] => [name, displayName]), [['wang.wei', '王伟']])
            assert.deepStrictEqual((await link.send('/api/directory?text=%20')).body.data, [])
            const add = (body: object): Promise<Answer> => link.send('/api/users', {method: 'POST', body: body})
            assert.strictEqual((await add({name: 'wang.wei', role: 'administrator'})).status, 200)
            assert.strictEqual((await add({name: 'liu', role: 'operator', namespaces: ['shop']})).status, 200)
            assert.deepStrictEqual(await codes(add({name: 'liu', role: 'viewer'})), [409, 'E_USER_EXISTS'])
            assert.deepStrictEqual(await codes(add({name: 'nobody', role: 'viewer'})), [404, 'E_USER_UNKNOWN'])
            assert.strictEqual((await ui.browser().send('/api/setup')).body.data.state, 'ready')
            const wang: Browser = await signedIn('WANG.Wei')
            const {mode, identity} = (await wang.send('/api/session')).body.data
            assert.deepStrictEqual([mode, identity.name, identity.displayName, identity.role], ['external', 'wang.wei', '王伟', 'administrator'])
            const view: UsersView = await viewOf(wang)
            assert.deepStrictEqual([view.mode, view.servers, view.users.map(({name}: UserView): string => name)], ['external', [`ldap://127.0.0.1:${port}`], ['liu', 'wang.wei']])
            //Asked for the password within the session: the server outside is asked again
            assert.strictEqual((await wang.send('/api/session/confirm', {method: 'POST', body: {password: PASSWORD}})).status, 200)
            assert.deepStrictEqual(await codes(wang.send('/api/session/confirm', {method: 'POST', body: {password: 'wrong'}})), [403, 'E_CREDENTIALS'])
            //Over a restart, as the rights are kept here
            await ui.stop(true)
            ui = await SupervisorProcess.start({env: env(), storage: ui.storage})
            assert.deepStrictEqual((await (await signedIn('liu')).send('/api/session')).body.data.identity.namespaces, ['shop'])
        })

        it('are administrators where the filter for them says so, and only as long as it does', async (): Promise<void> => {
            const title = (uid: string, operation: 'add' | 'delete'): Promise<unknown> => client.modify(`uid=${uid},ou=people,${BASE}`, {operation: operation, attribute: 'title', ...operation === 'add' ? {values: 'admin'} : {}})
            for (const uid of ['chen', 'sun']) {
                await make(uid)
                await title(uid, 'add')
            }
            await client.modify(`uid=sun,ou=people,${BASE}`, {operation: 'replace', attribute: 'pwdAccountLockedTime', values: '000001010000Z'})
            ui = await SupervisorProcess.start({env: env({LDAP_ADMIN_FILTER: '(title=admin)'})})
            assert.strictEqual((await ui.browser().send('/api/setup')).body.data.state, 'ready', 'the form has to be there for the first one')
            assert.deepStrictEqual(await enter('liu'), [403, 'E_NO_ACCESS'])
            assert.deepStrictEqual(await enter('chen', 'wrong'), [403, 'E_CREDENTIALS'])
            assert.deepStrictEqual(await enter('sun'), [403, 'E_CREDENTIALS'], 'a locked account, though it matches')
            const chen: Browser = await signedIn('chen')
            assert.deepStrictEqual((({role, emergency}): unknown[] => [role, emergency])((await chen.send('/api/session')).body.data.identity), ['administrator', false])
            const link: Browser = await emergency()
            const {id, access, byFilter} = await userOf(link, 'chen')
            assert.deepStrictEqual([access, byFilter], [{role: 'administrator', namespaces: []}, true])
            //Nobody changes here what the server says, but a program can act for the account as for any other
            assert.deepStrictEqual(await codes(link.send(`/api/users/${id}/access`, {method: 'PUT', body: {role: 'viewer'}})), [409, 'E_ROLE_OUTSIDE'])
            assert.deepStrictEqual(await codes(link.send(`/api/users/${id}`, {method: 'DELETE'})), [409, 'E_ROLE_OUTSIDE'])
            assert.match((await ui.call('accessTokens', 'make', {purpose: 'a program', account: id, days: 30}, 'chen')).secret, /^k3nest_/)
            assert.strictEqual((await chen.send('/api/session')).status, 200)
            //What was given here before is replaced, and does not come back
            await link.send('/api/users', {method: 'POST', body: {name: 'liu', role: 'viewer'}})
            await title('liu', 'add')
            const liu: Browser = await signedIn('liu')
            assert.strictEqual((await liu.send('/api/session')).body.data.identity.role, 'administrator')
            await title('liu', 'delete')
            await title('chen', 'delete')
            //As who is signed in is asked for again every few minutes
            assert.strictEqual(await ui.call('accounts', 'identity', id) ?? undefined, undefined)
            assert.deepStrictEqual(await codes(chen.send('/api/session')), [401, 'E_SIGN_IN'])
            assert.deepStrictEqual((await viewOf(link)).users, [])
            assert.deepStrictEqual(await codes(liu.send('/api/session')), [401, 'E_SIGN_IN'])
            for (const name of ['chen', 'liu']) assert.deepStrictEqual(await enter(name), [403, 'E_NO_ACCESS'], name)
        })

        it('are no administrators any more once the filter is not set', async (): Promise<void> => {
            await make('qian', {cn: 'boss'})
            ui = await SupervisorProcess.start({env: env({LDAP_ADMIN_FILTER: '(cn=boss)'})})
            await signedIn('qian')
            await ui.stop(true)
            ui = await SupervisorProcess.start({env: env(), storage: ui.storage})
            assert.strictEqual((await ui.browser().send('/api/setup')).body.data.state, 'noAdministrator')
            assert.deepStrictEqual(await enter('qian'), [403, 'E_NO_ACCESS'])
            await ui.stop(true)
            //With a mistake the server finds nobody, and says nothing
            ui = await SupervisorProcess.start({env: env({LDAP_ADMIN_FILTER: '(cn=bos)'}), storage: ui.storage})
            assert.deepStrictEqual(await enter('qian'), [403, 'E_NO_ACCESS'])
            assert.match(ui.output, /LDAP_ADMIN_FILTER finds nobody/)
        })

        it('are changed there, not here', async (): Promise<void> => {
            ui = await SupervisorProcess.start({env: env()})
            const link: Browser = await emergency()
            for (const name of ['wang.wei', 'liu']) await link.send('/api/users', {method: 'POST', body: {name: name, role: 'administrator'}})
            const [wang, {id}] = [await signedIn('wang.wei'), await userOf(link, 'liu')]
            assert.deepStrictEqual(await codes(wang.send(`/api/users/${id}/password`, {method: 'POST', body: {password: NEXT}})), [409, 'E_DIRECTORY_OUTSIDE'])
            assert.deepStrictEqual(await codes(wang.enter('/api/profile/password', {current: PASSWORD, next: NEXT})), [409, 'E_DIRECTORY_OUTSIDE'])
            assert.deepStrictEqual((await link.send('/api/enter', {method: 'POST', body: {secret: await ui.link(), action: 'look'}})).body.data.administrators, [])
            const liu: Browser = await signedIn('liu')
            assert.strictEqual((await wang.send(`/api/users/${id}`, {method: 'DELETE'})).status, 200)
            assert.deepStrictEqual(await codes(liu.send('/api/session')), [401, 'E_SIGN_IN'])
            assert.deepStrictEqual(await enter('liu'), [403, 'E_NO_ACCESS'], 'the account is still there')
        })

        it('do not inherit the rights of somebody who had the name before', async (): Promise<void> => {
            ui = await SupervisorProcess.start({env: env()})
            const link: Browser = await emergency()
            await link.send('/api/users', {method: 'POST', body: {name: 'zhao', role: 'administrator'}})
            assert.deepStrictEqual(await enter('zhao'), [200, null])
            await directory.delete(`uid=zhao,ou=people,${BASE}`)
            assert.deepStrictEqual(await enter('zhao'), [403, 'E_CREDENTIALS'])
            await make('zhao', {cn: '赵强'})
            assert.deepStrictEqual(await enter('zhao'), [403, 'E_NO_ACCESS'])
        })

        it('are asked for a password under their own name only, and are told when it has to be changed', async (): Promise<void> => {
            ui = await SupervisorProcess.start({env: env()})
            const link: Browser = await emergency()
            for (const uid of ['anna bo', 'locked', 'fresh']) {
                await make(uid)
                await link.send('/api/users', {method: 'POST', body: {name: uid, role: 'viewer'}})
            }
            assert.deepStrictEqual(await enter('anna bo'), [200, null])
            //The same name for the directory, but not for the count of the wrong passwords
            assert.deepStrictEqual(await enter('anna  bo'), [403, 'E_CREDENTIALS'])
            await client.modify(`uid=locked,ou=people,${BASE}`, {operation: 'replace', attribute: 'pwdAccountLockedTime', values: '000001010000Z'})
            assert.deepStrictEqual(await enter('locked'), [403, 'E_CREDENTIALS'])
            await client.modify(`uid=fresh,ou=people,${BASE}`, {operation: 'replace', attribute: 'pwdReset', values: 'TRUE'})
            assert.deepStrictEqual(await enter('fresh'), [403, 'E_DIRECTORY_PASSWORD'])
            assert.deepStrictEqual(await enter('fresh', 'wrong'), [403, 'E_CREDENTIALS'])
            assert.match(await log(), /"action":"session\.open","result":"refused","name":"fresh"[^\n]*"reason":"invalidCredentials"/)
        })

        it('wait outside while the server does not answer, and nothing else lets them in', async (): Promise<void> => {
            const taken = createServer().listen(0, '127.0.0.1')
            await new Promise((resolve): unknown => taken.once('listening', resolve))
            const free: number = (taken.address() as { port: number }).port
            await new Promise((resolve): unknown => taken.close(resolve))
            for (const [name, changes, reason] of [
                ['nothing listens', {LDAP_URL: `ldap://127.0.0.1:${free}`}, /does not answer as it should: .{5}/],
                ['a wrong password of k3nest itself', {LDAP_BIND_PASSWORD: 'wrong one'}, /it refuses LDAP_BIND_DN \(cn=admin,dc=example,dc=com\) or its password/]
            ] as [string, Record<string, string>, RegExp][]) {
                ui = await SupervisorProcess.start({env: env(changes)})
                assert.deepStrictEqual(await enter('liu'), [503, 'E_DIRECTORY'], name)
                assert.match(ui.output, reason, name)
                assert.doesNotMatch(ui.output, /service secret|wrong one/, name)
                assert.strictEqual((await (await emergency()).send('/api/session')).status, 200, name)
                await ui.stop()
            }
        })

        it('need options that make sense', (): void => {
            const refused: [Record<string, string>, RegExp][] = [
                [{LDAP_URL: 'ldap.example.com'}, /LDAP_URL has to be/],
                [{LDAP_URL: 'ldaps://cn=a:secret@ldap.example.com'}, /^(?!.*secret).*LDAP_URL has to be/],
                [{LDAP_BASE_DN: ''}, /LDAP_BASE_DN/],
                [{LDAP_BIND_PASSWORD: ''}, /belong together/],
                [{LDAP_BIND_PASSWORD_FILE: '/run/secrets/ldap'}, /not both/],
                [{LDAP_CA_FILE: '/nowhere.pem'}, /LDAP_CA_FILE.*ENOENT/],
                [{LDAP_USER_FILTER: '(uid='}, /LDAP_USER_FILTER/],
                [{LDAP_ADMIN_FILTER: '(uid='}, /LDAP_ADMIN_FILTER/],
                [{LDAP_START_TLS: 'true'}, /LDAP_START_TLS/]
            ]
            for (const [changes, reason] of refused) assert.throws((): object => outsideOptions(env(changes)), reason)
            assert.deepStrictEqual((outsideOptions(env({LDAP_URL: 'ldaps://a.example.com ldaps://b.example.com:1636'})) as { servers: string[] }).servers, ['ldaps://a.example.com', 'ldaps://b.example.com:1636'])
        })
    })
})
