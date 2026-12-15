import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import type {KubeObject} from 'shared/health'
import {isGrave, proofOf, type Removal} from '../change/removal.ts'
import {claimObject, claimProblem, servesMode} from '../create/claim.ts'
import {alike, imageOrders, imageRows, isImage, type ImageRow} from '../images/model.ts'
import {few} from '../lib/few.ts'
import {KINDS} from '../data/kinds.ts'
import {object, template, web} from './workloads.ts'

describe('The images of several workloads', () => {
    const named = (name: string, metadata: object = {}): object => ({name, ...metadata})
    const rows: ImageRow[] = [
        ...imageRows('Deployment', [object('Deployment', {paused: true, template: template({containers: [web, {name: 'proxy', image: 'envoy:1'}], initContainers: [{name: 'first', image: web.image}]})}, named('web', {labels: {'app.kubernetes.io/managed-by': 'Helm'}}))]),
        ...imageRows('CronJob', [object('CronJob', {jobTemplate: {spec: {template: template({containers: [web]})}}}, named('night'))])
    ]

    it('are listed with those that run first, and with who else looks after them', () => {
        assert.deepEqual(rows.map(({key, image, paused, keeper}: ImageRow) => [key, image, paused, keeper?.by]), [
            ['Deployment/web/work/web', web.image, true, 'helm'], ['Deployment/web/work/proxy', 'envoy:1', true, 'helm'], ['Deployment/web/init/first', web.image, true, 'helm'], ['CronJob/night/work/web', web.image, false, undefined]
        ])
    })

    it('give one order for each workload that changes', () => {
        const typed = {'Deployment/web/work/web': ' new:2 ', 'Deployment/web/init/first': 'new:2', 'Deployment/web/work/proxy': 'envoy:1', 'CronJob/night/work/web': '  '}
        assert.deepEqual(imageOrders(rows, typed).map(({target, order}) => [target.name, order]), [['web', {what: 'image', images: [{container: 'web', init: false, from: web.image, to: 'new:2'}, {container: 'first', init: true, from: web.image, to: 'new:2'}]}]])
        assert.deepEqual(alike(rows[0], rows, typed).map(({key}: ImageRow) => key), ['CronJob/night/work/web'], 'the one that has it already is not asked for')
        assert.deepEqual(alike(rows[1], rows, typed), [])
        assert.deepEqual([isImage('a b'), isImage(' a:1 ')], [false, true])
    })
})

describe('What is deleted together', () => {
    const one = (kind: Removal['kind'], name: string): Removal => ({kind, name})

    it('has to be named or counted where more is lost than the object', () => {
        assert.deepEqual([proofOf([one(KINDS.services, 'a')]), proofOf([one(KINDS.claims, 'a')]), proofOf([one(KINDS.deployments, 'a'), one(KINDS.jobs, 'b')]), proofOf([one(KINDS.pods, 'a'), one(KINDS.pods, 'b')])], [undefined, 'a', '2', undefined])
        assert.equal(isGrave([]), false)
    })

    it('is done a few at a time', async () => {
        let [now, most]: number[] = [0, 0]
        const done: number[] = []
        await few(3, [1, 2, 3, 4, 5, 6, 7], async (one: number) => {
            most = Math.max(most, ++now)
            await new Promise((resolve) => setTimeout(resolve, 2))
            now--
            done.push(one)
        })
        assert.deepEqual([most, done.sort()], [3, [1, 2, 3, 4, 5, 6, 7]])
        await few(3, [], async () => assert.fail())
    })
})

describe('A claim for storage', () => {
    it('names a class only when one was chosen', () => {
        assert.deepEqual(claimObject({name: ' data ', namespace: 'shop', storageClass: '', mode: 'ReadWriteOnce', size: 5}), {apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: {name: 'data', namespace: 'shop'}, spec: {accessModes: ['ReadWriteOnce'], resources: {requests: {storage: '5Gi'}}}})
        assert.equal(claimObject({name: 'a', namespace: 'b', storageClass: 'fast', mode: 'ReadWriteMany', size: 1}).spec.storageClassName, 'fast')
        assert.deepEqual([claimProblem(''), claimProblem('A'), claimProblem('a.b')], ['required', 'name', undefined])
    })

    it('is not for several nodes where the class keeps it on one', () => {
        const local = {provisioner: 'rancher.io/local-path'} as unknown as KubeObject
        assert.deepEqual(['ReadWriteOnce', 'ReadWriteMany', 'ReadOnlyMany', 'ReadWriteOncePod'].map((mode: string) => servesMode(local, mode)), [true, false, false, true])
        assert.equal(servesMode({provisioner: 'nfs'} as unknown as KubeObject, 'ReadWriteMany'), true)
    })
})
