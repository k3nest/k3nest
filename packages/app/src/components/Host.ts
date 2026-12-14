import {Component, type ILogger} from 'lakutata'
import {Inject} from 'lakutata/decorator/di'
import {existsSync} from 'node:fs'
import type {Architecture} from 'shared'
import {SetupException} from '../exceptions/SetupException.js'
import {type MachinePlan, planMachines} from '../lib/machine.js'
import type {ClusterSpec} from './ClusterSpec.js'

const HOST_ARCHITECTURES: Partial<Record<NodeJS.Architecture, Architecture>> = {x64: 'x86_64', arm64: 'aarch64'}

/**
 * What the container was given to run virtual machines with, and how they run on it
 */
export class Host extends Component {
    @Inject('log')
    protected readonly log: ILogger

    @Inject('spec')
    protected readonly spec: ClusterSpec

    #plan: MachinePlan | undefined

    /**
     * How the virtual machines run, found out once
     */
    public get plan(): MachinePlan {
        if (this.#plan) return this.#plan
        const architecture: Architecture | undefined = HOST_ARCHITECTURES[process.arch]
        if (!architecture) throw new SetupException('This host is {arch}: only x86_64 and arm64 are supported', {arch: process.arch})
        const plan: MachinePlan = planMachines(this.spec, {
            architecture: architecture,
            kvm: existsSync('/dev/kvm'),
            vhostNet: existsSync('/dev/vhost-net')
        })
        this.log.info('Guests: %s on a %s host, %s, vhost-net %s', plan.architecture, architecture, plan.kvm ? 'KVM' : 'TCG', plan.vhostNet ? 'on' : 'off')
        if (!plan.kvm) this.log.warn('KVM cannot be used: the guests run on TCG software emulation, much slower and for development only (%s)',
            plan.architecture === architecture ? 'add --device /dev/kvm' : `KVM needs ${architecture} guests on this host`)
        return this.#plan = plan
    }
}
