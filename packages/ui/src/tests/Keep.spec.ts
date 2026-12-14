import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import type {KubeObject} from 'shared/health'
import {changesBetween} from '../change/patch.ts'
import {decoded, encoded, entriesIn, entry, joined, keepFrom, keepObject, keepProblems, keptMap, newKeep, secretChanges, type Entry, type KeepDraft} from '../keep/model.ts'

const draft = (changes: Partial<KeepDraft>): KeepDraft => ({...newKeep('entries'), name: 'one', ...changes})

const plain = (entries: Entry[]): [string, string][] => entries.map(({name, value}: Entry) => [name, value])

const CERTIFICATE: string = '-----BEGIN CERTIFICATE-----\nMII=\n-----END CERTIFICATE-----\n'
const KEY: string = '-----BEGIN PRIVATE KEY-----\nMII=\n-----END PRIVATE KEY-----\n'

const secret = (type: string, data: Record<string, string>): KubeObject => ({apiVersion: 'v1', kind: 'Secret', type, metadata: {name: 'one', namespace: 'shop', uid: 'u', resourceVersion: '7'}, data})

describe('A new ConfigMap or Secret', () => {
    it('holds what was typed, and nothing for an empty line', () => {
        const entries: Entry[] = [entry(' app.conf ', 'a = 1\n  b\n'), entry(), entry('empty')]
        assert.deepEqual(keepObject('ConfigMap', 'shop', draft({entries})), {apiVersion: 'v1', kind: 'ConfigMap', metadata: {name: 'one', namespace: 'shop'}, data: {'app.conf': 'a = 1\n  b\n', empty: ''}})
        assert.deepEqual(keepObject('Secret', 'shop', draft({entries, fixed: true})), {apiVersion: 'v1', kind: 'Secret', metadata: {name: 'one', namespace: 'shop'}, immutable: true, type: 'Opaque', stringData: {'app.conf': 'a = 1\n  b\n', empty: ''}})
    })

    it('for a registry is what kubectl makes', () => {
        const {type, stringData} = keepObject('Secret', 'shop', draft({form: 'registry', server: ' registry.example:5000 ', user: 'müller', password: 'p:ä 密码 '}))
        assert.equal(type, 'kubernetes.io/dockerconfigjson')
        assert.deepEqual(JSON.parse(stringData['.dockerconfigjson']), {auths: {'registry.example:5000': {username: 'müller', password: 'p:ä 密码 ', auth: Buffer.from('müller:p:ä 密码 ').toString('base64')}}})
    })

    it('for a certificate has its two files', () => {
        const {type, stringData} = keepObject('Secret', 'shop', draft({form: 'tls', certificate: CERTIFICATE, secretKey: KEY}))
        assert.deepEqual([type, stringData], ['kubernetes.io/tls', {'tls.crt': CERTIFICATE, 'tls.key': KEY}])
    })

    it('says what cannot be sent', () => {
        assert.deepEqual(keepProblems(newKeep('entries')), {name: 'required'})
        assert.deepEqual(keepProblems(newKeep('registry')), {name: 'required', server: 'required', user: 'required', password: 'required'})
        assert.deepEqual(keepProblems(draft({form: 'tls', certificate: 'x'})), {certificate: 'pem', secretKey: 'required'})
        assert.deepEqual(keepProblems(draft({form: 'tls', certificate: CERTIFICATE, secretKey: KEY.replaceAll('PRIVATE', 'RSA PRIVATE')})), {})
        assert.deepEqual(keepProblems(draft({name: 'One'})), {name: 'name'})
        const entries: Entry[] = [entry('a'), entry('a'), entry('b c'), entry('', 'x'), entry('..'), entry('ok-._1')]
        assert.deepEqual(keepProblems(draft({entries})), {[`entry.${entries[1].key}`]: 'twice', [`entry.${entries[2].key}`]: 'key', [`entry.${entries[3].key}`]: 'required', [`entry.${entries[4].key}`]: 'key'})
        assert.deepEqual(keepProblems(draft({entries: [entry('a', '密'.repeat(350_000))]})), {size: 'large'})
    })
})

