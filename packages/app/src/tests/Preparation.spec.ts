import {describe, it} from 'node:test'
import assert from 'node:assert'
import {spawnSync} from 'node:child_process'
import {changedBy, preparationScript} from '../lib/preparation.js'

const CACHE = {registries: ['docker.io', 'quay.io'], endpoint: 'http://10.89.0.1:5000'}

describe('What a node gets beside k3s', (): void => {
    it('is a script that sh reads', (): void => {
        for (const script of [preparationScript(CACHE), preparationScript(undefined)]) {
            const checked = spawnSync('sh', ['-n'], {input: script, encoding: 'utf8'})
            assert.strictEqual(checked.status, 0, checked.stderr)
        }
    })

    it('tells k3s and containerd of the image cache, with the registry behind it', (): void => {
        const script: string = preparationScript(CACHE)
        assert.match(script, /put \/etc\/rancher\/k3s\/registries\.yaml <<'K3NEST_END'\nmirrors:\n {2}"docker\.io":\n {4}endpoint:\n {6}- "http:\/\/10\.89\.0\.1:5000"\n/)
        assert.match(script, /certs\.d\/docker\.io\/hosts\.toml <<'K3NEST_END'\nserver = "https:\/\/registry-1\.docker\.io"\n\n\[host\."http:\/\/10\.89\.0\.1:5000"\]\n {2}capabilities = \["pull", "resolve"\]\n/)
        assert.match(script, /if \[ ! -f \/var\/lib\/rancher\/k3s\/agent\/etc\/containerd\/certs\.d\/quay\.io\/hosts\.toml \]/, 'what k3s wrote is left alone')
        assert.doesNotMatch(preparationScript(undefined), /registries\.yaml|certs\.d/, 'no cache, nothing of it')
    })

    it('gives Longhorn what it needs, without downloading or restarting k3s', (): void => {
        const script: string = preparationScript(CACHE)
        for (const wanted of ['modprobe iscsi_tcp', 'systemctl enable --quiet iscsid', 'systemctl start iscsid', 'devnode "^sd[a-z0-9]+"', '/etc/modules-load.d/k3nest.conf']) assert.ok(script.includes(wanted), wanted)
        assert.doesNotMatch(script, /apt|curl|wget|k3s-agent|systemctl (restart|stop) k3s/)
    })

    it('says what it changed', (): void => {
        assert.deepStrictEqual(changedBy('changed: registries.yaml iscsid-started\n'), ['registries.yaml', 'iscsid-started'])
        assert.deepStrictEqual(changedBy('changed:\n'), [])
        assert.deepStrictEqual(changedBy(''), [])
    })
})
