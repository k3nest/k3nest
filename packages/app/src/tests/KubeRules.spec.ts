import {describe, it} from 'node:test'
import assert from 'node:assert'
import {createServer} from 'node:http'
import type {AddressInfo} from 'node:net'
import {request} from 'node:http'
import type {Role} from 'shared'
import type {Identity} from 'shared/access'
import {impersonation, personOf} from '../lib/kube/headers.js'
import {readKubeconfig} from '../lib/kube/kubeconfig.js'
import {Lines} from '../lib/kube/lines.js'
import {kubeCall, kubeChannel, kubeDownload, kubeWatch} from '../lib/kube/path.js'
import {LAYER_LABEL} from 'shared/health'
import {isOpenToOperators, OPERATORS_LABEL} from '../lib/kube/roles.js'

const identity = (name: string, role: Role = 'viewer'): Identity => ({id: '6b1c2d3e-0000-4000-8000-000000000001', name: name, displayName: name, role: role, emergency: false})

const refused = (errno: string, calls: [string, () => unknown][]): void => {
    for (const [name, call] of calls) assert.throws(call, {errno: errno}, name)
}

describe('The paths of Kubernetes', (): void => {

    it('are passed on when they are harmless, encoded again', (): void => {
        const paths: Record<string, string> = {
            '/api/v1/namespaces/shop/pods?limit=500': '/api/v1/namespaces/shop/pods?limit=500',
            '/api/v1/pods?fieldSelector=status.phase!%3DSucceeded&limit=500': '/api/v1/pods?fieldSelector=status.phase%21%3DSucceeded&limit=500',
            '/apis/rbac.authorization.k8s.io/v1/clusterroles/system:node': '/apis/rbac.authorization.k8s.io/v1/clusterroles/system%3Anode',
            '/apis/apps/v1/namespaces/shop/deployments/w%65b': '/apis/apps/v1/namespaces/shop/deployments/web',
            '/api/v1/namespaces/shop': '/api/v1/namespaces/shop',
            '/api/v1/namespaces/shop/status': '/api/v1/namespaces/shop/status',
            '/api/v1/namespaces/shop/pods/web/log?tailLines=100&container=web': '/api/v1/namespaces/shop/pods/web/log?tailLines=100&container=web',
            '/api/v1/namespaces/shop/pods/web/log?follow=false': '/api/v1/namespaces/shop/pods/web/log?follow=false',
            '/openapi/v3/apis/apps/v1?hash=AB12': '/openapi/v3/apis/apps/v1?hash=AB12',
            '/apis': '/apis',
            '/apis/apps/v1': '/apis/apps/v1',
            '/version': '/version'
        }
        for (const [path, sent] of Object.entries(paths)) assert.strictEqual(kubeCall('GET', path).url, sent)
    })

    it('are refused when they could be read in two ways, or lead out of the API', (): void => {
        refused('E_KUBE_PATH', [
            '/api/v1/../../metrics', '/api/v1/%2e%2e/secrets', '/api//v1/pods', '/api/v1/pods/', '/api/v1/pods/a%2fb', '/api/v1/pods/a%252fb', '/api/v1/pods/a\\b', '/api/v1/pods/a%5cb',
            '/api/v1/pods/a%00', '/api/v1/pods/%ff', '/api/v1/pods/a%0d%0aX: y', '/metrics', '/logs', '/debug/pprof', '/openapi/v2', '/version/x', '/', 'api/v1/pods', '/api/v1/pods?a?b', '/api/v1/pods#x',
            '/api/v1/watch/pods', '/api/v1/proxy/nodes/node1', '/apis/apps/v1/watch/deployments', `/api/v1/pods/${'a'.repeat(9000)}`,
            '/api/v1/namespaces/shop/pods/web/log/more'
        ].map((path: string): [string, () => unknown] => [path, (): unknown => kubeCall('GET', path)]))
    })

    it('never reach into a workload through proxy, whatever the method', (): void => {
        for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) refused('E_KUBE_PATH', [
            '/api/v1/namespaces/shop/pods/web/proxy', '/api/v1/namespaces/shop/services/web/proxy', '/api/v1/nodes/node1/proxy', '/api/v1/nodes/node1/%70roxy'
        ].map((path: string): [string, () => unknown] => [path, (): unknown => kubeCall(method, path)]))
        refused('E_KUBE_PATH', [['below it', (): unknown => kubeCall('GET', '/api/v1/namespaces/shop/services/web/proxy/admin/')]])
    })

    it('need a ticket for what stays open', (): void => {
        refused('E_KUBE_TICKET', [
            '/api/v1/namespaces/shop/pods/web/exec?command=sh', '/api/v1/namespaces/shop/pods/web/attach', '/api/v1/namespaces/shop/pods/web/portforward',
            //The API server takes everything for true but false and 0, the empty text too
            '/api/v1/namespaces/shop/pods/web/log?follow=true', '/api/v1/namespaces/shop/pods/web/log?follow=', '/api/v1/namespaces/shop/pods/web/log?follow=T',
            '/api/v1/pods?watch=1', '/api/v1/pods?watch', '/api/v1/pods?watch=true'
        ].map((path: string): [string, () => unknown] => [path, (): unknown => kubeCall('GET', path)]))
    })

    it('carry only the parameters that are known, each once', (): void => {
        refused('E_KUBE_QUERY', [
            ['unknown', (): unknown => kubeCall('GET', '/api/v1/pods?surprise=1')],
            ['twice', (): unknown => kubeCall('GET', '/api/v1/pods?limit=1&limit=2')],
            ['for another method', (): unknown => kubeCall('PUT', '/api/v1/namespaces/shop/pods/web?limit=1')],
            ['in a path to follow', (): unknown => kubeWatch('/api/v1/pods?limit=1', {from: '1'})],
            ['a version that is none', (): unknown => kubeWatch('/api/v1/pods', {from: '1&timeoutSeconds=1'})]
        ])
        assert.strictEqual(kubeCall('PATCH', '/apis/apps/v1/namespaces/shop/deployments/web?dryRun=All&fieldManager=k3nest').query.get('dryRun'), 'All')
    })

    it('delete one object at a time', (): void => {
        refused('E_KUBE_METHOD', [
            ['all', (): unknown => kubeCall('DELETE', '/api/v1/namespaces/shop/pods')],
            ['HEAD', (): unknown => kubeCall('HEAD', '/api/v1/pods')],
            ['writing to a description', (): unknown => kubeCall('POST', '/apis')]
        ])
        assert.strictEqual(kubeCall('DELETE', '/api/v1/namespaces/shop/pods/web').resource!.name, 'web')
    })

    it('give Secrets as a table without objects', (): void => {
        for (const path of ['/api/v1/namespaces/shop/secrets', '/api/v1/namespaces/shop/secrets?includeObject=Object', '/api/v1/namespaces/shop/%73ecrets?limit=5']) {
            const call = kubeCall('GET', path)
            assert.deepStrictEqual([call.secrets, call.query.get('includeObject')], ['list', 'None'])
            assert.match(call.url, /includeObject=None/)
            assert.doesNotMatch(call.url, /Object=Object/)
        }
        const watch = kubeWatch('/api/v1/namespaces/shop/secrets', {from: '7', includeObject: 'Object'})
        assert.deepStrictEqual([watch.secrets, watch.query.get('includeObject')], ['list', 'None'])
        assert.strictEqual(kubeCall('GET', '/api/v1/namespaces/shop/secrets/db').secrets, 'one')
        refused('E_SECRETS_NAMESPACE', [
            ['all of them', (): unknown => kubeCall('GET', '/api/v1/secrets')],
            ['followed', (): unknown => kubeWatch('/api/v1/secrets', {from: '7'})]
        ])
        //Something else by the same name
        assert.strictEqual(kubeCall('GET', '/apis/example.com/v1/namespaces/shop/secrets').secrets, undefined)
    })

    it('follow lists only, with a query of our own', (): void => {
        const {url} = kubeWatch('/apis/apps/v1/deployments', {from: '48211', labelSelector: 'app=web&watch=0'})
        assert.deepStrictEqual(Object.fromEntries(new URL(url, 'http://x').searchParams), {watch: '1', allowWatchBookmarks: 'true', resourceVersion: '48211', labelSelector: 'app=web&watch=0'})
        refused('E_KUBE_PATH', ['/api/v1/namespaces/shop/pods/web', '/api/v1/namespaces/shop/pods/web/log', '/version', '/api/v1/nodes/node1/proxy'].map((path: string): [string, () => unknown] => [path, (): unknown => kubeWatch(path, {from: '1'})]))
    })

    it('give tickets for terminals and logs of pods only', (): void => {
        const terminal = kubeChannel('/api/v1/namespaces/shop/pods/web/exec?command=sh&command=-c&command=ls&tty=true&stdin=true&stdout=true')
        assert.deepStrictEqual([terminal.kind, terminal.query.getAll('command')], ['exec', ['sh', '-c', 'ls']])
        assert.strictEqual(kubeChannel('/api/v1/namespaces/shop/pods/web/log?follow=true').kind, 'log')
        refused('E_KUBE_PATH', [
            '/api/v1/namespaces/shop/pods/web/portforward?ports=1', '/api/v1/namespaces/shop/pods/web', '/api/v1/pods', '/apis/example.com/v1/namespaces/shop/pods/web/exec', '/api/v1/nodes/node1/exec', '/version'
        ].map((path: string): [string, () => unknown] => [path, (): unknown => kubeChannel(path)]))
        refused('E_KUBE_QUERY', [
            ['a command for attach', (): unknown => kubeChannel('/api/v1/namespaces/shop/pods/web/attach?command=sh')],
            ['a followed download', (): unknown => kubeDownload('/api/v1/namespaces/shop/pods/web/log?follow=true')]
        ])
        refused('E_KUBE_PATH', [['a terminal to download', (): unknown => kubeDownload('/api/v1/namespaces/shop/pods/web/exec')]])
    })
})

