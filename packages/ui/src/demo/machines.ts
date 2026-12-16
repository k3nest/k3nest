import type {MachineIntroduction, Plan} from 'shared'
import {ApiError} from '../api/http'
import type {MachinesApi} from '../nodes/machines'

/**
 * Machines of the demonstration: one answers and is looked at, none is added
 */
export const demoMachines: MachinesApi = {
    introduce: async (host, port): Promise<MachineIntroduction> => ({host, port, algorithm: 'ssh-ed25519', key: 'AAAAC3NzaC1lZDI1NTE5AAAAIDemonstrationKeyOfAMachineThatIsNotThere0', fingerprint: 'SHA256:3m9NnV0yq1o4Yt0bXq3mU7m7cS2qQ0uDemonstration8'}),
    plan: async (order): Promise<Plan> => ({
        kind: 'node.join',
        hash: '0000000000000000',
        findings: [
            {code: 'MACHINE_NAME', level: 'ok', group: 'name', params: {name: order.name}},
            {code: 'MACHINE_OS', level: 'ok', group: 'machine', params: {os: 'Ubuntu 24.04.5 LTS'}},
            {code: 'MACHINE_ARCHITECTURE', level: 'ok', group: 'machine', params: {architecture: 'x86_64'}},
            {code: 'MACHINE_SIZE', level: 'ok', group: 'machine', params: {cpus: 4, memory: 7936}},
            {code: 'FILES_TO_DOWNLOAD_EXTERNAL', level: 'note', group: 'host', params: {version: 'v1.37.3+k3s1', architecture: 'x86_64'}},
            {code: 'MACHINE_TRUST', level: 'warning', group: 'machine'}
        ],
        steps: ['k3sFiles', 'access', 'copy', 'tailnet', 'install', 'waitReady', 'podTest', 'sync'],
        startable: true,
        confirm: 'simple'
    }),
    add: () => Promise.reject(new ApiError({code: 'E_FORBIDDEN'}, 403))
}
