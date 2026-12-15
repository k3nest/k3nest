import {registriesConfiguration, upstreamOf} from './imageCache.js'

/**
 * Where the image cache is and what it stands in for; none where there is no cache
 */
export interface CachePlace {
    registries: readonly string[]
    endpoint: string
}

const END: string = 'K3NEST_END'

/**
 * The file of a script, written only where it differs: the function put says whether it wrote
 */
const heredoc = (file: string, content: string): string => `put ${file} <<'${END}'\n${content.endsWith('\n') ? content : `${content}\n`}${END}`

/**
 * What a node needs beside k3s, as a script that root runs with sh: the image cache, and what Longhorn needs of the system (iSCSI,
 * and multipathd keeping away from its disks). It only adds and starts what is missing, so it may run at every start of the
 * supervisor (the user's decision, 2026-12-15): nothing is downloaded, k3s is not restarted. Its last line names what it changed
 * @param cache
 */
export function preparationScript(cache: CachePlace | undefined): string {
    const lines: string[] = [
        'set -eu',
        'changed=""',
        'note() { changed="$changed $1"; }',
        //Writes standard input to the file where it differs; a file that is there and the same is left as it is
        'put() { tmp=$(mktemp); cat > "$tmp"; if [ -f "$1" ] && cmp -s "$tmp" "$1"; then rm -f "$tmp"; return 1; fi; mkdir -p "$(dirname "$1")"; chmod 600 "$tmp"; mv "$tmp" "$1"; return 0; }'
    ]
    if (cache?.registries.length) {
        lines.push(`if ${heredoc('/etc/rancher/k3s/registries.yaml', registriesConfiguration(cache.registries, cache.endpoint))}\nthen note registries.yaml; fi`)
        //What k3s writes from it when it starts, for containerd to read now. Where k3s has written it, it is left alone
        for (const registry of cache.registries) {
            const file: string = `/var/lib/rancher/k3s/agent/etc/containerd/certs.d/${registry}/hosts.toml`
            const hosts: string = `server = "${upstreamOf(registry)}"\n\n[host."${cache.endpoint}"]\n  capabilities = ["pull", "resolve"]\n`
            lines.push(`if [ ! -f ${file} ]; then ${heredoc(file, hosts)}\nnote hosts.toml/${registry}; fi`)
        }
    }
    lines.push(
        //Longhorn reaches its volumes over iSCSI, on the node itself
        `if ${heredoc('/etc/modules-load.d/k3nest.conf', 'iscsi_tcp')}\nthen note modules-load; fi`,
        `if ! grep -q '^iscsi_tcp ' /proc/modules; then modprobe iscsi_tcp; note iscsi_tcp; fi`,
        'if ! systemctl is-enabled --quiet iscsid 2>/dev/null; then systemctl enable --quiet iscsid; note iscsid-enabled; fi',
        'if ! systemctl is-active --quiet iscsid; then systemctl start iscsid; note iscsid-started; fi',
        //Otherwise multipathd takes the disks of Longhorn as its own, and they cannot be mounted
        `if ${heredoc('/etc/multipath/conf.d/k3nest.conf', 'blacklist {\n    devnode "^sd[a-z0-9]+"\n}')}\nthen note multipath; systemctl restart multipathd 2>/dev/null || true; fi`,
        'echo "changed:$changed"'
    )
    return `${lines.join('\n')}\n`
}

/**
 * What the script says it changed
 * @param output
 */
export function changedBy(output: string): string[] {
    return (output.match(/^changed:(.*)$/m)?.[1] ?? '').trim().split(/\s+/).filter(Boolean)
}
