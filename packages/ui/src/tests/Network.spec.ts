import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import type {KubeObject} from 'shared/health'
import {isUntaken, portsOf} from '../network/ports.ts'

const service = (name: string, ports: number[], address?: string, type: string = 'LoadBalancer'): KubeObject => ({metadata: {name, namespace: 'x'}, spec: {type, ports: ports.map((port: number) => ({port}))}, status: {loadBalancer: address ? {ingress: [{ip: address}]} : {}}}) as KubeObject

describe('the network of the cluster', () => {
    it('tells who has a port, and who waits for it', () => {
        assert.deepEqual(portsOf([service('waits', [80]), service('traefik', [443, 80], '10.89.0.11'), service('inside', [80], undefined, 'ClusterIP')]).map(({port, service: name, addresses}) => [port, name, addresses.length]), [[80, 'traefik', 1], [80, 'waits', 0], [443, 'traefik', 1]])
    })

    it('knows when nobody takes an Ingress', () => {
        const traefik = {metadata: {name: 'traefik', annotations: {'ingressclass.kubernetes.io/is-default-class': 'true'}}} as unknown as KubeObject
        const other = {metadata: {name: 'other'}} as KubeObject
        assert.deepEqual([isUntaken([traefik], ''), isUntaken([traefik], 'traefik'), isUntaken([traefik], 'nginx'), isUntaken([other], ''), isUntaken([], ''), isUntaken(undefined, '')], [false, false, true, true, true, false])
    })
})
