import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import type {NodeView} from 'shared'
import type {KubeObject} from 'shared/health'
import {waysTo} from '../network/ways.ts'

const node = (name: string, address: string, more: Partial<NodeView> = {}): NodeView => ({name, kind: 'vm', address, ...more}) as NodeView

const NODES: NodeView[] = [
    node('node1', '10.89.0.11'), node('node2', '10.89.0.12', {lan: {address: '192.168.1.50', active: true}}), node('node3', '10.89.0.13', {lan: {address: '192.168.1.51', active: false}}),
    node('cloud', '100.64.0.5', {kind: 'external', external: {host: '203.0.113.7', port: 22, os: 'Ubuntu', tailnet: '100.64.0.5'}})
]

const service = (spec: object, addresses: string[] = []): KubeObject => ({metadata: {name: 'mqtt', namespace: 'iot'}, spec, status: {loadBalancer: addresses.length ? {ingress: addresses.map((ip: string) => ({ip}))} : {}}}) as unknown as KubeObject

const PORTS: object[] = [{name: 'mqtt', port: 1883, nodePort: 31883}, {name: 'mqtts', port: 8883, nodePort: 31884}]

describe('the ways to a Service', () => {
    it('are its name and its address inside of the cluster', () => {
        assert.deepEqual(waysTo(service({clusterIP: '10.43.0.9', ports: [{port: 80}]}), NODES), {inside: ['mqtt.iot.svc:80', '10.43.0.9:80'], outside: [], closed: [], waiting: false})
        assert.deepEqual(waysTo(service({clusterIP: 'None', ports: [{port: 80}]}), NODES).inside, ['mqtt.iot.svc:80'])
        assert.deepEqual(waysTo(service({type: 'ExternalName', externalName: 'db.example.org'}), NODES), {inside: ['mqtt.iot.svc'], outside: [{address: 'db.example.org'}], closed: [], waiting: false})
    })

    it('lead from outside to the nodes other devices can reach, never to an address in the container', () => {
        const {outside, closed, waiting} = waysTo(service({type: 'LoadBalancer', clusterIP: '10.43.0.9', ports: PORTS}, ['10.89.0.11', '10.89.0.12', '10.89.0.13', '100.64.0.5']), NODES)
        assert.deepEqual(outside, [{address: '192.168.1.50:1883', node: 'node2'}, {address: '192.168.1.50:8883', node: 'node2'}, {address: '203.0.113.7:1883', node: 'cloud'}, {address: '203.0.113.7:8883', node: 'cloud'}])
        assert.deepEqual([closed, waiting], [['node1', 'node3'], false])
    })

    it('are the ports of the nodes for a NodePort', () => {
        assert.deepEqual(waysTo(service({type: 'NodePort', clusterIP: '10.43.0.9', ports: PORTS.slice(0, 1)}), NODES).outside.map(({address}) => address), ['192.168.1.50:31883', '203.0.113.7:31883'])
    })

    it('are what a balancer of somebody else says, and nothing until it does', () => {
        assert.deepEqual(waysTo(service({type: 'LoadBalancer', ports: PORTS.slice(0, 1)}, ['198.51.100.4', '2001:db8::4']), []).outside, [{address: '198.51.100.4:1883'}, {address: '[2001:db8::4]:1883'}])
        assert.equal(waysTo(service({type: 'LoadBalancer', ports: PORTS}), NODES).waiting, true)
        //Only where k3s has opened the port
        assert.deepEqual(waysTo(service({type: 'LoadBalancer', ports: PORTS.slice(0, 1)}, ['100.64.0.5']), NODES), {inside: ['mqtt.iot.svc:1883'], outside: [{address: '203.0.113.7:1883', node: 'cloud'}], closed: [], waiting: false})
    })
})

describe('the host of the container', () => {
    const host = {name: 'k3nest.lan', http: 8080, https: 8443}

    it('leads to the ports 80 and 443 of the nodes, and to no others', () => {
        const ways = (ports: object[], type: string = 'LoadBalancer') => waysTo(service({type, ports}, ['10.89.0.11']), [NODES[0]], host).outside
        assert.deepEqual(ways([{port: 80}, {port: 443}]), [{address: 'k3nest.lan:8080', host: true}, {address: 'k3nest.lan:8443', host: true}])
        assert.deepEqual([ways([{port: 880}]), ways([{port: 443, protocol: 'UDP'}]), ways([{port: 80, nodePort: 30080}], 'NodePort')], [[], [], []])
    })
})
