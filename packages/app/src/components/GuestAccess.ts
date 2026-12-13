import {Component} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import {run} from '../lib/process.js'
import type {ClusterSpec} from './ClusterSpec.js'
import type {Secrets} from './Secrets.js'

/**
 * Runs commands in the guests. Over SSH for now; whatever replaces it only has to keep run()
 */
export class GuestAccess extends Component {
    @Inject('spec')
    protected readonly spec: ClusterSpec

    @Inject('secrets')
    protected readonly secrets: Secrets

    /**
     * Run a shell command in a node as the user ubuntu, who can use sudo, and return its output
     * @param index
     * @param command it appears in the error: never put a secret in it
     * @param signal
     */
    public async run(index: number, command: string, signal?: AbortSignal): Promise<string> {
        return run('ssh', [
            '-i', this.secrets.privateKeyFile,
            //The bridge is inside the container, and a node reset has a new host key
            '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null', '-o', 'LogLevel=ERROR',
            '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=5', '-o', 'ServerAliveInterval=5', '-o', 'ServerAliveCountMax=3',
            `ubuntu@${this.spec.nodeAddress(index)}`, command
        ], signal)
    }
}