describe('The headers of a person', (): void => {

    it('arrive as one line for each group, with names of any script', async (): Promise<void> => {
        const server = createServer((incoming, response): void => void response.end(JSON.stringify(incoming.rawHeaders.map((text: string): string => Buffer.from(text, 'latin1').toString('utf8')))))
        await new Promise<void>((resolve: () => void): unknown => server.listen(0, '127.0.0.1', resolve))
        const raw: string[] = await new Promise((resolve: (raw: string[]) => void): unknown => request({
            port: (server.address() as AddressInfo).port,
            headers: impersonation({user: 'k3nest:用户', uid: 'u-1', groups: ['k3nest:viewers', 'k3nest:operators', 'k3nest:运维, a']})
        }, (response): unknown => response.setEncoding('utf8').on('data', (text: string): void => resolve(JSON.parse(text)))).end())
        server.close()
        const lines: string[] = raw.flatMap((name: string, index: number): string[] => index % 2 === 0 && name.startsWith('Impersonate-') ? [`${name}: ${raw[index + 1]}`] : [])
        assert.deepStrictEqual(lines, ['Impersonate-User: k3nest:用户', 'Impersonate-Group: k3nest:viewers', 'Impersonate-Group: k3nest:operators', 'Impersonate-Group: k3nest:运维, a', 'Impersonate-Uid: u-1'])
    })

    it('name nobody but persons of k3nest, with the group of the role alone', (): void => {
        assert.deepStrictEqual(personOf(identity('system:admin', 'administrator')), {user: 'k3nest:system:admin', uid: identity('x').id, groups: ['k3nest:administrators']})
        //Who came in by a one-time link, without an account
        assert.ok(impersonation(personOf({id: 'emergency', name: 'emergency', displayName: 'emergency', role: 'administrator', emergency: true})))
        //One person, however the letters are composed
        assert.strictEqual(personOf(identity('rené')).user, 'k3nest:rené')
        for (const name of ['', ' ', 'a\r\nImpersonate-Group: system:masters', 'a\u0000', 'a '.repeat(200)]) assert.throws((): unknown => impersonation(personOf(identity(name))), name)
        assert.throws((): unknown => impersonation({user: 'system:admin', groups: ['k3nest:viewers']}))
        assert.throws((): unknown => impersonation({user: 'k3nest:a', groups: ['system:masters']}))
        assert.throws((): unknown => impersonation({user: 'k3nest:a', groups: []}))
    })
})

