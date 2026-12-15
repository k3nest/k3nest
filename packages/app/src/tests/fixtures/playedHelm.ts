import {chmodSync, writeFileSync} from 'node:fs'
import path from 'node:path'

/**
 * A program in the place of helm. It writes down how it was called, and answers as helm 4.3.3 does: the texts are its own
 * @param directory
 * @returns its path, and the file with one call in each line
 */
export function playedHelm(directory: string): { program: string, calls: string } {
    const [program, calls]: string[] = [path.join(directory, 'helm.mjs'), path.join(directory, 'helm.calls')]
    writeFileSync(program, `#!${process.execPath}
import {appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs'
const args = process.argv.slice(2), input = readFileSync(0, 'utf8')
appendFileSync(${JSON.stringify(calls)}, JSON.stringify({args, input, env: process.env, pid: process.pid}) + '\\n')
const say = (text) => process.stdout.write(typeof text === 'string' ? text : JSON.stringify(text))
const fail = (text) => { process.stderr.write('level=WARN msg="something"\\nError: ' + text + '\\n'); process.exit(1) }
const [what, which] = args
const release = {revision: '2', updated: '2026-12-14T16:13:30.602107165Z', status: 'deployed', chart: 'cert-manager-v1.19.0', app_version: 'v1.19.0'}
if (what === 'list') say([{name: 'web', namespace: 'shop', ...release}, {name: 'certs', namespace: 'certs', ...release, status: 'pending-upgrade'}])
else if (which === 'held' && (what === 'history' || what === 'status')) setTimeout(() => say([]), 60000)
else if (what === 'history') which === 'gone' ? fail('release: not found') : say([{...release, revision: 1, status: 'superseded', description: 'Install complete'}, {...release, revision: 2, description: 'Upgrade complete'}])
else if (what === 'status') which === 'gone' ? fail('release: not found') : say({name: which, info: {notes: 'It runs.'}, config: {password: 'a-value'}, manifest: 'kind: Secret'})
else if (what === 'get') say(args[1] === 'values' ? 'password: a-value\\n' : 'kind: Secret\\n')
//The repositories written down, or one where there is no file
else if (what === 'repo' && which === 'list') {
    const file = process.env.HELM_CONFIG_HOME + '/repositories.yaml'
    say(existsSync(file) ? [...readFileSync(file, 'utf8').matchAll(/- name: (\\S+)\\n {2}url: (\\S+)/g)].map(([, name, url]) => ({name, url})) : [{name: 'jetstack', url: 'https://charts.example'}])
}
else if (what === 'repo' && which === 'update' && args[2] === 'gone') fail('failed to update the following repositories: [https://gone.example]')
else if (what === 'repo' && which === 'update') {
    for (const name of args.slice(2)) {
        mkdirSync(process.env.HELM_CACHE_HOME + '/repository', {recursive: true})
        writeFileSync(process.env.HELM_CACHE_HOME + '/repository/' + name + '-index.yaml', 'apiVersion: v1\\n')
    }
    say('Update Complete. Happy Helming!')
}
else if (what === 'repo' && which === 'add') args[2] === 'bad' ? fail('looks like "https://bad.example" is not a valid chart repository or cannot be reached: no such host') : say('"x" has been added to your repositories')
else if (what === 'search') say([{name: 'jetstack/cert-manager', version: 'v1.19.0', app_version: 'v1.19.0', description: 'Certificates'}, {name: 'jetstack/cert-manager-csi', version: '0.1.0', app_version: '', description: ''}])
else if (what === 'show' && which === 'chart') say('apiVersion: v2\\nappVersion: v3.7.19\\nname: traefik\\n')
else if (what === 'show') say(which === 'values' ? '# How many\\nreplicas: 1\\n' : '# cert-manager')
else if (args.includes('--dry-run=server')) say({manifest: 'kind: Deployment', info: {notes: 'Then'}, config: {password: 'a-value'}})
else if (which === 'conflict' && !args.includes('--force-conflicts')) fail('UPGRADE FAILED: conflict occurred while applying object shop/web apps/v1, Kind=Deployment: Apply failed with 1 conflict: conflict with "k3nest" using apps/v1: .spec.template.spec.containers[name="web"].image')
else if (which === 'slow') setTimeout(() => say({}), 60000)
else say({})
`)
    chmodSync(program, 0o755)
    return {program: program, calls: calls}
}
