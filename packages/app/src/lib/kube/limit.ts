import type {KubeObject} from 'shared/health'
import {labelsOfLevel, levelOf, LIMIT} from 'shared/security'
import type {KubeClient} from './client.js'

/**
 * Limit what the pods of a namespace may have of their node, before somebody is let into it who has not the whole cluster. A level that is
 * there stays: an administrator has decided about it
 * @param supervisor
 * @param namespace
 * @param signal
 * @returns whether it had none
 * @throws KubeException 404 when there is no such namespace
 */
export async function limitPods(supervisor: KubeClient, namespace: string, signal: AbortSignal): Promise<boolean> {
    const url: string = `/api/v1/namespaces/${encodeURIComponent(namespace)}`
    const found: KubeObject = await supervisor.json<KubeObject>({url: url, signal: signal})
    if (levelOf(found)) return false
    //Not an apply: that would make a namespace that is gone. With the version, so that nobody is overwritten who decides just now
    await supervisor.json({method: 'PATCH', url: `${url}?fieldManager=k3nest`, type: 'application/merge-patch+json', body: {metadata: {resourceVersion: found.metadata.resourceVersion, labels: labelsOfLevel(LIMIT)}}, signal: signal})
    return true
}
