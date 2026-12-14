import {useMemo} from 'react'
import {podView, surroundings, type KubeObject, type PodView, type WorkloadView} from 'shared/health'
import type {ListState} from '../data/list'
import {useList} from '../data/store'
import {now} from '../lib/clock'

const JOB: string = 'batch.kubernetes.io/job-name'

/**
 * So many of the last runs of a schedule
 */
const RUNS: number = 5

const latest = (one: KubeObject, other: KubeObject): number => (other.metadata.creationTimestamp ?? '').localeCompare(one.metadata.creationTimestamp ?? '')

/**
 * The pods of a workload that have written something
 */
export interface Speakers {
    pods: PodView[]
    /**
     * Those of the pods that are in no other list
     */
    objects?: KubeObject[]
}

/**
 * The pods whose logs belong to a workload. Those of jobs that have ended are on no other page, as nothing runs in them any
 * more, but their logs are what one wants to see of a schedule
 */
export function useSpeakers(one: WorkloadView): Speakers {
    const timed: boolean = one.kind === 'CronJob'
    const job: boolean = timed || one.kind === 'Job'
    const place: string = encodeURIComponent(one.namespace)
    const jobs: ListState = useList(timed ? {path: `/apis/batch/v1/namespaces/${place}/jobs`} : undefined)
    const names: string[] = useMemo(() => timed ? (jobs.items ?? []).filter(({metadata}: KubeObject) => metadata.ownerReferences?.some(({kind, name}) => kind === 'CronJob' && name === one.name))
        .sort(latest).slice(0, RUNS).map(({metadata}: KubeObject) => metadata.name) : [one.name], [jobs.items, timed, one.name])
    const list: ListState = useList(job && names.length ? {path: `/api/v1/namespaces/${place}/pods`, labelSelector: `${JOB} in (${names.join(',')})`} : undefined)
    return useMemo(() => {
        if (!job || !list.items?.length) return {pods: one.pods}
        const around = surroundings({}, new Date(now()))
        const objects: KubeObject[] = list.items.toSorted(latest)
        return {pods: objects.map((pod: KubeObject) => podView(pod, around)), objects}
    }, [job, list.items, one.pods])
}
