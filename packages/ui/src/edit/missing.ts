import {useMemo} from 'react'
import type {KubeObject, WorkloadKind} from 'shared/health'
import {referencesOf, type References} from '../carry/model'
import {KINDS, pathOfKind, type Kind} from '../data/kinds'
import type {ListState} from '../data/list'
import {useList} from '../data/store'
import type {SaveStep} from './model'

const ACCOUNTS: Kind = {group: '', version: 'v1', resource: 'serviceaccounts', kind: 'ServiceAccount', namespaced: true}

/**
 * What a new workload asks for and its namespace does not have. Kubernetes takes such a workload without a word, and its pods do
 * not start. Nothing is said of what is not known
 * @returns a kind and the names, for each kind that something is missing of
 */
export function useMissing(namespace: string): (steps: readonly SaveStep[], kind: WorkloadKind) => { kind: string, names: string[] }[] {
    const list = (kind: Kind): { path: string, table: true } | undefined => namespace ? {path: pathOfKind(kind, namespace), table: true} : undefined
    const maps: ListState = useList(list(KINDS.configMaps))
    const secrets: ListState = useList(list(KINDS.secrets))
    const claims: ListState = useList(list(KINDS.claims))
    const accounts: ListState = useList(list(ACCOUNTS))
    return useMemo(() => (steps: readonly SaveStep[], kind: WorkloadKind) => {
        const workload = steps.find((step: SaveStep) => step.what === 'create' && step.kind === kind) as Extract<SaveStep, { what: 'create' }> | undefined
        if (!workload) return []
        const wanted: References = referencesOf(workload.object, kind)
        const lacking = (names: string[], {items}: ListState, of: string): { kind: string, names: string[] }[] => {
            if (!items) return []
            const there: ReadonlySet<string> = new Set([...items.map(({metadata}: KubeObject) => metadata.name), ...steps.filter((step: SaveStep) => step.kind === of).map(({name}: SaveStep) => name)])
            const gone: string[] = names.filter((name: string) => !there.has(name))
            return gone.length ? [{kind: of, names: gone}] : []
        }
        return [...lacking(wanted.configMaps, maps, 'ConfigMap'), ...lacking(wanted.secrets, secrets, 'Secret'), ...lacking(wanted.claims, claims, 'PersistentVolumeClaim'), ...lacking(wanted.accounts, accounts, 'ServiceAccount')]
    }, [maps, secrets, claims, accounts])
}
