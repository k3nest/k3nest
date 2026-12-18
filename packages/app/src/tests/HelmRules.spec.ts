import {describe, it} from 'node:test'
import assert from 'node:assert'
import {parse} from 'yaml'
import type {HelmCode} from 'shared/helm'
import {
    aboutArguments, beforeArguments, bundledIn, bundledValues, causeOf, chartPartArguments, helmEnvironment, type HelmOrder, historyIn, installArguments, listArguments, OFFERED, releasesIn, repositoryArguments, withOffered, rollbackArguments, saidBy, searchArguments, uninstallArguments, upgradeArguments
} from '../lib/helm.js'

const ORDER: HelmOrder = {release: 'web', namespace: 'shop', chart: 'jetstack/cert-manager', version: 'v1.19.0', timeout: 10}

describe('What helm is called with', (): void => {
    it('installs, upgrades and goes back', (): void => {
        assert.deepStrictEqual(installArguments({...ORDER, createNamespace: true, undo: true}), ['install', 'web', 'jetstack/cert-manager', '--version', 'v1.19.0', '--namespace', 'shop', '--create-namespace', '--values', '-', '--output', 'json', '--wait', '--timeout', '10m', '--rollback-on-failure'])
        assert.deepStrictEqual(upgradeArguments({...ORDER, force: true}), ['upgrade', 'web', 'jetstack/cert-manager', '--version', 'v1.19.0', '--namespace', 'shop', '--reset-values', '--history-max', '10', '--values', '-', '--output', 'json', '--wait', '--timeout', '10m', '--force-conflicts'])
        assert.deepStrictEqual(installArguments({...ORDER, chart: {file: '/storage/helm/traefik.tgz'}}).slice(0, 4), ['install', 'web', '/storage/helm/traefik.tgz', '--namespace'])
        assert.deepStrictEqual(rollbackArguments({release: 'web', namespace: 'shop', revision: 3, timeout: 5}), ['rollback', 'web', '3', '--namespace', 'shop', '--wait', '--timeout', '5m', '--history-max', '10'])
        assert.deepStrictEqual(uninstallArguments({release: 'web', namespace: 'shop', timeout: 5}), ['uninstall', 'web', '--namespace', 'shop', '--wait', '--timeout', '5m'])
        //A trial changes nothing, and tells nothing of a Secret
        for (const args of [installArguments({...ORDER, trial: true}), upgradeArguments({...ORDER, trial: true, force: true})]) assert.ok(args.includes('--dry-run=server') && args.includes('--hide-secret') && !args.includes('--wait') && !args.includes('--force-conflicts'))
    })

    it('takes nothing for an argument that could be another one', (): void => {
        const bad: string[] = ['-x', '--kube-token=a', '../a', '/etc/passwd', 'a b', '']
        for (const text of bad) {
            for (const call of [
                (): unknown => installArguments({...ORDER, release: text}), (): unknown => installArguments({...ORDER, namespace: text}), (): unknown => installArguments({...ORDER, chart: text}), (): unknown => text && installArguments({...ORDER, version: text}),
                (): unknown => rollbackArguments({release: text, namespace: 'shop', revision: 1, timeout: 1}), (): unknown => uninstallArguments({release: 'web', namespace: text, timeout: 1}), (): unknown => aboutArguments('values', {release: text, namespace: 'shop'}),
                (): unknown => text && listArguments(text), (): unknown => searchArguments(text), (): unknown => chartPartArguments('readme', text), (): unknown => repositoryArguments.add(text, 'https://a.example'), (): unknown => repositoryArguments.add('a', text), (): unknown => repositoryArguments.remove(text)
            ]) if (text || !String(call).includes('text &&')) assert.throws(call, TypeError, `${JSON.stringify(text)}: ${call}`)
        }
    })

    it('has the token and the person in its environment, and nothing of the supervisor', (): void => {
        const env: Record<string, string> = helmEnvironment({directory: '/storage/helm', authority: '/storage/helm/cluster.crt'}, {server: 'https://10.89.0.11:6443', token: 't0ken', user: 'k3nest:alice', groups: ['k3nest:administrators']}, {
            HTTPS_PROXY: 'http://proxy:3128', NO_PROXY: 'nas.local', SECRET_OF_THE_SUPERVISOR: 'x', KUBECONFIG: '/storage/cluster/kubeconfig', HELM_KUBEASUSER: 'system:admin'
        })
        assert.deepStrictEqual([env.HELM_KUBEASUSER, env.HELM_KUBEASGROUPS, env.HELM_KUBETOKEN, env.KUBECONFIG, env.NO_PROXY, env.HTTPS_PROXY], ['k3nest:alice', 'k3nest:administrators', 't0ken', '/dev/null', 'nas.local,10.89.0.11', 'http://proxy:3128'])
        assert.ok(!('SECRET_OF_THE_SUPERVISOR' in env))
        //What does not touch the cluster has no way to it
        assert.ok(!Object.keys(helmEnvironment({directory: '/a', authority: '/b'}, undefined)).some((name: string): boolean => name.startsWith('HELM_KUBE')))
    })
})

