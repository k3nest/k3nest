import {describe, it} from 'node:test'
import assert from 'node:assert/strict'
import type {NodeView} from 'shared'
import {waysOf} from '../credentials/ways.ts'

const node = (name: string, role: 'server' | 'agent', host?: string): NodeView => ({name, role, installation: 'installed', ...host ? {external: {host, port: 22, os: ''}} : {}}) as NodeView

describe('The ways to the API server', () => {
    it('go through the container to the virtual machines in it, and right to a machine elsewhere', () => {
        const through = {address: 'k3nest.lan:6443'}
        const ways = (...nodes: NodeView[]) => waysOf(nodes, 'k3nest.lan', 6443)
        assert.deepEqual(ways(node('node1', 'server'), node('cloud', 'agent', '203.0.113.9')), [through])
        assert.deepEqual(ways(node('node1', 'server'), node('cloud', 'server', '203.0.113.9')), [through, {server: 'cloud', address: '203.0.113.9:6443'}])
        //Every server is elsewhere: nothing has to go through k3nest
        assert.deepEqual(ways(node('node1', 'agent'), node('cloud', 'server', '203.0.113.9')), [{server: 'cloud', address: '203.0.113.9:6443'}, through])
    })
})
