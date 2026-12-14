import {after, before, describe, it, mock} from 'node:test'
import assert from 'node:assert'
import {mkdirSync, readdirSync, readFileSync, statSync, truncateSync, writeFileSync} from 'node:fs'
import {setTimeout as sleep} from 'node:timers/promises'
import type {Role} from 'shared'
import type {Audit} from '../components/Audit.js'
import type {Session} from '../web/types.js'
import {newStorage, UI} from './fixtures/UI.js'

describe('Audit', (): void => {

    const storage: string = newStorage()

    const directory: string = `${storage}/audit`

    const month: string = `${directory}/${new Date().toISOString().slice(0, 7)}.jsonl`

    let ui: UI

    let audit: Audit

    before(async (): Promise<void> => {
        mkdirSync(directory)
        for (let index: number = 1; index <= 12; index++) writeFileSync(`${directory}/2020-${String(index).padStart(2, '0')}.jsonl`, '')
        for (const other of ['2020-01.jsonl.copy', 'notes.txt']) writeFileSync(`${directory}/${other}`, '')
        ui = await UI.launch({storage: storage})
        audit = await ui.object<Audit>('audit')
    })

    after(async (): Promise<void> => ui?.stop())

    const lines = (): Record<string, unknown>[] => readFileSync(month, 'utf8').replaceAll('\0', '').trim().split('\n').map((line: string): Record<string, unknown> => JSON.parse(line))

    it('keeps twelve months, and whatever is not its own', async (): Promise<void> => {
        audit.record({action: 'node.rebuild', result: 'done', by: 'command', target: 'node2'})
        await audit.written()
        const files: string[] = readdirSync(directory)
        assert.strictEqual(files.filter((name: string): boolean => /^\d{4}-\d{2}\.jsonl$/.test(name)).length, 12)
        assert.ok(!files.includes('2020-01.jsonl'))
        assert.ok(files.includes('2020-02.jsonl') && files.includes('2020-01.jsonl.copy') && files.includes('notes.txt'))
        assert.strictEqual(statSync(month).mode & 0o777, 0o600)
        const [{time, ...entry}] = lines()
        assert.deepStrictEqual(entry, {action: 'node.rebuild', result: 'done', by: 'command', target: 'node2'})
        assert.ok(Math.abs(Date.parse(String(time)) - Date.now()) < 5000)
    })

    const session = (name: string, role: Role): Session => ({id: 'abc', identity: {id: `id of ${name}`, name: name, displayName: name, role: role, emergency: false}} as Session)

    const settle = async (): Promise<void> => {
        ;(audit as unknown as { settle(all: boolean): void }).settle(true)
        await audit.written()
    }

    const count = (fields: Record<string, unknown>): number => lines().filter((entry): boolean => Object.entries(fields).every(([key, value]): boolean => entry[key] === value)).length

    it('is not filled by anybody, and hides nothing behind a flood', async (): Promise<void> => {
        const log = mock.method((audit as unknown as { log: { info(...values: unknown[]): void } }).log, 'info', (): void => undefined)
        for (let index: number = 0; index < 500; index++) {
            audit.record({action: 'link.use', result: 'refused', address: '192.168.1.66', reason: 'wrongLink'})
            audit.record({action: 'request', result: 'refused', reason: 'E_FORBIDDEN', session: session('vic', 'viewer'), target: `GET /api/people/${index}${'x'.repeat(5000)}`})
            audit.record({action: 'kube.write', result: 403, session: session('vic', 'viewer'), target: '/api/v1/pods'})
        }
        audit.record({action: 'session.open', result: 'refused', reason: 'invalidCredentials', name: 'alice', address: '192.168.1.66'})
        audit.record({action: 'request', result: 'refused', reason: 'E_FORBIDDEN', session: session('wilma', 'viewer')})
        await settle()
        assert.strictEqual(count({action: 'link.use'}), 21)
        assert.strictEqual(count({action: 'link.use', reason: 'wrongLink', more: 480}), 1)
        assert.strictEqual(count({name: 'vic', more: 480}), 2)
        assert.strictEqual(count({action: 'session.open', name: 'alice'}), 1, 'a guess at a password')
        assert.strictEqual(count({name: 'wilma'}), 1, 'somebody else')
        assert.ok(lines().every((entry): boolean => String(entry.target ?? '').length <= 301))
        const shown: number = log.mock.callCount()
        log.mock.restore()
        assert.ok(shown < 80, `${shown} lines in the log of the container`)
    })

    it('keeps nobody waiting who has to wait for an entry', async (): Promise<void> => {
        const log = mock.method((audit as unknown as { log: { info(...values: unknown[]): void } }).log, 'info', (): void => undefined)
        await audit.confirm({action: 'test', result: 'done', by: 'command'})
        const before: number = statSync(month).size
        //More than the disk takes at once: what a program of somebody does that Kubernetes lets do it
        const flood = (): void => {
            for (let index: number = 0; index < 3000; index++) audit.record({action: 'kube.write', result: 201, session: session('olga', 'operator'), target: `/api/v1/namespaces/shop/pods/${index}`})
        }
        flood()
        const begun: number = performance.now()
        await audit.confirm({action: 'kube.secret.read', result: 200, session: session('alice', 'administrator'), target: 'first'})
        const waited: number = performance.now() - begun
        assert.strictEqual(count({action: 'kube.secret.read', target: 'first'}), 1)
        //Nor do those wait long that are only noted, and they are noted
        audit.record({action: 'kube.write', result: 200, session: session('bob', 'administrator'), target: 'of bob'})
        flood()
        await settle()
        assert.strictEqual(count({target: 'of bob'}), 1)
        assert.ok(count({name: 'olga', result: 201}) <= 220, `${count({name: 'olga', result: 201})}`)
        assert.ok(lines().some((entry): boolean => entry.name === 'olga' && Number(entry.more) > 5000), 'the others are counted')
        const shown: number = log.mock.calls.reduce((sum: number, {arguments: values}): number => sum + String(values[1]).length, 0)
        log.mock.restore()
        assert.ok(shown <= statSync(month).size - before, 'the log of the container gets what the file gets')
        assert.ok(waited < 1000, `${waited} ms`)
        assert.strictEqual(audit.failure, undefined)
    })

    it('has a row of its own for that, however slow the disk is for the others', async (): Promise<void> => {
        const writer = audit as unknown as { write(line: object, safe: boolean): Promise<string | undefined> }
        const write = writer.write.bind(audit)
        writer.write = async (line: object, safe: boolean): Promise<string | undefined> => {
            if (!safe) await sleep(20)
            return write(line, safe)
        }
        for (let index: number = 0; index < 50; index++) audit.record({action: 'kube.write', result: 200, session: session('dora', 'administrator'), target: `${index}`})
        const begun: number = performance.now()
        await Promise.all((['administrator', 'operator'] as Role[]).map((role: Role): Promise<void> => audit.confirm({action: 'kube.secret.read', result: 200, session: session('erna', role), target: role})))
        assert.ok(performance.now() - begun < 500)
        assert.strictEqual(count({name: 'erna'}), 2)
        assert.ok(count({name: 'dora'}) < 50)
        await audit.written()
        assert.strictEqual(count({name: 'dora'}), 50)
        writer.write = write
    })

    it('counts what is done to one object again and again', async (): Promise<void> => {
        for (let index: number = 0; index < 100; index++) audit.record({action: 'kube.write', result: 200, session: session('carl', 'administrator'), target: '/api/v1/namespaces/shop/pods/web', params: {method: 'PATCH'}})
        audit.record({action: 'kube.write', result: 200, session: session('carl', 'administrator'), target: '/api/v1/namespaces/shop/pods/web', params: {method: 'DELETE'}})
        await settle()
        assert.strictEqual(count({name: 'carl', method: 'PATCH', target: '/api/v1/namespaces/shop/pods/web', more: 40}), 1)
        assert.strictEqual(count({name: 'carl', method: 'DELETE'}), 1, 'what is done in between is not hidden')
    })

    it('has everything that was done', async (): Promise<void> => {
        for (let index: number = 0; index < 300; index++) {
            audit.record({action: 'kube.write', result: 200, session: session('alice', 'administrator'), target: `/api/v1/namespaces/shop/pods/${index}`})
            if (index % 50 === 49) await audit.written()
        }
        await settle()
        assert.strictEqual(count({action: 'kube.write', result: 200, name: 'alice'}), 300)
    })

    it('keeps room for those who may do more', async (): Promise<void> => {
        const noted = async (who: Session | undefined): Promise<boolean> => {
            const {size} = statSync(month)
            await audit.confirm({action: 'test', result: 'done', session: who}).catch((): void => undefined)
            return statSync(month).size > size
        }
        await audit.confirm({action: 'test', result: 'done', by: 'command'})
        const people: (Session | undefined)[] = [undefined, session('vic', 'viewer'), session('olga', 'operator'), session('alice', 'administrator')]
        for (const [percent, expected] of [[26, [false, true, true, true]], [51, [false, false, true, true]], [76, [false, false, false, true]]] as const) {
            truncateSync(month, Math.round(64 * 1024 * 1024 * percent / 100))
            const outcomes: boolean[] = []
            for (const who of people) outcomes.push(await noted(who))
            assert.deepStrictEqual(outcomes, expected, `${percent} %`)
            assert.strictEqual(audit.failure, undefined, 'nothing is broken')
        }
        //What the file does not take does not fill the log of the container either
        const logger = (audit as unknown as { log: { warn(...values: unknown[]): void, info(...values: unknown[]): void } }).log
        const [warn, info] = [mock.method(logger, 'warn', (): void => undefined), mock.method(logger, 'info', (): void => undefined)]
        for (let index: number = 0; index < 1000; index++) audit.record({action: 'kube.write', result: 200, session: session('olga', 'operator'), target: `/api/v1/namespaces/blog/pods/${index}`})
        await settle()
        const shown: number = warn.mock.callCount() + info.mock.callCount()
        warn.mock.restore()
        info.mock.restore()
        assert.ok(shown > 0 && shown < 70, `${shown} lines`)
        await assert.rejects(audit.confirm({action: 'kube.secret.read', result: 200, session: session('olga', 'operator')}), /no more room/)
    })

    it('has an end, which is reported', async (): Promise<void> => {
        await audit.confirm({action: 'kube.exec.close', result: 101, by: 'command', params: {seconds: 5, action: 'not this one'}})
        const {time, ...last} = lines().at(-1)!
        assert.deepStrictEqual([typeof time, last], ['string', {seconds: 5, action: 'kube.exec.close', result: 101, by: 'command'}])
        truncateSync(month, 64 * 1024 * 1024)
        audit.record({action: 'not.written', result: 'done', by: 'command'})
        await audit.written()
        assert.match(String(audit.failure), /is full/)
        //What must not happen unnoticed does not happen
        await assert.rejects(audit.confirm({action: 'kube.secret.read', result: 200, by: 'command', target: '/api/v1/namespaces/shop/secrets/db', params: {time: 'not this one'}}), /is full/)
        assert.strictEqual(statSync(month).size, 64 * 1024 * 1024)
    })
})