describe('The repositories a cluster begins with', (): void => {
    const names = (text: string): string[] => ((parse(text) as { repositories: { name: string }[] }).repositories).map(({name}): string => name)

    it('are written down without the internet, in the file of helm 4', (): void => {
        const {text, added, offered} = withOffered(undefined, OFFERED, [])
        assert.deepStrictEqual(names(text!), ['jetstack', 'prometheus-community', 'grafana-community', 'cnpg', 'valkey', 'csi-driver-nfs', 'csi-driver-smb', 'longhorn', 'piraeus', 'metrics-server'])
        assert.deepStrictEqual(added, names(text!))
        assert.deepStrictEqual(offered, names(text!))
        assert.match(text!, /^repositories:\n- name: jetstack\n {2}url: https:\/\/charts\.jetstack\.io\n/m)
        assert.deepStrictEqual(repositoryArguments.update('cnpg'), ['repo', 'update', 'cnpg'])
        assert.throws((): string[] => repositoryArguments.update('-x'))
    })

    it('leave alone what is there, and add one only once', (): void => {
        //As helm 4.3.3 writes it, with a private repository
        const before: string = 'apiVersion: ""\ngenerated: "0001-01-01T00:00:00Z"\nrepositories:\n- caFile: ""\n  name: mine\n  password: pa55word\n  url: https://charts.example\n  username: me\n- name: jetstack\n  url: https://elsewhere.example\n'
        const {text, added, offered} = withOffered(before, OFFERED, ['cnpg'])
        //cnpg was removed after it had been added
        assert.deepStrictEqual(added, ['prometheus-community', 'grafana-community', 'valkey', 'csi-driver-nfs', 'csi-driver-smb', 'longhorn', 'piraeus', 'metrics-server'])
        assert.deepStrictEqual(names(text!), ['mine', 'jetstack', 'prometheus-community', 'grafana-community', 'valkey', 'csi-driver-nfs', 'csi-driver-smb', 'longhorn', 'piraeus', 'metrics-server'])
        assert.ok(text!.startsWith(before), 'what was there stays as it was')
        assert.deepStrictEqual(offered, ['cnpg', 'jetstack', 'prometheus-community', 'grafana-community', 'valkey', 'csi-driver-nfs', 'csi-driver-smb', 'longhorn', 'piraeus', 'metrics-server'])
        assert.deepStrictEqual(withOffered(text, OFFERED, offered), {added: [], offered: offered})
        //The file of helm after the last repository was removed
        assert.deepStrictEqual(names(withOffered('apiVersion: ""\nrepositories: []\n', [OFFERED[0]], []).text!), ['jetstack'])
        assert.throws((): unknown => withOffered('repositories: [', OFFERED, []), /cannot be read/)
    })
})