describe('The lines of a file', () => {
    it('become entries', () => {
        const text: string = '# a comment\n; another\n[section]\nmode = production\r\nurl=http://a/?b=c\nname: "shop "\nexport TOKEN=\'x\'\n\nempty=\nwords without a sign\n'
        assert.deepEqual(plain(entriesIn(text)), [['mode', 'production'], ['url', 'http://a/?b=c'], ['name', 'shop '], ['TOKEN', 'x'], ['empty', '']])
    })

    it('go among those that are there', () => {
        const binary: Entry = {...entry('b'), binary: 3}
        assert.deepEqual(joined([entry('a', '1'), entry(), binary], entriesIn('a=2\nb=text\nc=3')).map(({name, value, binary: size}: Entry) => [name, value, size]), [['a', '2', undefined], ['b', 'text', undefined], ['c', '3', undefined]])
    })
})

describe('One that is there', () => {
    it('is the same when nothing was changed', () => {
        for (const object of [
            {metadata: {name: 'one'}, data: {a: '1\n'}, binaryData: {b: '/wA='}}, {metadata: {name: 'one'}}, {metadata: {name: 'one'}, data: {}}, {metadata: {name: 'one'}, binaryData: {b: '/wA='}}, {metadata: {name: 'one', labels: {x: 'y'}}, immutable: false, data: {a: ''}}
        ] as KubeObject[]) assert.deepEqual(changesBetween(object, keptMap(object, keepFrom('ConfigMap', object))), [], JSON.stringify(object))
        const values: KubeObject = secret('Opaque', {a: encoded('密\n'), b: '/wA=', c: ''})
        assert.deepEqual(secretChanges(values, keepFrom('Secret', values)), {set: {}, drop: []})
    })

    it('changes where it was changed, and keeps what is no text', () => {
        const object: KubeObject = {metadata: {name: 'one'}, data: {a: '1', b: '2'}, binaryData: {c: '/wA=', d: '/wA='}}
        const fields: KeepDraft = keepFrom('ConfigMap', object)
        assert.deepEqual(fields.entries.map(({name, binary}: Entry) => [name, binary]), [['a', undefined], ['b', undefined], ['c', 2], ['d', 2]])
        const next: KeepDraft = {...fields, entries: [{...fields.entries[0], value: '3'}, fields.entries[2], entry('e', '5')]}
        assert.deepEqual(keptMap(object, next), {metadata: {name: 'one'}, data: {a: '3', e: '5'}, binaryData: {c: '/wA='}})
        const values: KubeObject = secret('Opaque', {a: encoded('1'), b: encoded('2'), c: '/wA=', d: '/wA='})
        const changed: KeepDraft = keepFrom('Secret', values)
        assert.deepEqual(secretChanges(values, {...changed, entries: [{...changed.entries[0], value: '3'}, changed.entries[2], entry('e', '5')]}), {set: {a: '3', e: '5'}, drop: ['b', 'd']})
    })

    it('is shown in the fields of its type, when these can show all of it', () => {
        const written = (auths: object, more: object = {}): KubeObject => secret('kubernetes.io/dockerconfigjson', {'.dockerconfigjson': encoded(JSON.stringify({auths, ...more}))})
        const {form, server, user, password} = keepFrom('Secret', written({'a.example': {auth: encoded('me:x:y')}}))
        assert.deepEqual([form, server, user, password], ['registry', 'a.example', 'me', 'x:y'])
        assert.equal(keepFrom('Secret', written({'a.example': {auth: ''}, 'b.example': {auth: ''}})).form, 'entries')
        assert.equal(keepFrom('Secret', written({'a.example': {identitytoken: 'x'}})).form, 'entries')
        assert.equal(keepFrom('Secret', written({'a.example': {auth: ''}}, {credHelpers: {}})).form, 'entries')
        assert.equal(keepFrom('Secret', secret('kubernetes.io/tls', {'tls.crt': encoded(CERTIFICATE), 'tls.key': encoded(KEY)})).form, 'tls')
        assert.equal(keepFrom('Secret', secret('kubernetes.io/tls', {'tls.crt': encoded(CERTIFICATE), 'tls.key': encoded(KEY), 'ca.crt': ''})).form, 'entries')
    })

    it('has text that comes back as it was', () => {
        for (const text of ['', 'a', '密码 \u{1f511}\r\n', '﻿bom']) assert.equal(decoded(encoded(text)), text)
        assert.equal(decoded('/wA='), undefined)
    })
})