describe('Lines', (): void => {

    it('are the same wherever the stream was cut', (): void => {
        const content: Buffer = Buffer.from('{"a":"用户"}\n\n{"b":2}\n{"c":"é"}\n{"rest')
        for (let size: number = 1; size <= content.length; size++) {
            const lines: Lines = new Lines(100)
            const found: string[] = []
            for (let start: number = 0; start < content.length; start += size) found.push(...lines.push(content.subarray(start, start + size)).map(String))
            assert.deepStrictEqual(found, ['{"a":"用户"}', '{"b":2}', '{"c":"é"}'])
        }
    })

    it('have a limit, also when they never end', (): void => {
        const lines: Lines = new Lines(10)
        assert.strictEqual(lines.push(Buffer.from('1234567890\n')).length, 1)
        lines.push(Buffer.from('12345678'))
        assert.throws((): unknown => lines.push(Buffer.from('901')), RangeError)
    })
})

describe('The kubeconfig', (): void => {

    it('is refused without giving away what it holds', (): void => {
        const secret: string = Buffer.from('not a certificate').toString('base64')
        assert.throws((): unknown => readKubeconfig(`    certificate-authority-data: ${secret}\n`), (error: Error): boolean => /certificate-authority-data/.test(error.message) && !error.message.includes(secret))
    })
})

describe('The namespaces open to operators', (): void => {

    it('are those an administrator opened, with the fence where it is asked for', (): void => {
        const open = (name: string, labels: Record<string, string>): boolean => isOpenToOperators({metadata: {name: name, labels: labels}})
        assert.ok(!open('shop', {}))
        assert.ok(open('shop', {'k3nest.dev/operators': 'open'}))
        assert.ok(!open('shop', {'k3nest.dev/operators': 'fenced'}))
        assert.ok(!open('shop', {'k3nest.dev/operators': 'fenced', 'pod-security.kubernetes.io/enforce': 'privileged'}))
        assert.ok(open('shop', {'k3nest.dev/operators': 'fenced', 'pod-security.kubernetes.io/enforce': 'baseline'}))
        //The account of the gateway lives there
        assert.ok(!open('kube-system', {'k3nest.dev/operators': 'open'}))
    })

    it('has one domain for the labels of k3nest', (): void => {
        for (const label of [OPERATORS_LABEL, LAYER_LABEL]) assert.match(label, /^k3nest\.dev\/[a-z]+$/)
    })
})
