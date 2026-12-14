import type {KubeObject} from 'shared/health'

/**
 * The name of a namespace. It may begin with a digit
 */
export const NAMESPACE: RegExp = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/

export const namespaceObject = (name: string): KubeObject => ({apiVersion: 'v1', kind: 'Namespace', metadata: {name}}) as KubeObject