describe('The charts of k3s', (): void => {
    it('are found in the listing of its server', (): void => {
        const listing: string = '<a href="gateway-api-crd-1.7.1.tgz">x</a>\n<a href="traefik-42.4.101+up42.4.1.tgz">x</a>\n<a href="../etc/passwd">x</a><a href="-x-1.0.tgz">x</a><a href="charts/">x</a>'
        assert.deepStrictEqual(bundledIn(listing), [{name: 'gateway-api-crd', version: '1.7.1', path: '/static/charts/gateway-api-crd-1.7.1.tgz'}, {name: 'traefik', version: '42.4.101+up42.4.1', path: '/static/charts/traefik-42.4.101%2Bup42.4.1.tgz'}])
    })

    it('run with the image that is on the nodes', (): void => {
        const values: string = bundledValues('traefik', 'annotations:\n  a: b\napiVersion: v2\nappVersion: v3.7.19\nname: traefik\n')!
        assert.match(values, /repository: rancher\/mirrored-library-traefik\n {2}tag: "3\.7\.19"/)
        assert.strictEqual(bundledValues('traefik-crd', 'appVersion: v3.7.1'), undefined)
        //What a person gives counts more: it comes last
        assert.deepStrictEqual(installArguments({...ORDER, chart: {file: '/a.tgz', values: '/a.yaml'}}).slice(5, 9), ['--values', '/a.yaml', '--values', '-'])
        assert.deepStrictEqual(beforeArguments('traefik-crd', '/crd.tgz', {namespace: 'traefik', timeout: 10}).slice(0, 4), ['upgrade', 'traefik-crd', '/crd.tgz', '--install'])
    })
})

describe('What helm says', (): void => {
    it('is read as releases and revisions', (): void => {
        const raw = {revision: '1', updated: '2026-12-13T20:25:35Z', status: 'deployed', chart: 'traefik-42.4.101+up42.4.1', app_version: 'v3.7.19'}
        assert.deepStrictEqual(releasesIn(JSON.stringify([{name: 'b', namespace: 'x', ...raw}, {name: 'a', namespace: 'x', ...raw}])).map(({name, chart, version, revision, appVersion}): unknown[] => [name, chart, version, revision, appVersion]), [['a', 'traefik', '42.4.101+up42.4.1', 1, 'v3.7.19'], ['b', 'traefik', '42.4.101+up42.4.1', 1, 'v3.7.19']])
        assert.deepStrictEqual([releasesIn('[]'), releasesIn('null'), releasesIn('')], [[], [], []])
        assert.deepStrictEqual(historyIn(JSON.stringify([raw, {...raw, revision: 2, description: 'Upgrade complete'}])).map(({revision, description}): unknown[] => [revision, description]), [[2, 'Upgrade complete'], [1, undefined]])
    })

    it('has a code for what a person can do something about', (): void => {
        //As helm 4.3.3 said it
        const cases: [string, HelmCode][] = [
            ['UPGRADE FAILED: conflict occurred while applying object helmtry/tiny1 apps/v1, Kind=Deployment: Apply failed with 1 conflict: conflict with "k3nest" using apps/v1: .spec', 'E_HELM_CONFLICT'],
            ['list: failed to list: secrets is forbidden: User "victor" cannot list resource "secrets" in API group "" at the cluster scope', 'E_HELM_FORBIDDEN'],
            ['UPGRADE FAILED: another operation (install/upgrade/rollback) is in progress', 'E_HELM_PENDING'],
            ['release: not found', 'E_HELM_UNKNOWN'],
            ['INSTALLATION FAILED: unable to continue with install: IngressClass "traefik" in namespace "" exists and cannot be imported into the current release: invalid ownership metadata; annotation validation error', 'E_HELM_OWNED'],
            ['something nobody has seen', 'E_HELM_FAILED']
        ]
        for (const [said, code] of cases) assert.strictEqual(causeOf(said), code, said)
        assert.strictEqual(saidBy('level=WARN msg="upgrade failed" name=tiny1\nError: UPGRADE FAILED: a\nb\n'), 'UPGRADE FAILED: a\nb')
        assert.strictEqual(saidBy(`Error: ${'x'.repeat(9000)}`).length, 4000)
    })
})
