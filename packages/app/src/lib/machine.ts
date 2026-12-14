import type {Architecture} from 'shared'
import type {ClusterSpec} from '../components/ClusterSpec.js'
import {BRIDGE} from './constants.js'
import type {NodeRecord} from './nodes.js'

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
 * @param node
 */
export function qemuArguments(spec: ClusterSpec, plan: MachinePlan, {name, vm}: NodeRecord): string[] {
    const {machine, firmware} = ARCHITECTURES[plan.architecture]
    const directory: string = spec.nodeDirectory(name)
    return [
        '-name', name,
        '-machine', machine,
        ...(plan.kvm ? ['-accel', 'kvm', '-cpu', 'host'] : ['-accel', 'tcg,thread=multi', '-cpu', 'max']),
        ...(firmware ? [
            '-drive', `if=pflash,format=raw,unit=0,readonly=on,file=${firmware.code}`,
            '-drive', `if=pflash,format=raw,unit=1,file=${directory}/efivars.fd`
        ] : []),
        '-smp', String(vm.cpus),
        '-m', String(vm.memory),
        '-drive', `file=${directory}/disk.qcow2,if=virtio,format=qcow2,discard=unmap`,
        '-netdev', `tap,id=net0,ifname=${spec.nodeTap(vm.slot)},script=no,downscript=no,vhost=${plan.vhostNet ? 'on' : 'off'}`,
        '-device', `virtio-net-pci,netdev=net0,mac=${spec.nodeMac(vm.slot)}`,
        //Tells cloud-init where its seed is. The trailing slash is required
        '-smbios', `type=1,serial=ds=nocloud;s=http://${spec.gateway}:${spec.seedPort}/${name}/`,
        '-display', 'none',
        '-monitor', 'none',
        //A file rather than a socket: on arm64, a reader that does not keep up would freeze the whole machine, QMP included
        '-chardev', `file,id=serial0,path=${spec.serialLog(name)},input-path=${spec.serialInput(name)}`,
        '-serial', 'chardev:serial0',
        '-qmp', `unix:${spec.runDirectory}/${name}.qmp,server=on,wait=off`,
        '-pidfile', `${spec.runDirectory}/${name}.pid`
    ]
}

/**
 * The dnsmasq command line, without the program: the DHCP and the DNS of the bridge. It serves only the machines of its
 * hosts file, which it reads again on SIGHUP
 * @param spec
 */
export function dnsmasqArguments(spec: ClusterSpec): string[] {
    return [
        '--keep-in-foreground', '--user=root',
        `--interface=${BRIDGE}`, '--bind-interfaces',
        '--dhcp-authoritative', `--dhcp-range=${spec.netPrefix}.0,static,255.255.255.0,12h`,
        `--dhcp-hostsfile=${dnsmasqHostsFile(spec)}`,
        `--dhcp-leasefile=${spec.runDirectory}/dnsmasq.leases`,
        `--domain=${spec.netDomain}`, `--local=/${spec.netDomain}/`, '--expand-hosts',
        '--log-dhcp', '--log-queries', `--log-facility=${spec.logDirectory}/dnsmasq.log`
    ]
}

export function dnsmasqHostsFile(spec: ClusterSpec): string {
    return `${spec.runDirectory}/dnsmasq.hosts`
}

/**
 * The hosts file of dnsmasq: a fixed lease for each node
 * @param spec
 * @param nodes
 */
export function dnsmasqHosts(spec: ClusterSpec, nodes: readonly NodeRecord[]): string {
    return nodes.map(({name, vm}: NodeRecord): string => `${spec.nodeMac(vm.slot)},${name},${spec.nodeAddress(vm.slot)},infinite\n`).join('')
}
