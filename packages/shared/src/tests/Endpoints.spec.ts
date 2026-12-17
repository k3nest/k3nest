import assert from 'node:assert'
import {describe, it} from 'node:test'
import {endpointsView, type EndpointView, type KubeObject} from '../health/index.js'

const slice = (...endpoints: object[]): KubeObject => ({metadata: {name: 'web-1'}, endpoints}) as unknown as KubeObject

const at = (address: string, name?: string, conditions: object = {ready: true}): object => ({addresses: [address], conditions, nodeName: 'node1', ...(name ? {targetRef: {kind: 'Pod', name}} : {})})

describe('what is behind a Service', (): void => {
    it('is told by the slices, those that are not ready first', (): void => {
        const {all, ready, mark} = endpointsView([slice(at('10.42.0.5', 'web-b'), at('10.42.0.4', 'web-a'), at('10.42.0.6', 'web-c', {ready: false}))])
        assert.deepStrictEqual([all.map(({pod, ready: is}: EndpointView): unknown[] => [pod, is]), ready, mark], [[['web-c', false], ['web-a', true], ['web-b', true]], 2, 'warning'])
        assert.deepStrictEqual(all[1], {address: '10.42.0.4', ready: true, node: 'node1', pod: 'web-a'})
    })

    it('is one pod, though it has an address of each kind, and none that is going', (): void => {
        assert.deepStrictEqual(endpointsView([slice(at('10.42.0.5', 'web-a')), slice(at('fd00::5', 'web-a')), slice(at('10.42.0.9', 'web-old', {ready: false, serving: true, terminating: true}))]).all.map(({address}: EndpointView): string => address), ['10.42.0.5'])
    })

    it('may be somebody outside, or nobody', (): void => {
        assert.deepStrictEqual(endpointsView([slice(at('192.0.2.7', undefined, {}))]).all, [{address: '192.0.2.7', ready: true, node: 'node1'}])
        assert.deepStrictEqual(endpointsView([]), {all: [], ready: 0, mark: 'failed'})
        assert.deepStrictEqual(endpointsView([{metadata: {name: 'empty'}, endpoints: null} as unknown as KubeObject]).all, [])
    })
})
