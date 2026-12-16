import {after, before, beforeEach, describe, it} from 'node:test'
import assert from 'node:assert'
import {execFile, type ExecFileException} from 'node:child_process'
import {createServer, type Server} from 'node:http'
import type {AddressInfo} from 'node:net'
import {fileURLToPath} from 'node:url'
import type {Operation, Plan} from 'shared'

const TOOL: string = fileURLToPath(new URL('../App.js', import.meta.url))

type Outcome = { code: number, stdout: string, stderr: string }

/**
 * Run the command
 * @param port the port of the control channel
 * @param args
 */
function k3nest(port: number, ...args: string[]): Promise<Outcome> {
    return new Promise((resolve: (outcome: Outcome) => void): void => {
        execFile(process.execPath, [TOOL, ...args], {env: {...process.env, CONTROL_PORT: String(port)}}, (error: ExecFileException | null, stdout: string, stderr: string): void => resolve({
            code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
            stdout: stdout,
            stderr: stderr
        }))
    })
}

describe('k3nest command', (): void => {
    const messages: Record<string, unknown>[] = []
    //What the supervisor says to each message, the first answer first; the last one is said again
    const answers: Record<string, unknown[]> = {}
    const supervisor: Server = createServer((request, response): void => {
        let body: string = ''
        request.setEncoding('utf8').on('data', (data: string): void => void (body += data)).on('end', (): void => {
            const message = JSON.parse(body) as Record<string, unknown>
            messages.push(message)
            const said: unknown[] = answers[message.cmd as string] ?? []
            response.setHeader('Content-Type', 'application/json')
            response.end(JSON.stringify({success: true, error: null, payload: said.length > 1 ? said.shift() : said[0]}))
        })
    })
    let port: number

    before(async (): Promise<void> => {
        await new Promise<void>((resolve: () => void): unknown => supervisor.listen(0, '127.0.0.1', resolve))
        port = (supervisor.address() as AddressInfo).port
    })

    after((): unknown => supervisor.close())

    beforeEach((): void => {
        messages.length = 0
        for (const name of Object.keys(answers)) delete answers[name]
    })

    const operation = (changes: Partial<Operation>): Operation => ({
        id: 'mxm2yxpwnl',
        kind: 'node.remove',
        node: 'node2',
        by: {kind: 'command'},
        state: 'running',
        steps: [{code: 'cordon', state: 'done'}, {code: 'drain', state: 'running', progress: {done: 1, total: 3, unit: 'pods'}}, {code: 'deleteDisk', state: 'pending', limit: true}],
        cancellable: true,
        createdAt: '2026-12-14T01:02:03.000Z',
        ...changes
    })

    const plan: Plan = {
        kind: 'node.remove',
        hash: 'abc',
        startable: true,
        confirm: 'typed',
        steps: ['cordon', 'drain', 'powerOff', 'leaveCluster', 'deleteDisk', 'forget'],
        findings: [
            {code: 'PODS_MOVE', level: 'note', group: 'pods', params: {count: 1}, items: [{name: 'web-1', namespace: 'shop'}]},
            {code: 'VOLUMES_LOST', level: 'loss', group: 'volumes', allow: 'localVolumes', params: {count: 1, node: 'node2'}, items: [{name: 'data', namespace: 'shop', detail: {code: 'VOLUME', params: {size: '64Mi', usedBy: 'db'}}}]},
            {code: 'SOMETHING_NEW', level: 'warning', group: 'pods', raw: 'what the supervisor said'}
        ]
    }

    it('prints the status of the supervisor', async (): Promise<void> => {
        answers.status = [{version: '1.2.3', mode: 'production', uptime: 5}]
        const {code, stdout, stderr} = await k3nest(port, 'status')
        assert.strictEqual(code, 0, stderr)
        assert.deepStrictEqual(JSON.parse(stdout), {version: '1.2.3', mode: 'production', uptime: 5})
        assert.deepStrictEqual(messages, [{cmd: 'status'}])
    })

    it('shows what removing a node would do, and does nothing', async (): Promise<void> => {
        answers['node.plan'] = [plan]
        const {code, stdout} = await k3nest(port, 'node', 'remove', 'node2')
        assert.strictEqual(code, 0)
        assert.match(stdout, /LOSS +the data of 1 volume\(s\) is lost: it is on the disk of node2 only {2}\[localVolumes]\n +shop\/data \(64Mi, used by: db\)/)
        //A code without words here
        assert.match(stdout, /WARNING +what the supervisor said/)
        assert.match(stdout, /no way back from here: delete the disk/)
        assert.match(stdout, /Nothing was done\. To do it: k3nest node remove node2 --yes --lose localVolumes\n/)
        assert.deepStrictEqual(messages, [{cmd: 'node.plan', name: 'node2', for: 'remove'}])
    })

    it('gives no order as long as a loss was not named', async (): Promise<void> => {
        answers['node.plan'] = [plan]
        const {code, stderr} = await k3nest(port, 'node', 'remove', 'node2', '--yes')
        assert.strictEqual(code, 1)
        assert.match(stderr, /not named: localVolumes/)
        assert.deepStrictEqual(messages.map(({cmd}): unknown => cmd), ['node.plan'])
    })

    it('removes a node with the plan that was shown, and follows it to the end', async (): Promise<void> => {
        answers['node.plan'] = [plan]
        answers['node.remove'] = [operation({})]
        answers.operation = [
            operation({}),
            operation({state: 'waiting', waitingFor: {code: 'WAIT_BUDGET', params: {pods: 'shop/web-1'}}, choices: ['continue', 'force', 'cancel']}),
            operation({state: 'succeeded', steps: [{code: 'cordon', state: 'done'}, {code: 'drain', state: 'done'}, {code: 'deleteDisk', state: 'done', limit: true}]})
        ]
        const {code, stdout} = await k3nest(port, 'node', 'remove', 'node2', '--yes', '--lose', 'localVolumes')
        assert.strictEqual(code, 0)
        assert.deepStrictEqual(messages[1], {cmd: 'node.remove', name: 'node2', plan: 'abc', allow: ['localVolumes'], confirm: 'node2'})
        assert.match(stdout, /node2: move the pods away \.\.\.\n/)
        assert.match(stdout, /do not allow these pods to be moved: shop\/web-1/)
        assert.match(stdout, /k3nest operation mxm2yxpwnl force/)
        assert.match(stdout, /node2: delete the disk: done\nnode2: done\n$/)
    })

    it('fails when the operation does, and says what can be done', async (): Promise<void> => {
        answers['node.start'] = [operation({kind: 'node.start'})]
        answers.operation = [operation({state: 'failed', error: {code: 'E_X', raw: 'it broke\nwith details'}, choices: ['retry', 'restore']})]
        const {code, stdout, stderr} = await k3nest(port, 'node', 'start', 'node2')
        assert.strictEqual(code, 1)
        assert.match(stdout, /node2: failed: it broke\n/)
        assert.match(stdout, /operation mxm2yxpwnl restore/)
        assert.match(stderr, /node2: failed/)
    })

    it('adds nodes, also without waiting for them', async (): Promise<void> => {
        answers['node.add.plan'] = [{...plan, findings: [{code: 'MEMORY_SHORT', level: 'blocker', group: 'host', params: {wanted: 9000}}], startable: false}]
        assert.match((await k3nest(port, 'node', 'add', '--memory', '8192')).stdout, /not enough memory: 9000 MiB wanted[\s\S]*It cannot be done\./)
        answers['node.add'] = [[operation({kind: 'node.add', node: 'node3'}), operation({kind: 'node.add', node: 'node4', id: 'mxm2yxpwnm'})]]
        messages.length = 0
        const {code, stdout} = await k3nest(port, 'node', 'add', '--count', '2', '--disk', '30G', '--role', 'server', '--force', '--yes', '--no-wait')
        assert.strictEqual(code, 0)
        assert.deepStrictEqual(messages[1], {cmd: 'node.add', disk: '30G', count: 2, role: 'server', force: true})
        assert.match(stdout, /node3: operation mxm2yxpwnl\nnode4: operation mxm2yxpwnm\n$/)
    })

    it('shows the nodes and the operations', async (): Promise<void> => {
        answers['node.list'] = [[{
            name: 'node2', kind: 'vm', role: 'agent', architecture: 'aarch64', address: '10.89.0.12', installation: 'failed', failure: {code: 'E_DISK_GONE'},
            machine: {state: 'stopped', cpus: 2, memory: 2048, disk: '20G'}, kubernetes: null, operation: null, can: {}
        }]]
        assert.match((await k3nest(port, 'node', 'list')).stdout, /node2 +agent +10\.89\.0\.12 +stopped +2 CPU, 2048 MiB, 20G +failed +unknown +its disk is gone/)
        answers.operations = [[operation({}), operation({node: 'node3', id: 'mxm2yxpwnm'})]]
        const {stdout} = await k3nest(port, 'operations', '--node', 'node2')
        assert.match(stdout, /mxm2yxpwnl +remove +node2 +running +move the pods away/)
        assert.doesNotMatch(stdout, /node3/)
        answers['operation.decide'] = [operation({state: 'cancelling'})]
        answers.operation = [operation({state: 'cancelled'})]
        messages.length = 0
        assert.strictEqual((await k3nest(port, 'operation', 'mxm2yxpwnl', 'cancel')).code, 0)
        assert.deepStrictEqual(messages[0], {cmd: 'operation.decide', id: 'mxm2yxpwnl', choice: 'cancel'})
        assert.notStrictEqual((await k3nest(port, 'operation', 'mxm2yxpwnl', 'destroy')).code, 0)
    })

    it('prints a one-time link with the certificate to expect', async (): Promise<void> => {
        answers['admin.link'] = [{url: 'https://localhost:8443/enter/#secret', expiresAt: new Date(Date.now() + 15 * 60000).toISOString(), local: true, certificate: 'AA:BB', authority: 'CC:DD'}]
        const {code, stdout, stderr} = await k3nest(port, 'admin', 'link')
        assert.strictEqual(code, 0, stderr)
        assert.strictEqual(stdout.split('\n')[0], 'https://localhost:8443/enter/#secret')
        assert.match(stdout, /once, within 15 minutes[\s\S]*localhost[\s\S]*AA:BB[\s\S]*CC:DD/)
        assert.deepStrictEqual(messages, [{cmd: 'admin.link'}])
    })

    it('asks for the accounts to be restored', async (): Promise<void> => {
        answers['admin.restoreAccounts'] = ['The accounts are restored']
        assert.strictEqual((await k3nest(port, 'admin', 'restore-accounts')).stdout, 'The accounts are restored\n')
        assert.deepStrictEqual(messages, [{cmd: 'admin.restoreAccounts'}])
    })

    it('fails when the supervisor does not answer', async (): Promise<void> => {
        //A port nothing listens on
        const {code, stdout, stderr} = await k3nest(1, 'status')
        assert.strictEqual(code, 1)
        assert.strictEqual(stdout, '')
        assert.match(stderr, /error/i)
    })
})
