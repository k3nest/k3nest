import type {KubeObject} from 'shared/health'

/**
 * Who can have a claim at the same time: the pods of one node, of many, of many to read, or one pod
 */
export const MODES: readonly string[] = ['ReadWriteOnce', 'ReadWriteMany', 'ReadOnlyMany', 'ReadWriteOncePod']

const NAME: RegExp = /^[a-z0-9]([a-z0-9.-]{0,251}[a-z0-9])?$/

export const claimProblem = (name: string): 'required' | 'name' | undefined => NAME.test(name.trim()) ? undefined : name.trim() ? 'name' : 'required'

export const isDefaultClass = ({metadata}: KubeObject): boolean => metadata.annotations?.['storageclass.kubernetes.io/is-default-class'] === 'true'

/**
 * Whether a class can give what is asked for, as far as it is known. The one of k3s keeps everything on one node, and only
 * says so after the claim was made
 */
export const servesMode = ({provisioner}: KubeObject, mode: string): boolean => provisioner !== 'rancher.io/local-path' || mode === 'ReadWriteOnce' || mode === 'ReadWriteOncePod'

/**
 * @param storageClass empty: the default one of the cluster
 * @param size GiB
 */
export const claimObject = ({name, namespace, storageClass, mode, size}: { name: string, namespace: string, storageClass: string, mode: string, size: number }): KubeObject => ({
    apiVersion: 'v1', kind: 'PersistentVolumeClaim', metadata: {name: name.trim(), namespace},
    spec: {accessModes: [mode], ...storageClass ? {storageClassName: storageClass} : {}, resources: {requests: {storage: `${size}Gi`}}}
}) as KubeObject
