import {describe, it, mock} from 'node:test'
import assert from 'node:assert'
import type {IncomingMessage} from 'node:http'
import type {BlockList, Socket} from 'node:net'
import type {Role} from 'shared'
import type {ActionInvocation, Next} from 'lakutata/com/entrypoint'
import {type Permission, PERMISSIONS, permissionsOf} from 'shared/access'
import {duration} from '../config/web.js'
import type {AccessException} from '../exceptions/AccessException.js'
import {Allowance} from '../lib/allowance.js'
import {type Attempt, Attempts} from '../lib/attempts.js'
import {elapsed, type Moment, moment} from '../lib/clock.js'
import {Gate} from '../lib/gate.js'
import {passwordFault, usernameOf} from '../lib/passwords.js'
import {type Place, Places} from '../lib/places.js'
import {PermissionGuard} from '../middlewares/PermissionGuard.js'
import {contains, cookieName, networks, type Peer, peerOf, sessionCookie} from '../web/peer.js'
import {contentSecurityPolicy} from '../web/staticPages.js'
import {Slots} from '../web/Slots.js'
import type {Session} from '../web/types.js'

describe('The rules of the door', (): void => {

    it('gives each role what it may do', (): void => {
        assert.deepStrictEqual(permissionsOf('viewer'), ['cluster.view'])
        assert.deepStrictEqual(permissionsOf('operator'), ['cluster.view', 'nodes.logs', 'nodes.power', 'operations.decide'])
        assert.deepStrictEqual(permissionsOf('administrator'), Object.keys(PERMISSIONS))
        const fresh: string[] = (Object.keys(PERMISSIONS) as Permission[]).filter((permission: Permission): boolean => PERMISSIONS[permission].fresh === 'always')
        assert.deepStrictEqual(fresh, ['nodes.add.external', 'nodes.remove', 'nodes.console', 'cluster.credentials', 'cluster.upgrade'])
    })

    it('refuses an action that does not say what it needs, even to an administrator', async (): Promise<void> => {
        const session = {identity: {role: 'administrator'}, signal: new AbortController().signal} as Session
        const refused: string[] = []
        const ask = async (groups: string[], signedIn: Session | undefined = session): Promise<unknown> => {
            const guard: unknown = {sessionOf: (): Session | undefined => signedIn, permit: (_session: Session, permission: string): void => void refused.push(`asked for ${permission}`), refused: (error: AccessException): void => void refused.push(error.errno)}
            const middleware: PermissionGuard = Object.assign(Object.create(PermissionGuard.prototype), {guard: guard, current: {}})
            return middleware.handle({context: {request: {}}, action: {groups: groups}} as unknown as ActionInvocation, (async (): Promise<string> => 'done') as Next).catch((error: AccessException): string => error.errno)
        }
        for (const groups of [[], ['nodes.ad'], ['toString'], ['public', 'nodes.add'], ['nodes.add', 'cluster.view']]) assert.strictEqual(await ask(groups), 'E_FORBIDDEN', groups.join())
        //The front guard did not see the request
        for (const groups of [['signedIn'], ['cluster.view']]) assert.strictEqual(await ask(groups, null as unknown as undefined), 'E_SIGN_IN')
        //It has ended while the body came in
        assert.strictEqual(await ask(['nodes.add'], {...session, signal: AbortSignal.abort()} as Session), 'E_SIGN_IN')
        refused.length = 0
        assert.strictEqual(await ask(['nodes.add']), 'done')
        assert.deepStrictEqual(refused, ['asked for nodes.add'])
        assert.strictEqual(await ask(['public'], null as unknown as undefined), 'done')
    })

    it('judges passwords by their length and by what is tried first', (): void => {
        for (const password of ['correct horse battery', 'Überraschung im Mai', '我的密码很长很长而且没有人知道', 'kV9-rT2-pX7-mQ4', 'my admin likes green tea']) assert.strictEqual(passwordFault(password, 'alice'), undefined, password)
        const faults: [string, string][] = [
            ['short', 'tooShort'], ['我的密码', 'tooShort'], ['x'.repeat(200), 'tooLong'], ['alice in wonderland', 'containsName'], ['ALICE-2026-summer', 'containsName'],
            ['aaaaaaaaaaaaaaaaaa', 'tooSimple'], ['abcabcabcabcabcabc', 'tooSimple'], ['password123456789', 'tooSimple'], ['Administrator2026!', 'tooSimple'], ['k3nest-k3nest-k3nest', 'tooSimple'], ['qwertyuiopasdfghjkl', 'tooSimple'],
            ['123456789012345', 'tooSimple']
        ]
        for (const [password, fault] of faults) assert.strictEqual(passwordFault(password, 'alice'), fault, password)
    })

    it('has one form of a user name', (): void => {
        assert.strictEqual(usernameOf('Alice'), 'alice')
        assert.strictEqual(usernameOf('JOSÉ'), 'josé')
        assert.strictEqual(usernameOf('用户'), '用户')
        //The directory takes all of these for alice: they are the same for the limits too, or are no names
        for (const name of ['ａlice', 'ⓐlice', 'ALICE', 'ali\u{1d41c}e']) assert.strictEqual(usernameOf(name), 'alice', name)
        for (const hidden of ['\ufe0f', '\ufe0e', '\u200b', '\u200d', '\u00ad', '\u034f', '\u2060', '\ufeff', '\u180b', '\u{e0100}', '\u3164']) {
            assert.strictEqual(usernameOf(`ali${hidden}ce`), undefined, hidden.codePointAt(0)!.toString(16))
        }
        for (const name of ['', 'a b', '.alice', 'alice\n', 'a:b', 'emergency', 'a/b', 'x'.repeat(64), '*)(uid=*']) assert.strictEqual(usernameOf(name), undefined, name)
    })

    it('counts guesses that are under way, and forgets them in time', (): void => {
        let now: number = 0
        const attempts: Attempts = new Attempts(3, 60000, 5, (): number => now)
        const begin = (key: string): Attempt => attempts.begin(key) as Attempt
        const pending: Attempt[] = [begin('a'), begin('a'), begin('a')]
        assert.strictEqual(typeof attempts.begin('a'), 'number')
        pending[0].dropped()
        pending[0].failed()
        assert.strictEqual(typeof attempts.begin('a'), 'object', 'the end of an attempt counts once')
        pending[1].failed()
        pending[2].failed()
        now += 20000
        assert.strictEqual(attempts.begin('a'), 40)
        now += 41000
        begin('a').succeeded()
        for (let count: number = 0; count < 3; count++) begin('b').failed()
        assert.strictEqual(typeof attempts.begin('b'), 'number')
        //Somebody invents names: the memory stays bounded
        for (let count: number = 0; count < 100; count++) begin(`invented${count}`).failed()
        assert.strictEqual(typeof attempts.begin('b'), 'object')
    })

    it('does not count by a clock that somebody sets', (): void => {
        mock.timers.enable({apis: ['Date'], now: 1000 * 86400000})
        try {
            const attempts: Attempts = new Attempts(1)
            ;(attempts.begin('a') as Attempt).failed()
            const since: Moment = moment()
            mock.timers.setTime(999 * 86400000)
            assert.ok((attempts.begin('a') as number) <= 900, 'set back by a day, an account stays closed for a quarter of an hour')
            assert.ok(elapsed({steady: since.steady - 5000, wall: since.wall}) >= 5000, 'nothing lasts longer')
            mock.timers.setTime(1001 * 86400000)
            assert.ok(elapsed(since) >= 86400000, 'nor while the machine sleeps')
        } finally {
            mock.timers.reset()
        }
    })

    it('allows so much of each kind, and counts the rest', (): void => {
        const allowance: Allowance = new Allowance(2, 60000, 3)
        assert.deepStrictEqual(['a', 'a', 'a', 'a', 'b'].map((kind: string): boolean => allowance.take(kind)), [true, true, false, false, true])
        assert.deepStrictEqual(allowance.settle(), [], 'the minute is not over')
        assert.deepStrictEqual(allowance.settle(true), [{kind: 'a', over: 2}])
        assert.deepStrictEqual(allowance.settle(true), [], 'told once')
        //Somebody invents kinds: they share one window
        assert.deepStrictEqual(Array.from({length: 8}, (_value: unknown, index: number): boolean => allowance.take(`kind${index}`)), [true, true, true, true, true, false, false, false])
    })

    /**
     * The door with the limits it has, and who had to leave
     */
    const door = (): { come: (address: string, proxy?: boolean) => { place: Place | undefined, left: boolean }, places: Places } => {
        const places: Places = new Places({strangers: 500, address: 400, people: 500, person: 100, reserved: 100})
        return {
            places: places,
            come: (address: string, proxy: boolean = false): { place: Place | undefined, left: boolean } => {
                const one: { place: Place | undefined, left: boolean } = {place: undefined, left: false}
                one.place = places.take({destroy: (): void => {
                    one.left = true
                    places.give(one.place!)
                }} as unknown as Socket, address, proxy)
                return one
            }
        }
    }

    it('lets the oldest stranger leave, from where far too many come', (): void => {
        const {come, places} = door()
        const alice = come('b')
        places.recognise(alice.place!, 'alice', true)
        const [first, ...others] = Array.from({length: 400}, (): ReturnType<typeof come> => come('a'))
        assert.strictEqual(places.size, 401)
        const signingIn = come('b')
        assert.ok(!first.left)
        come('a')
        assert.deepStrictEqual([first.left, others[0].left], [true, false], 'one address has its limit')
        for (let count: number = 0; count < 5000; count++) come(count % 2 ? 'a' : 'c')
        assert.ok(!alice.left, 'who is signed in')
        assert.ok(!signingIn.left, 'who signs in from another address')
        assert.ok(places.size <= 501)
        //One that had to leave is not known any more
        places.recognise(first.place!, 'alice', true)
        assert.strictEqual(first.place!.person, undefined)
    })

    it('cannot be turned against somebody by one with many addresses', (): void => {
        const {come} = door()
        for (let count: number = 0; count < 500; count++) come(`10.0.0.${count % 250}`)
        const browser = Array.from({length: 6}, (): ReturnType<typeof come> => come('192.168.1.5'))
        for (let count: number = 0; count < 480; count++) come(`10.0.0.${count % 250}`)
        assert.ok(browser.every(({left}): boolean => !left))
    })

    it('keeps places for administrators', (): void => {
        const {come, places} = door()
        for (let person: number = 0; person < 6; person++) for (let count: number = 0; count < 100; count++) places.recognise(come('gateway').place!, `viewer${person}`, false)
        assert.strictEqual(come('proxy', true).place, undefined, 'a proxy brings anybody')
        const alice = Array.from({length: 101}, (): ReturnType<typeof come> => {
            const one = come('gateway')
            places.recognise(one.place!, 'alice', true)
            return one
        })
        assert.strictEqual(alice.filter(({place}): boolean => place!.person === 'alice').length, 100, 'one person has a limit')
        for (let count: number = 0; count < 2000; count++) come('gateway')
        assert.strictEqual(alice.filter(({left}): boolean => left).length, 1)
        for (const {place} of alice.slice(0, 50)) places.give(place!)
        assert.ok(come('proxy', true).place === undefined, 'what is kept for administrators is kept')
    })

    it('counts what the gateway opens by person, and keeps some for administrators', (): void => {
        const session = (id: string, role: Role): Session => ({identity: {id: id, role: role}} as Session)
        const slots: Slots = new Slots('watches', {person: 2, all: 5, reserved: 2})
        const refused = (by: Session): boolean => {
            try {
                slots.check(by)
                return false
            } catch {
                return true
            }
        }
        const release: () => void = slots.take(session('vic', 'viewer'))
        slots.take(session('vic', 'viewer'))
        assert.ok(refused(session('vic', 'viewer')), 'another session of the same person')
        slots.take(session('olga', 'operator'))
        assert.ok(refused(session('wilma', 'viewer')), 'the rest is for administrators')
        const administrator: () => void = slots.take(session('alice', 'administrator'))
        slots.take(session('bob', 'administrator'))
        assert.ok(refused(session('carl', 'administrator')), 'all are taken')
        administrator()
        assert.ok(!refused(session('carl', 'administrator')))
        release()
        release()
        assert.ok(!refused(session('wilma', 'viewer')))
    })

    it('lets two in at a time, and not everybody wait', async (): Promise<void> => {
        const patient: Gate = new Gate(2, 3, 60000)
        let [inside, most]: number[] = [0, 0]
        const quick: (true | undefined)[] = await Promise.all(Array.from({length: 8}, (): Promise<true | undefined> => patient.pass(async (): Promise<true> => {
            most = Math.max(most, ++inside)
            await new Promise((resolve): unknown => setTimeout(resolve, 5))
            inside--
            return true
        })))
        assert.deepStrictEqual([quick.filter(Boolean).length, most], [5, 2])

        const gate: Gate = new Gate(2, 3, 20)
        let leave: () => void = (): void => undefined
        const left: Promise<true> = new Promise((resolve): unknown => leave = (): void => resolve(true))
        const [first, second, ...others]: Promise<true | undefined>[] = Array.from({length: 4}, (): Promise<true | undefined> => gate.pass((): Promise<true> => left))
        assert.deepStrictEqual(await Promise.all(others), [undefined, undefined])
        const gone: AbortController = new AbortController()
        const impatient: Promise<true | undefined> = new Gate(0, 1, 60000).pass((): Promise<true> => left, gone.signal)
        gone.abort()
        assert.strictEqual(await impatient, undefined)
        leave()
        assert.deepStrictEqual(await Promise.all([first, second]), [true, true])
        await assert.rejects(gate.pass((): Promise<true> => Promise.reject(new Error('broken'))), /broken/)
        assert.strictEqual(await gate.pass((): Promise<true> => Promise.resolve(true)), true)
    })

    it('reads who sent a request from the connection, or from a trusted proxy', (): void => {
        const proxies: BlockList = networks(['172.18.0.0/16', 'fd00::5'])
        const ask = (address: string, headers: Record<string, string>): Peer => peerOf({socket: {remoteAddress: address}, headers: {host: 'inside:8443', ...headers}} as unknown as IncomingMessage, proxies)
        const forwarded: Record<string, string> = {'x-forwarded-for': '1.1.1.1, 192.168.1.9', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'NAS.lan'}
        assert.deepStrictEqual(ask('::ffff:172.18.0.2', forwarded), {address: '192.168.1.9', secure: true, host: 'NAS.lan', origin: 'https://nas.lan'})
        assert.deepStrictEqual(ask('192.168.1.1', forwarded), {address: '192.168.1.1', secure: false, host: 'inside:8443', origin: 'http://inside:8443'})
        assert.strictEqual(ask('fd00::5', {}).address, 'fd00::5')
        assert.strictEqual(ask('fd00::5', {'x-forwarded-for': '172.18.0.3'}).address, '172.18.0.3')
        assert.ok(contains(networks(['10.42.0.0/16']), '10.42.3.4'))
        assert.ok(!contains(networks(['10.42.0.0/16']), 'nonsense'))
        for (const wrong of ['nas.lan', '10.0.0.0/x', '10.0.0.0/99']) assert.throws((): unknown => networks([wrong]))
    })

    it('has a cookie for each port of a host', (): void => {
        assert.deepStrictEqual(['nas.lan:8443', 'nas.lan', '[fd00::1]:8444', '[fd00::1]'].map((host: string): string => cookieName({host: host, secure: true})), ['__Host-k3nest-8443', '__Host-k3nest', '__Host-k3nest-8444', '__Host-k3nest'])
        assert.deepStrictEqual(['nas.lan:8080', 'nas.lan'].map((host: string): string => cookieName({host: host, secure: false})), ['k3nest-8080', 'k3nest'])
        const request = {headers: {cookie: 'a=b; __Host-k3nest-8444=other; __Host-k3nest-8443=mine'}} as IncomingMessage
        assert.strictEqual(sessionCookie(request, {host: 'nas.lan:8443', secure: true}), 'mine')
        assert.strictEqual(sessionCookie(request, {host: 'nas.lan:8443', secure: false}), undefined, 'that of HTTPS is not good for HTTP')
        assert.strictEqual(sessionCookie(request, {host: 'nas.lan', secure: true}), undefined)
    })

    it('allows a page its own scripts', (): void => {
        const policy: string = contentSecurityPolicy('<script src="/a.js"></script><script>go()</script><script id="x">go()</script><script>\nmore()\n</script>')
        //printf 'go()' | openssl dgst -sha256 -binary | base64
        assert.ok(policy.includes('\'sha256-5KYv+PUboo5h+0+YAtGRPbwv5d/QxzHslP4YGnUaxRw=\''))
        assert.strictEqual([...policy.matchAll(/'sha256-[^']{44}'/g)].length, 2)
    })

    it('reads lengths of time', (): void => {
        assert.deepStrictEqual(['0', '90s', '30m', '12h', '2d', '', undefined].map((value): unknown => duration('X', value)), [0, 90000, 1800000, 43200000, 172800000, undefined, undefined])
        for (const wrong of ['5', 'soon', '-1h', '1w']) assert.throws((): unknown => duration('UI_SESSION_IDLE', wrong), /UI_SESSION_IDLE/)
    })
})
