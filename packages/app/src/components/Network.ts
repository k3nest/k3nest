import {Component, type ILogger} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import {statSync} from 'node:fs'
import {readFile, writeFile} from 'node:fs/promises'
import {SetupException} from '../exceptions/SetupException.js'
import {BRIDGE} from '../lib/constants.js'
import {run, succeeds} from '../lib/process.js'
import type {ClusterSpec} from './ClusterSpec.js'

const IP_FORWARD: string = '/proc/sys/net/ipv4/ip_forward'

/**
 * The internal network, in the network namespace of the container: a bridge, a tap for each node, the way out through the
 * interface of the container, and the port of the Kubernetes API forwarded to node 1. It goes away with the namespace
 */
export class Network extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('spec')
    protected readonly spec: ClusterSpec

    /**
     * Create the bridge and the firewall rules. What exists already is replaced or kept, so it can run again
     */
    public async setup(): Promise<void> {
        if (!statSync('/dev/net/tun', {throwIfNoEntry: false})?.isCharacterDevice()) throw new SetupException('/dev/net/tun is missing: add --device /dev/net/tun')
        const iptables: string = await this.findIPTables()
        await succeeds('ip', ['link', 'del', BRIDGE])
        await run('ip', ['link', 'add', BRIDGE, 'type', 'bridge']).catch((error: Error): never => {
            throw new SetupException('The bridge cannot be created, add --cap-add NET_ADMIN: {reason}', {reason: error.message})
        })
        await run('ip', ['addr', 'add', `${this.spec.gateway}/24`, 'dev', BRIDGE])
        await run('ip', ['link', 'set', BRIDGE, 'up'])
        await this.enableForwarding()
        await this.addRule(iptables, ['POSTROUTING', '-s', `${this.spec.netPrefix}.0/24`, '!', '-o', BRIDGE, '-j', 'MASQUERADE'])
        //The replies return through the connection tracking: no other rule is needed
        const server: string = `${this.spec.nodeAddress(1)}:6443`
        await this.addRule(iptables, ['PREROUTING', '-p', 'tcp', '!', '-i', BRIDGE, '--dport', String(this.spec.apiPort), '-j', 'DNAT', '--to-destination', server])
        this.log.info('Network: %s %s/24, NAT with %s, port %d forwarded to %s', BRIDGE, this.spec.gateway, iptables, this.spec.apiPort, server)
    }

    /**
     * Create the tap of a node, attached to the bridge
     * @param index
     */
    public async createTap(index: number): Promise<void> {
        const tap: string = this.spec.nodeTap(index)
        await succeeds('ip', ['link', 'del', tap])
        await run('ip', ['tuntap', 'add', 'dev', tap, 'mode', 'tap'])
        await run('ip', ['link', 'set', tap, 'master', BRIDGE, 'up'])
    }

    /**
     * The iptables that works with the kernel of the host
     */
    protected async findIPTables(): Promise<string> {
        for (const command of ['iptables', 'iptables-legacy']) if (await succeeds(command, ['-t', 'nat', '-S'])) return command
        throw new SetupException('iptables does not work: add --cap-add NET_ADMIN')
    }

    protected async addRule(iptables: string, rule: string[]): Promise<void> {
        if (!await succeeds(iptables, ['-t', 'nat', '-C', ...rule])) await run(iptables, ['-t', 'nat', '-A', ...rule])
    }

    protected async enableForwarding(): Promise<void> {
        if ((await readFile(IP_FORWARD, 'utf8')).trim() === '1') return
        //Docker mounts /proc/sys read-only
        await writeFile(IP_FORWARD, '1').catch((): never => {
            throw new SetupException('IP forwarding is off and cannot be turned on: add --sysctl net.ipv4.ip_forward=1')
        })
    }
}
