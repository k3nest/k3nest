import assert from 'node:assert/strict'
import {describe, it} from 'node:test'
import {chartOf, HELM, type HelmRevision, isChart, isPending, lastGood} from '../helm/index.js'

describe('Helm', (): void => {
    it('takes as an argument only what looks like what it is', (): void => {
        const bad: string[] = ['', '-f', '--kube-token=x', '../a', '/etc/passwd', 'a b', 'a\nb', 'a;b', '$(id)', 'file:///etc/passwd']
        for (const [what, pattern] of Object.entries(HELM)) for (const text of bad) assert.ok(!pattern.test(text), `${what}: ${text}`)
        assert.ok(['web', 'a', 'cert-manager', `a${'b'.repeat(52)}`].every((name: string): boolean => HELM.release.test(name)))
        assert.ok(!['Web', 'web-', `a${'b'.repeat(53)}`, 'a.b'].some((name: string): boolean => HELM.release.test(name)))
        assert.ok(['https://charts.jetstack.io', 'http://nas.local:8080/charts/', 'https://a.example/x/y-1.0'].every((url: string): boolean => HELM.url.test(url)))
        assert.ok(!['https://me:secret@charts.example', 'https://a.example/?token=1', 'oci://a/b', 'https://-a'].some((url: string): boolean => HELM.url.test(url)))
        assert.ok(['jetstack/cert-manager', 'oci://ghcr.io/org/chart', 'oci://registry.local:5000/a/b/c'].every(isChart))
        assert.ok(!['cert-manager', 'jetstack/../x', './chart', 'oci://ghcr.io', 'oci://user:pw@ghcr.io/a', 'https://a/b.tgz', 'a/b/c'].some(isChart))
        assert.ok(['1.2.3', 'v1.19.0', '42.4.101+up42.4.1', '0.0.0-dev_1'].every((version: string): boolean => HELM.version.test(version)))
    })

    it('tells a chart from its version', (): void => {
        for (const [text, chart, version] of [['traefik-42.4.101+up42.4.1', 'traefik', '42.4.101+up42.4.1'], ['cert-manager-v1.19.0', 'cert-manager', 'v1.19.0'], ['gateway-api-crd-1.7.1', 'gateway-api-crd', '1.7.1'], ['k8s-1-tools-0.3.0', 'k8s-1-tools', '0.3.0'], ['odd', 'odd', '']]) {
            assert.deepStrictEqual(chartOf(text), {chart: chart, version: version}, text)
        }
    })

    it('knows the revision to go back to', (): void => {
        const of = (...states: HelmRevision['status'][]): HelmRevision[] => states.map((status: HelmRevision['status'], i: number): HelmRevision => ({revision: i + 1, status: status, updated: '', chart: 'a', version: '1'}))
        assert.strictEqual(lastGood(of('superseded', 'deployed', 'pending-upgrade'))?.revision, 2)
        assert.strictEqual(lastGood(of('superseded', 'failed', 'failed'))?.revision, 1)
        assert.strictEqual(lastGood(of('pending-install')), undefined)
        assert.deepStrictEqual((['deployed', 'pending-install', 'uninstalling', 'failed'] as const).map((status): boolean => isPending({status: status})), [false, true, true, false])
    })
})
