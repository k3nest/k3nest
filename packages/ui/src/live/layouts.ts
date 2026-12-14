import {LAYOUT_KEY, LAYOUT_NAME, type LayerSpec} from 'shared/health'
import {kubeJson} from '../api/http'

const place = (namespace: string): string => `/api/v1/namespaces/${encodeURIComponent(namespace)}/configmaps`

/**
 * Write down the layers of a namespace, or take them away. Where somebody else has changed them in the meantime nothing is
 * written
 * @param namespace LAYOUT_HOME for all that have none of their own
 * @param layers undefined: none
 * @param version what was seen, undefined when there was nothing
 */
export async function saveLayout(namespace: string, layers: readonly LayerSpec[] | undefined, version: string | undefined): Promise<void> {
    const one: string = `${place(namespace)}/${LAYOUT_NAME}`
    if (!layers) {
        if (version !== undefined) await kubeJson(one, {method: 'DELETE', body: {apiVersion: 'v1', kind: 'DeleteOptions', preconditions: {resourceVersion: version}}})
        return
    }
    const data = {[LAYOUT_KEY]: `${JSON.stringify({layers}, null, 2)}\n`}
    if (version === undefined) {
        await kubeJson(`${place(namespace)}?fieldManager=k3nest`, {method: 'POST', body: {apiVersion: 'v1', kind: 'ConfigMap', metadata: {name: LAYOUT_NAME, labels: {'app.kubernetes.io/managed-by': 'k3nest'}}, data}})
    } else await kubeJson(`${one}?fieldManager=k3nest`, {method: 'PATCH', type: 'application/merge-patch+json', body: {metadata: {resourceVersion: version}, data}})
}
