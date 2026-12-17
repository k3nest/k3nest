import type {NodeDuty, NodeRole, NodeView} from 'shared'

/**
 * What a node of a role does, as long as nothing else is known of it: new ones, and those there are while Kubernetes does not answer
 */
export const usualDuties = (role: NodeRole): readonly NodeDuty[] => role === 'server' ? ['controlPlane', 'etcd', 'workloads'] : ['workloads']

export const dutiesOfNode = ({role, kubernetes}: Pick<NodeView, 'role' | 'kubernetes'>): readonly NodeDuty[] => kubernetes?.duties ?? usualDuties(role)

/**
 * What a node will do in another role. Whether it takes workloads does not change with it
 */
export const dutiesIn = (node: Pick<NodeView, 'role' | 'kubernetes'>, role: NodeRole): readonly NodeDuty[] =>
    [...usualDuties(role).filter((duty: NodeDuty) => duty !== 'workloads'), ...dutiesOfNode(node).filter((duty: NodeDuty) => duty === 'workloads' || duty === 'tainted')]
