import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {DEFAULT_LAYER} from 'shared/health'
import {zh} from '../i18n/zh.ts'
import {finished, nameOfLayer, type Drawn} from '../overview/layers.ts'

describe('the layers', () => {
    it('are called as somebody named them, else in the language of the reader, else by their id', () => {
        const layers = [{id: 'web', name: '门户'}, {id: 'gateway'}, {id: 'layer-ab12c', name: '支付'}]
        assert.deepEqual(['web', 'gateway', 'layer-ab12c', 'billing'].map((id: string) => nameOfLayer(id, layers, zh)), ['门户', zh.layer.gateway, '支付', 'billing'])
        assert.equal(nameOfLayer('web', undefined, zh), zh.layer.web)
    })

    it('get an id from the name where a label can hold it, and no name that says nothing', () => {
        const {layers, ids} = finished([
            {id: 'web', name: zh.layer.web}, {id: 'gateway', name: ' 入口 '}, {id: 'layer-1', name: 'Billing Core', fresh: true}, {id: 'layer-2', name: '支付', fresh: true}, {id: 'layer-3', name: 'web', fresh: true}, {id: 'layer-4', name: 'other', fresh: true}
        ].map((one) => ({column: 'middle', ...one} as Drawn)), zh)
        assert.deepEqual(layers, [{id: 'web'}, {id: 'gateway', name: '入口'}, {id: 'billing-core', name: 'Billing Core'}, {id: 'layer-2', name: '支付'}, {id: 'layer-3', name: 'web'}, {id: 'layer-4', name: 'other'}])
        assert.equal(ids.get('layer-1'), 'billing-core')
    })

    it('say where they stand only when it is not where such a layer usually is', () => {
        const all: Drawn[] = (['left', 'middle', 'right'] as const).flatMap((column) => ['web', 'middleware', 'monitoring'].map((id: string) => ({id: `${id}`, name: zh.layer[id as 'web'], column})))
        assert.deepEqual(all.map((one: Drawn) => finished([one], zh).layers[0].column), ['left', 'left', undefined, undefined, 'middle', 'middle', 'right', undefined, 'right'])
    })

    it('have the icon somebody has chosen, and none otherwise', () => {
        const all: Drawn[] = [{id: 'web', name: zh.layer.web, column: 'middle', icon: 'globe'}, {id: DEFAULT_LAYER, name: '待归类', column: 'right', icon: undefined}]
        assert.deepEqual(finished(all, zh).layers, [{id: 'web', icon: 'globe'}, {id: DEFAULT_LAYER, name: '待归类', column: 'right'}])
    })
})
