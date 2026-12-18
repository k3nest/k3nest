import {describe, it} from 'node:test'
import assert from 'node:assert'
import type {KubeObject} from '../health/index.js'
import {accountsBeyond, labelsOfLevel, levelOf, unfitIn, violationIn, warningsIn} from '../security/index.js'

describe('What the pods of a namespace may have of their node', (): void => {
    it('is what its label says', (): void => {
        const of = (labels?: Record<string, string>): string | undefined => levelOf({metadata: {name: 'shop', labels: labels}} as KubeObject)
        assert.deepStrictEqual([of(), of({a: 'b'}), of({'pod-security.kubernetes.io/warn': 'baseline'}), of(labelsOfLevel('baseline')), of(labelsOfLevel('privileged'))], [undefined, undefined, undefined, 'baseline', 'privileged'])
    })

    it('reads whom Kubernetes names in its warnings', (): void => {
        //As it was said by Kubernetes 1.37, several in one header as a browser gives them
        const header: string = '299 - "existing pods in namespace \\"kube-system\\" violate the new PodSecurity enforce level \\"baseline:latest\\"", 299 - "svclb-traefik-5cd8b78f-bvdrh (and 2 other pods): non-default capabilities, hostPort, forbidden sysctls", 299 - "agent: hostPath volumes"'
        assert.deepStrictEqual(unfitIn(warningsIn(header)), [
            {pod: 'svclb-traefik-5cd8b78f-bvdrh', others: 2, why: ['non-default capabilities', 'hostPort', 'forbidden sysctls']}, {pod: 'agent', others: 0, why: ['hostPath volumes']}
        ])
        assert.deepStrictEqual([unfitIn(warningsIn(null)), unfitIn(['unknown field "spec.x"'])], [[], []])
    })

    it('reads why a pod is refused, or would be', (): void => {
        assert.deepStrictEqual(violationIn('pods "x" is forbidden: violates PodSecurity "baseline:latest": hostPath volumes (volume "h")'), {level: 'baseline', what: ['hostPath volumes']})
        assert.deepStrictEqual(violationIn('would violate PodSecurity "baseline:latest": privileged (container "c" must not set securityContext.privileged=true), hostPort (containers "a", "b" use hostPorts 80, 443)'), {level: 'baseline', what: ['privileged', 'hostPort']})
        assert.deepStrictEqual(violationIn('would violate PodSecurity "restricted:v1.37": runAsNonRoot != true (pod or container "c" must set securityContext.runAsNonRoot=true)')?.level, 'restricted')
        assert.strictEqual(violationIn('pods "x" is forbidden: exceeded quota: team'), undefined)
    })

    it('finds the accounts that have more than their namespace', (): void => {
        const binding = (...subjects: object[]): KubeObject => ({metadata: {name: 'b'}, roleRef: {name: 'cluster-admin'}, subjects: subjects}) as unknown as KubeObject
        const all: KubeObject[] = [binding({kind: 'ServiceAccount', name: 'traefik', namespace: 'traefik'}), binding({kind: 'ServiceAccount', name: 'traefik', namespace: 'traefik'}, {kind: 'User', name: 'ada'}), binding({kind: 'Group', name: 'system:serviceaccounts:tools'}), binding()]
        assert.deepStrictEqual([accountsBeyond(all, 'traefik'), accountsBeyond(all, 'tools'), accountsBeyond(all, 'shop')], [['traefik'], ['*'], []])
    })
})
