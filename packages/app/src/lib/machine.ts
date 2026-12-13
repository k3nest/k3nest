import type {ClusterSpec} from '../components/ClusterSpec.js'
import {BRIDGE} from './constants.js'

export type Architecture = 'x86_64' | 'aarch64'

/**
 * Everything that depends on the architecture of the guests. Adding one means adding an entry here
 */
interface ArchitectureProfile {
    qemu: string
    machine: string
    /**
     * The architecture in the names of the Ubuntu cloud images
     */
    image: string
    /**
     * The UEFI images; without them QEMU boots with SeaBIOS
     */
    firmware?: { code: string, variables: string }
}

export const ARCHITECTURES: Record<Architecture, ArchitectureProfile> = {
    x86_64: {
        qemu: 'qemu-system-x86_64',
        machine: 'q35',
        image: 'amd64'
    },
    aarch64: {
        qemu: 'qemu-system-aarch64',
        //gic-version=max: an emulated GICv3 under TCG, the interrupt controller of the host under KVM
        machine: 'virt,gic-version=max',
        image: 'arm64',
        //Without Secure Boot. The variables are a template: each node writes to its own copy
        firmware: {code: '/usr/share/AAVMF/AAVMF_CODE.fd', variables: '/usr/share/AAVMF/AAVMF_VARS.fd'}
    }
}

export interface HostFacts {
    architecture: Architecture
    /**
     * Whether the container has /dev/kvm
     */
    kvm: boolean
    /**
     * Whether the container has /dev/vhost-net
     */
    vhostNet: boolean
}

/**
 * How the virtual machines run on this host
 */
export interface MachinePlan {
    architecture: Architecture
    /**
     * KVM, or else TCG: software emulation, much slower
     */
    kvm: boolean
    vhostNet: boolean
}

/**
 * Choose how the virtual machines run: KVM needs the guests to have the architecture of the host
 * @param spec
 * @param facts
 */
export function planMachines(spec: ClusterSpec, facts: HostFacts): MachinePlan {
    const architecture: Architecture = spec.guestArch ?? facts.architecture
    const kvm: boolean = facts.kvm && architecture === facts.architecture
    return {
        architecture: architecture,
        kvm: kvm,
        vhostNet: spec.vhost === 'auto' ? kvm && facts.vhostNet : spec.vhost === 'on'
    }
}

/**
 * The QEMU command line of a node, without the program
 * @param spec
 * @param plan
 * @param index the number of the node, from 1
 */
export function qemuArguments(spec: ClusterSpec, plan: MachinePlan, index: number): string[] {
    const {machine, firmware} = ARCHITECTURES[plan.architecture]
    const name: string = spec.nodeName(index)
    const directory: string = spec.nodeDirectory(index)
    return [
        '-name', name,
        '-machine', machine,
        ...(plan.kvm ? ['-accel', 'kvm', '-cpu', 'host'] : ['-accel', 'tcg,thread=multi', '-cpu', 'max']),
        ...(firmware ? [
            '-drive', `if=pflash,format=raw,unit=0,readonly=on,file=${firmware.code}`,
            '-drive', `if=pflash,format=raw,unit=1,file=${directory}/efivars.fd`
        ] : []),
        '-smp', String(spec.nodeCpus),
        '-m', String(spec.nodeMemory),
        '-drive', `file=${directory}/disk.qcow2,if=virtio,format=qcow2,discard=unmap`,
        '-netdev', `tap,id=net0,ifname=${spec.nodeTap(index)},script=no,downscript=no,vhost=${plan.vhostNet ? 'on' : 'off'}`,
        '-device', `virtio-net-pci,netdev=net0,mac=${spec.nodeMac(index)}`,
        //Tells cloud-init where its seed is. The trailing slash is required
        '-smbios', `type=1,serial=ds=nocloud;s=http://${spec.gateway}:${spec.seedPort}/${name}/`,
        '-display', 'none',
        '-monitor', 'none',
        '-serial', `file:${spec.serialLog(index)}`,
        '-qmp', `unix:${spec.runDirectory}/${name}.qmp,server=on,wait=off`,
        '-pidfile', `${spec.runDirectory}/${name}.pid`
    ]
}

/**
 * The dnsmasq command line, without the program: the DHCP, with a fixed lease for each node, and the DNS of the bridge
 * @param spec
 */
export function dnsmasqArguments(spec: ClusterSpec): string[] {
    return [
        '--keep-in-foreground', '--user=root',
        `--interface=${BRIDGE}`, '--bind-interfaces',
        '--dhcp-authoritative', `--dhcp-range=${spec.netPrefix}.100,${spec.netPrefix}.199,12h`,
        ...spec.indices.map((index: number): string => `--dhcp-host=${spec.nodeMac(index)},${spec.nodeName(index)},${spec.nodeAddress(index)},infinite`),
        `--dhcp-leasefile=${spec.runDirectory}/dnsmasq.leases`,
        `--domain=${spec.netDomain}`, `--local=/${spec.netDomain}/`, '--expand-hosts',
        '--log-dhcp', '--log-queries', `--log-facility=${spec.logDirectory}/dnsmasq.log`
    ]
}
